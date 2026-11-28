import { error, hasSession, personalClient, publicCatalog, setLibraryResetter } from "./account.mjs";
import { parseCatalogId } from "./catalog.mjs";

const base = "/v1/me/library";
const pageSize = 50;
const kept = new Map();
const keptFor = 5 * 60 * 1000;

function cached(key, load) {
  const entry = kept.get(key);
  if (entry && Date.now() - entry.at < keptFor) return entry.value;
  const value = Promise.resolve().then(load);
  kept.set(key, { at: Date.now(), value });
  value.catch(() => {
    if (kept.get(key)?.value === value) kept.delete(key);
  });
  return value;
}

function forget(prefix = "") {
  for (const key of kept.keys()) {
    if (key.startsWith(prefix)) kept.delete(key);
  }
}

setLibraryResetter(() => kept.clear());

export function invalidateLibrary(group, id) {
  forget(`library:${group}:`);
  if (group === "playlists") forget("playlists");
  if (id) forget(`${group}:${id}`);
}

export async function library({ kind = "tracks", offset = 0 }) {
  const group = kind === "tracks" ? "songs" : kind;
  if (!["songs", "albums", "artists", "playlists"].includes(group)) return { [kind]: [], more: false };
  return cached(`library:${kind}:${offset}`, async () => {
    const client = personalClient();
    const params = new URLSearchParams({ limit: String(pageSize), offset: String(offset) });
    const { data, next } = await client.get(`${base}/${group}?${params}`);
    const items = data ?? [];
    return {
      [kind]: kind === "tracks" ? toTracks(items, client.storefront) : items.map((item) => toItem(item, client.storefront)),
      more: Boolean(next),
    };
  });
}

export async function playlists() {
  return cached("playlists", async () => {
    const client = personalClient();
    const items = await allPages(client, `${base}/playlists?limit=${pageSize}`);
    return items.map((item) => toItem(item, client.storefront));
  });
}

export async function playlist({ id }) {
  const itemId = parseCatalogId(id, "playlists");
  const { item, tracks } = itemId ? await catalogCollection("playlists", itemId) : await collection("playlists", id);
  return { ...item, tracks, trackCount: tracks.length };
}

export async function album({ id }) {
  const itemId = parseCatalogId(id, "albums");
  const { item, tracks } = itemId ? await catalogCollection("albums", itemId) : await collection("albums", id);
  return { album: { ...item, trackCount: tracks.length }, tracks };
}

async function catalogCollection(group, { id, storefront }) {
  const path = `/v1/catalog/${storefront}/${group}/${id}`;
  const [result, songs, savedId] = await Promise.all([
    publicCatalog(path),
    allPages({ get: publicCatalog }, `${path}/tracks?limit=100`),
    hasSession() ? findLibraryId(personalClient(), group, { id, storefront }).catch(() => null) : null,
  ]);
  if (!result?.data?.[0]) throw error("unavailable", "This Apple Music item is unavailable.");
  const item = { ...toItem(result.data[0], storefront), saved: Boolean(savedId) };
  const tracks = toTracks(songs, storefront);
  if (group === "albums") {
    for (const track of tracks) track.album = { id: item.id, name: item.name, imageUrl: item.imageUrl || track.album.imageUrl };
  }
  return { item, tracks };
}

export async function findLibraryId(client, group, { id, storefront }) {
  const libraryId = group === "albums" ? /^l\.[\w.-]+$/ : /^p\.[\w.-]+$/;
  for (const region of new Set([client.storefront, storefront])) {
    let result;
    try {
      result = await client.get(`/v1/catalog/${region}/${group}/${id}?relate=library`);
    } catch (err) {
      if (err.code !== "unavailable") throw err;
      continue;
    }
    const related = result?.data?.[0]?.relationships?.library?.data ?? [];
    const match = related.find((item) => libraryId.test(item.id));
    if (match) return match.id;
  }
  return null;
}

function namedArtist(items, name) {
  const normalized = name.toLowerCase();
  return items.find((item) => item.attributes?.name === name)
    ?? items.find((item) => item.attributes?.name?.toLowerCase() === normalized)
    ?? items[0];
}

