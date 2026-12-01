package main

// Independent, token-free JSONL writer. No network listener or motion work.
import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"time"
)

const diagnosticFileLimit = 1 << 20
const diagnosticSessionLimit = 5 << 20

func runDiagnostics(dir string, input *bufio.Reader) {
	reply := json.NewEncoder(os.Stdout)
	fail := func(code string) {
		reply.Encode(map[string]any{"mode": "diagnostics", "ready": false, "ok": false, "code": code})
	}
	if !filepath.IsAbs(dir) {
		fail("invalid_directory")
		return
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		fail("storage_create_failed")
		return
	}
	path := filepath.Join(dir, "motion-artwork.log")
	backup := filepath.Join(dir, "motion-artwork.1.log")
	var file *os.File
	var size int64
	open := func() error {
		var err error
		file, err = os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		info, err := file.Stat()
		if err != nil {
			file.Close()
			file = nil
			return err
		}
		size = info.Size()
		return nil
	}
	if err := open(); err != nil {
		fail("storage_open_failed")
		return
	}
	defer func() {
		if file != nil {
			file.Close()
		}
	}()
	appendLine := func(line []byte) error {
		if size+int64(len(line)) > diagnosticFileLimit {
			if err := file.Close(); err != nil {
				return err
			}
			file = nil
			if err := os.Remove(backup); err != nil && !os.IsNotExist(err) {
				return err
			}
			if err := os.Rename(path, backup); err != nil {
				return err
			}
			if err := open(); err != nil {
				return err
			}
		}
		n, err := file.Write(line)
		size += int64(n)
		return err
	}
	if err := reply.Encode(map[string]any{"mode": "diagnostics", "ready": true}); err != nil {
		return
	}
	scanner := bufio.NewScanner(input)
	scanner.Buffer(make([]byte, 4096), 4097)
	written := 0
	for scanner.Scan() {
		line := scanner.Bytes()
		var entry struct {
			Seq int64 `json:"seq"`
		}
		if len(line)+1 > 4096 || json.Unmarshal(line, &entry) != nil || entry.Seq < 1 {
			fail("invalid_record")
			return
		}
		if written+len(line)+1 > diagnosticSessionLimit-256 {
			marker, _ := json.Marshal(map[string]any{"time": time.Now().UTC().Format(time.RFC3339Nano), "level": "warn", "event": "diagnostics.capped"})
			if err := appendLine(append(marker, '\n')); err != nil {
				fail("storage_write_failed")
				return
			}
			fail("session_limit")
			return
		}
		line = append(append([]byte(nil), line...), '\n')
		if err := appendLine(line); err != nil {
			fail("storage_write_failed")
			return
		}
		written += len(line)
		if err := reply.Encode(map[string]any{"ok": true, "seq": entry.Seq}); err != nil {
			return
		}
	}
	if scanner.Err() != nil {
		fail("input_read_failed")
	}
}
