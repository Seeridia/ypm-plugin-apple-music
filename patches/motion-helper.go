package main

// Local extension to the pinned MyGo helper. Motion mode never handles account
// tokens or audio; QuickJS starts the bundled FFmpeg separately via host.spawn.
import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

var motionKey = regexp.MustCompile(`^[0-9a-f]{32}$`)
var motionAttrs = regexp.MustCompile(`([A-Z0-9-]+)=("[^"]*"|[^,]*)`)

type motionJob struct{ dir, input, output string }
type motionState struct {
	dir    string
	client *http.Client
	mu     sync.Mutex
	jobs   map[string]motionJob
	static map[string]chan struct{}
}

func motionURL(link string) bool {
	u, err := url.Parse(link)
	if err != nil || u.Scheme != "https" || u.User != nil || (u.Port() != "" && u.Port() != "443") {
		return false
	}
	h := strings.ToLower(u.Hostname())
	return strings.HasSuffix(h, ".mzstatic.com") || strings.HasSuffix(h, ".itunes.apple.com")
}

func runMotion(dir string, input *bufio.Reader) {
	for _, part := range []string{"static", "ready", "present", "work"} {
		if err := os.MkdirAll(filepath.Join(dir, part), 0700); err != nil {
			return
		}
	}
	s := &motionState{dir: dir, jobs: map[string]motionJob{}, static: map[string]chan struct{}{}, client: &http.Client{
		Timeout: 25 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 || !motionURL(req.URL.String()) {
				return errors.New("invalid artwork redirect")
			}
			return nil
		},
	}}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return
	}
	secret := make([]byte, 16)
	if _, err = rand.Read(secret); err != nil {
		l.Close()
		return
	}
	prefix := "/" + hex.EncodeToString(secret)
	mux := http.NewServeMux()
	mux.HandleFunc("POST "+prefix+"/present", s.present)
	mux.HandleFunc("POST "+prefix+"/input", s.prepare)
	mux.HandleFunc("POST "+prefix+"/commit", s.commit)
	mux.HandleFunc("POST "+prefix+"/discard", s.discard)
	server := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go server.Serve(l)
	json.NewEncoder(os.Stdout).Encode(map[string]any{"port": l.Addr().(*net.TCPAddr).Port, "secret": hex.EncodeToString(secret), "mode": "motion"})
	io.Copy(io.Discard, input)
	server.Close()
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, job := range s.jobs {
		os.RemoveAll(job.dir)
	} // only directories created by MkdirTemp below
}

func motionRead(w http.ResponseWriter, r *http.Request, body any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(body); err != nil {
		http.Error(w, "invalid artwork request", http.StatusBadRequest)
		return false
	}
	return true
}
func motionReply(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(value)
}
func (s *motionState) cache(key string) string { return filepath.Join(s.dir, "ready", key+".webp") }

func validMotion(data []byte) bool {
	if len(data) < 20 || len(data) > 16<<20 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WEBP" || int(binary.LittleEndian.Uint32(data[4:8]))+8 != len(data) {
		return false
	}
	anim, frames := false, 0
	for at := 12; at+8 <= len(data); {
		n := int(binary.LittleEndian.Uint32(data[at+4 : at+8]))
		end := at + 8 + n
		if end < at || end > len(data) {
			return false
		}
		switch string(data[at : at+4]) {
		case "ANIM":
			anim = n >= 6 && binary.LittleEndian.Uint16(data[at+12:at+14]) == 0
		case "ANMF":
			frames++
		}
		at = end + (n & 1)
	}
	return anim && frames > 1
}

func linkImage(source, target string) error {
	f, err := os.CreateTemp(filepath.Dir(target), ".image-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	f.Close()
	defer os.Remove(tmp)
	os.Remove(tmp)
	if err = os.Link(source, tmp); err != nil {
		in, e := os.Open(source)
		if e != nil {
			return e
		}
		defer in.Close()
		out, e := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return e
		}
		_, err = io.Copy(out, io.LimitReader(in, 16<<20))
		closeErr := out.Close()
		if err != nil {
			return err
		}
		if closeErr != nil {
			return closeErr
		}
	}
	return os.Rename(tmp, target)
}