export async function artist({ id }) {
  if (typeof id !== "string") throw error("unavailable", "This Apple Music item is unavailable.");
  let resolved = parseCatalogId(id, "artists");
  if (!resolved && /^r\.[\w.-]+$/.test(id)) {
    const client = personalClient();
    const result = await client.get(`${base}/artists/${id}?include=catalog`);
    const item = result?.data?.[0];
    const catalog = item?.relationships?.catalog?.data?.[0];
    resolved = catalog ? parseCatalogId(`${client.storefront}:${catalog.id}`, "artists") : null;
    if (!resolved && item?.attributes?.name) id = `${client.storefront}:artist-name:${item.attributes.name}`;
  }
  const fallback = /^([a-z]{2}):(?:song-artist:(\d+):|album-artist:(\d+):|artist-name:)(.+)$/s.exec(id);
  if (!resolved && fallback) {
    const [, storefront, song, album, name] = fallback;
    const path = `/v1/catalog/${storefront}`;
    const related = song || album
      ? await publicCatalog(`${path}/${song ? "songs" : "albums"}/${song || album}/artists`).catch(() => null)
      : null;
    let match = namedArtist(related?.data ?? [], name);
    if (!match) {
      const params = new URLSearchParams({ term: name, types: "artists", limit: "10" });
      const found = await publicCatalog(`${path}/search?${params}`);
      match = namedArtist(found?.results?.artists?.data ?? [], name);
    }
    if (match) resolved = { id: match.id, storefront };
  }
  if (!resolved) throw error("unavailable", "This Apple Music item is unavailable.");
  const { id: catalogId, storefront } = resolved;
  const result = await publicCatalog(`/v1/catalog/${storefront}/artists/${catalogId}?views=top-songs,full-albums,singles`);
  const item = result?.data?.[0];
  if (!item) throw error("unavailable", "This Apple Music item is unavailable.");
  const views = item.views ?? {};
  const albums = [...(views["full-albums"]?.data ?? []), ...(views.singles?.data ?? [])];
  return {
    artist: toItem(item, storefront),
    tracks: toTracks(views["top-songs"]?.data, storefront),
    albums: [...new Map(albums.map((entry) => [entry.id, toItem(entry, storefront)])).values()],
  };
}

function collectionPath(group, id) {
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9._-]*$/i.test(id)) {
    throw error("unavailable", "This Apple Music item is unavailable.");
  }
  return `${base}/${group}/${id}`;
}

export async function createPlaylist({ name }) {
  const title = typeof name === "string" ? name.trim() : "";
  if (!title) throw error("failed", "Enter a name for the playlist.");
  const result = await personalClient().post(`${base}/playlists`, { attributes: { name: title } });
  if (!result.data?.[0]) throw error("failed", "Apple Music did not return the new playlist.");
  invalidateLibrary("playlists");
  return { ...toItem(result.data[0]), mine: true, fixed: false, tracks: [] };
}

export async function addToPlaylist({ id, trackIds }) {
  const path = collectionPath("playlists", id);
  const data = trackIds.filter((trackId) => typeof trackId === "string").map((trackId) => {
    if (/^\d+$/.test(trackId)) return { id: trackId, type: "songs" };
    if (/^i\.[a-z0-9._-]+$/i.test(trackId)) return { id: trackId, type: "library-songs" };
    return null;
  });
  const accepted = data.filter(Boolean);
  if (accepted.length) {
    await personalClient().post(`${path}/tracks`, { data: accepted });
    invalidateLibrary("playlists", id);
  }
}

async function collection(group, id) {
  return cached(`${group}:${id}`, async () => {
    const client = personalClient();
    const path = collectionPath(group, id);
    const [result, songs] = await Promise.all([
      client.get(path),
      allPages(client, `${path}/tracks?limit=${pageSize}`).catch((err) => {
        if (err.code === "unavailable") return [];
        throw err;
      }),
    ]);
    if (!result.data?.[0]) throw error("unavailable", "This Apple Music item is unavailable.");

    return { item: toItem(result.data[0], client.storefront), tracks: toTracks(songs, client.storefront) };
  });
}

export async function allPages(client, first) {
  const items = [];
  const seen = new Set();
  const deadline = Date.now() + 18_000;
  let path = first;
  while (path) {
    if (seen.has(path) || Date.now() >= deadline || seen.size >= 100) {
      throw error("failed", "Apple Music could not load every page. Try again.");
    }
    seen.add(path);
    const { data, next } = await client.get(path);
    items.push(...(data ?? []));
    path = next;
  }
  return items;
}