func (s *motionState) fetch(ctx context.Context, link string, limit int64, byteRange string) ([]byte, error) {
	if !motionURL(link) {
		return nil, errors.New("invalid artwork URL")
	}
	req, err := http.NewRequestWithContext(ctx, "GET", link, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 AppleMusicArtwork/1.0")
	if byteRange != "" {
		req.Header.Set("Range", byteRange)
	}
	res, err := s.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if (byteRange == "" && res.StatusCode != 200) || (byteRange != "" && res.StatusCode != 206) {
		return nil, errors.New("artwork HTTP failure")
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if len(data) == 0 || int64(len(data)) > limit {
		return nil, errors.New("artwork size limit")
	}
	return data, nil
}

func (s *motionState) keepStatic(ctx context.Context, key, link string) bool {
	target := filepath.Join(s.dir, "static", key+".jpg")
	if _, err := os.Stat(target); err == nil {
		return true
	}
	s.mu.Lock()
	if _, err := os.Stat(target); err == nil {
		s.mu.Unlock()
		return true
	}
	if pending := s.static[key]; pending != nil {
		s.mu.Unlock()
		select {
		case <-pending:
		case <-ctx.Done():
		}
		_, err := os.Stat(target)
		return err == nil
	}
	pending := make(chan struct{})
	s.static[key] = pending
	s.mu.Unlock()
	defer func() { s.mu.Lock(); delete(s.static, key); close(pending); s.mu.Unlock() }()
	link = strings.Replace(link, "/1600x1600", "/512x512", 1)
	data, err := s.fetch(ctx, link, 8<<20, "")
	if err != nil {
		return false
	}
	info, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || info.Width < 1 || info.Height < 1 || info.Width > 4096 || info.Height > 4096 {
		return false
	}
	f, err := os.CreateTemp(filepath.Dir(target), ".static-*")
	if err != nil {
		return false
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	_, err = f.Write(data)
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		return false
	}
	return os.Rename(tmp, target) == nil
}

func (s *motionState) present(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Generation string                          `json:"generation"`
		Tracks     []struct{ Key, ID, URL string } `json:"tracks"`
	}
	if !motionRead(w, r, &body) {
		return
	}
	if !motionKey.MatchString(body.Generation) || len(body.Tracks) > 200 {
		http.Error(w, "invalid artwork batch", 400)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	paths := map[string]string{}
	ready := map[string]bool{}
	var mu sync.Mutex
	jobs := make(chan int, len(body.Tracks))
	for i := range body.Tracks {
		jobs <- i
	}
	close(jobs)
	var workers sync.WaitGroup
	for range 4 {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for i := range jobs {
				t := body.Tracks[i]
				if !motionKey.MatchString(t.Key) || !motionKey.MatchString(t.ID) {
					continue
				}
				cache := s.cache(t.Key)
				data, _ := os.ReadFile(cache)
				if validMotion(data) {
					mu.Lock()
					paths[t.ID] = cache
					ready[t.Key] = true
					mu.Unlock()
					continue
				}
				if !s.keepStatic(ctx, t.Key, t.URL) {
					continue
				}
				target := filepath.Join(s.dir, "present", t.Key+"-"+body.Generation+"-"+t.ID+".img")
				// Serialize publication with alias creation: a completed conversion must
				// not miss a new alias that was still being initialized from its static image.
				s.mu.Lock()
				// Recheck after the static download: conversion may have just completed.
				source := filepath.Join(s.dir, "static", t.Key+".jpg")
				if data, _ := os.ReadFile(cache); validMotion(data) {
					source = cache
				}
				if linkImage(source, target) == nil {
					mu.Lock()
					paths[t.ID] = target
					mu.Unlock()
				}
				s.mu.Unlock()
			}
		}()
	}
	workers.Wait()
	keys := []string{}
	for key := range ready {
		keys = append(keys, key)
	}
	motionReply(w, map[string]any{"paths": paths, "ready": keys})
}

func attrs(line string) map[string]string {
	out := map[string]string{}
	for _, m := range motionAttrs.FindAllStringSubmatch(line, -1) {
		out[m[1]] = strings.Trim(m[2], `"`)
	}
	return out
}

func resolveMotion(base, relative string) (string, error) {
	u, err := url.Parse(base)
	if err != nil {
		return "", err
	}
	v, err := url.Parse(relative)
	if err != nil {
		return "", err
	}
	link := u.ResolveReference(v).String()
	if !motionURL(link) {
		return "", errors.New("invalid artwork segment")
	}
	return link, nil
}

// H.264 ONLY is deliberate: the bundled FFmpeg excludes HEVC to minimize the
// plugin download on all three platforms. Never silently pick a HEVC rendition.
func h264Variant(master, base string) (string, error) {
	lines := strings.Split(master, "\n")
	selected, selectedWidth := "", 0
	for i, line := range lines {
		if !strings.HasPrefix(strings.TrimSpace(line), "#EXT-X-STREAM-INF:") {
			continue
		}
		a := attrs(line)
		codecOK := false
		for _, codec := range strings.Split(a["CODECS"], ",") {
			if strings.HasPrefix(codec, "avc1.") || strings.HasPrefix(codec, "avc3.") {
				codecOK = true
			}
		}
		var width, height int
		fmt.Sscanf(a["RESOLUTION"], "%dx%d", &width, &height)
		if !codecOK || width < 1 || width != height {
			continue
		}
		for j := i + 1; j < len(lines); j++ {
			candidate := strings.TrimSpace(lines[j])
			if candidate == "" || strings.HasPrefix(candidate, "#") {
				continue
			}
			better := selected == "" || (width >= 512 && (selectedWidth < 512 || width < selectedWidth)) || (width < 512 && selectedWidth < 512 && width > selectedWidth)
			if better {
				link, err := resolveMotion(base, candidate)
				if err != nil {
					return "", err
				}
				selected, selectedWidth = link, width
			}
			break
		}
	}
	if selected == "" {
		return "", errors.New("no square H.264 artwork")
	}
	return selected, nil
}

type motionPart struct{ link, byteRange string }

func motionParts(playlist, base string) ([]motionPart, error) {
	if !strings.Contains(playlist, "#EXT-X-ENDLIST") {
		return nil, errors.New("artwork is not a finite loop")
	}
	var parts []motionPart
	lastEnd := map[string]int64{}
	pendingRange := ""
	duration := 0.0
	haveMap := false
	part := func(link, spec string) (motionPart, error) {
		resolved, err := resolveMotion(base, link)
		if err != nil {
			return motionPart{}, err
		}
		p := motionPart{link: resolved}
		if spec != "" {
			v := strings.Split(spec, "@")
			n, e := strconv.ParseInt(v[0], 10, 64)
			if e != nil || n < 1 || n > 64<<20 {
				return p, errors.New("invalid segment range")
			}
			start := lastEnd[resolved]
			if len(v) == 2 {
				start, e = strconv.ParseInt(v[1], 10, 64)
			}
			if e != nil || start < 0 || start > 1<<40 {
				return p, errors.New("invalid segment offset")
			}
			p.byteRange = fmt.Sprintf("bytes=%d-%d", start, start+n-1)
			lastEnd[resolved] = start + n
		}
		return p, nil
	}
	for _, raw := range strings.Split(playlist, "\n") {
		line := strings.TrimSpace(raw)
		switch {
		case strings.HasPrefix(line, "#EXT-X-KEY:"):
			if attrs(line)["METHOD"] != "NONE" {
				return nil, errors.New("encrypted artwork unsupported")
			}
		case strings.HasPrefix(line, "#EXT-X-MAP:"):
			if haveMap {
				return nil, errors.New("changing artwork initialization")
			}
			a := attrs(line)
			p, err := part(a["URI"], a["BYTERANGE"])
			if err != nil {
				return nil, err
			}
			parts = append(parts, p)
			haveMap = true
		case strings.HasPrefix(line, "#EXTINF:"):
			n, err := strconv.ParseFloat(strings.Split(strings.TrimPrefix(line, "#EXTINF:"), ",")[0], 64)
			if err != nil || math.IsNaN(n) || math.IsInf(n, 0) || n <= 0 || n > 30 {
				return nil, errors.New("invalid artwork duration")
			}
			duration += n
		case strings.HasPrefix(line, "#EXT-X-BYTERANGE:"):
			pendingRange = strings.TrimPrefix(line, "#EXT-X-BYTERANGE:")
		case line != "" && !strings.HasPrefix(line, "#"):
			p, err := part(line, pendingRange)
			if err != nil {
				return nil, err
			}
			parts = append(parts, p)
			pendingRange = ""
		}
	}
	if !haveMap || len(parts) < 2 || len(parts) > 128 || duration <= 0 || duration > 30.1 {
		return nil, errors.New("unsupported artwork loop")
	}
	return parts, nil
}

func (s *motionState) prepare(w http.ResponseWriter, r *http.Request) {
	var body struct{ Key, URL string }
	if !motionRead(w, r, &body) {
		return
	}
	if !motionKey.MatchString(body.Key) || !motionURL(body.URL) {
		http.Error(w, "invalid artwork source", 400)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	link := body.URL
	var data []byte
	var err error
	for depth := 0; depth < 3; depth++ {
		data, err = s.fetch(ctx, link, 1<<20, "")
		if err != nil {
			break
		}
		if !bytes.HasPrefix(data, []byte("#EXTM3U")) {
			err = errors.New("invalid artwork playlist")
			break
		}
		if !bytes.Contains(data, []byte("#EXT-X-STREAM-INF:")) {
			break
		}
		link, err = h264Variant(string(data), link)
		if err != nil {
			break
		}
	}
	if err != nil {
		http.Error(w, "no supported artwork", 502)
		return
	}
	parts, err := motionParts(string(data), link)
	if err != nil {
		http.Error(w, "unsupported artwork playlist", 502)
		return
	}
	dir, err := os.MkdirTemp(filepath.Join(s.dir, "work"), body.Key+"-")
	if err != nil {
		http.Error(w, "artwork storage failed", 500)
		return
	}
	ok := false
	defer func() {
		if !ok {
			os.RemoveAll(dir)
		}
	}()
	job := motionJob{dir, filepath.Join(dir, "input.mp4"), filepath.Join(dir, "output.webp")}
	f, err := os.OpenFile(job.input, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		http.Error(w, "artwork storage failed", 500)
		return
	}
	total := 0
	for _, p := range parts {
		var b []byte
		b, err = s.fetch(ctx, p.link, int64(64<<20-total), p.byteRange)
		if err != nil {
			break
		}
		total += len(b)
		_, err = f.Write(b)
		if err != nil {
			break
		}
	}
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		http.Error(w, "artwork download failed", 502)
		return
	}
	s.mu.Lock()
	old, exists := s.jobs[body.Key]
	s.jobs[body.Key] = job
	s.mu.Unlock()
	if exists {
		os.RemoveAll(old.dir)
	}
	ok = true
	motionReply(w, map[string]string{"input": job.input, "output": job.output})
}

func (s *motionState) commit(w http.ResponseWriter, r *http.Request) {
	var body struct{ Key string }
	if !motionRead(w, r, &body) {
		return
	}
	s.mu.Lock()
	job, exists := s.jobs[body.Key]
	s.mu.Unlock()
	if !exists {
		http.Error(w, "unknown artwork job", 400)
		return
	}
	data, err := os.ReadFile(job.output)
	if err != nil || !validMotion(data) {
		http.Error(w, "invalid animated artwork", 400)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err = os.Rename(job.output, s.cache(body.Key)); err != nil {
		http.Error(w, "artwork storage failed", 500)
		return
	}
	// Keep presentation paths valid for restored host queues. Hard links deduplicate
	// the animation across songs; never remove a path already returned to the host.
	entries, _ := os.ReadDir(filepath.Join(s.dir, "present"))
	for _, e := range entries {
		if !e.IsDir() && strings.HasPrefix(e.Name(), body.Key+"-") && strings.HasSuffix(e.Name(), ".img") {
			linkImage(s.cache(body.Key), filepath.Join(s.dir, "present", e.Name()))
		}
	}
	motionReply(w, map[string]bool{"ok": true})
}

func (s *motionState) discard(w http.ResponseWriter, r *http.Request) {
	var body struct{ Key string }
	if !motionRead(w, r, &body) {
		return
	}
	s.mu.Lock()
	job, exists := s.jobs[body.Key]
	delete(s.jobs, body.Key)
	s.mu.Unlock()
	if exists {
		os.RemoveAll(job.dir)
	} // exact private MkdirTemp result, never caller-supplied paths
	motionReply(w, map[string]bool{"ok": true})
}