export function toItem(resource, storefront) {
  const attributes = resource.attributes ?? {};
  const item = {
    id: resource.id,
    name: attributes.name ?? "",
  };
  const imageUrl = artworkUrl(attributes.artwork);
  if (imageUrl) item.imageUrl = imageUrl;

  if (resource.type === "library-albums" || resource.type === "albums") {
    const catalog = resource.type === "albums";
    if (catalog) item.id = `${storefront}:${item.id}`;
    if (attributes.artistName) {
      const artist = resource.relationships?.artists?.data?.[0];
      item.artists = [artistLink(artist, storefront, attributes.artistName, catalog ? `album-artist:${resource.id}` : "artist-name")];
    }
    item.trackCount = attributes.trackCount ?? 0;
    item.released = attributes.releaseDate ?? "";
    if (!catalog) item.saved = true;
  } else if (resource.type === "playlists" || resource.type === "library-playlists") {
    item.description = attributes.description?.standard ?? "";
    item.owner = attributes.curatorName ?? "";
    if (resource.type === "playlists") item.id = `${storefront}:${item.id}`;
    else {
      item.mine = attributes.canEdit === true;
      item.saved = !item.mine;
      item.fixed = attributes.canDelete === false && !attributes.hasCatalog;
    }
    item.trackCount = attributes.trackCount ?? 0;
  } else if (resource.type === "artists") {
    item.id = `${storefront}:${item.id}`;
  }
  return item;
}

function artistLink(artist, storefront, name, fallback) {
  const id = artist?.type === "artists" ? `${storefront}:${artist.id}`
    : artist?.type === "library-artists" ? artist.id : `${storefront}:${fallback}:${name}`;
  return { id, name };
}

export function toTracks(songs, storefront) {
  return (songs ?? []).filter((song) => song?.type === "songs" || song?.type === "library-songs")
    .map((song) => toTrack(song, storefront));
}

export function toTrack(song, storefront) {
  const a = song.attributes ?? {};
  const play = a.playParams;
  const catalogId = play?.catalogId
    || (/^\d+$/.test(play?.reportingId ?? "") ? play.reportingId : "")
    || (song.type === "songs" ? song.id : "");
  const hasCatalogId = /^\d+$/.test(String(catalogId));
  const uploaded = song.type === "library-songs" && play?.kind === "song"
    && /^i\.[\w-]+$/.test(String(play.id ?? "")) && !play.catalogId
    && !/^\d+$/.test(play.reportingId ?? "");
  const trackId = hasCatalogId ? String(catalogId) : uploaded ? String(play.id) : song.id;
  const album = song.relationships?.albums?.data?.[0];
  const artist = song.relationships?.artists?.data?.[0];
  const catalogAlbum = a.url?.match(/music\.apple\.com\/([a-z]{2})\/album\/(?:[^/]+\/)?(\d+)/i);
  const albumId = album?.type === "library-albums" ? album.id
    : album?.type === "albums" ? `${storefront}:${album.id}`
    : catalogAlbum ? `${catalogAlbum[1].toLowerCase()}:${catalogAlbum[2]}` : "";

  const imageUrl = artworkUrl(a.artwork);
  return {
    id: trackId,
    name: a.name ?? "",
    artists: a.artistName ? [artistLink(artist, storefront, a.artistName, hasCatalogId ? `song-artist:${catalogId}` : "artist-name")] : [],
    album: {
      id: albumId,
      name: a.albumName ?? "",
      ...(imageUrl ? { imageUrl } : {}),
    },
    duration: a.durationInMillis ?? 0,
    url: typeof a.url === "string" && a.url.startsWith("https://music.apple.com/")
      ? a.url
      : hasCatalogId ? `https://music.apple.com/${storefront}/song/${catalogId}` : "",
    unavailable: !uploaded && (!hasCatalogId || (play === undefined && !song.id.startsWith("i."))),
  };
}

export function artworkUrl(artwork) {
  if (typeof artwork?.url !== "string") return "";
  return artwork.url
    .replaceAll("{w}", "1600")
    .replaceAll("{h}", "1600")
    .replaceAll("{c}", "cc")
    .replaceAll("{f}", "jpg");
}
