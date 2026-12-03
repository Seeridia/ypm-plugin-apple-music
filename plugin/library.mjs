import { error, hasSession, personalClient, publicCatalog, onSessionReset } from "./account.mjs";
import { parseCatalogId } from "./catalog.mjs";
import { toItem, toTracks } from "./models.mjs";
import { allPages, pageOffset, visiblePages } from "./pagination.mjs";

export const libraryPath = "/v1/me/library";
const listing = visiblePages();
const pageSize = 50;
let playlistRequest;

onSessionReset(() => {
  listing.clear();
  playlistRequest = undefined;
});

export function invalidateLibrary(group, id, ...related) {
  listing.clear();
  if (group === "playlists") playlistRequest = undefined;
  host.cache?.invalidate?.([`library/${group}`, ...(id ? [`${group === "albums" ? "album" : "playlist"}/${id}`] : []), ...related]);
}

export async function library({ kind = "tracks", offset = 0 } = {}) {
  const group = kind === "tracks" ? "songs" : kind;
  if (!["songs", "albums", "artists", "playlists"].includes(group)) return { more: false };
  const client = personalClient();
  const include = { songs: "artists,albums", albums: "artists" }[group] ?? "";
  const { items, more } = await listing.read({
    offset: pageOffset(offset),
    get: client.get,
    first: `${libraryPath}/${group}?limit=${pageSize}${include ? `&include=${include}` : ""}`,
    map: (entries) => group === "songs" ? toTracks(entries, client.storefront)
      : entries.filter((item) => item?.type === `library-${group}`).map((item) => toItem(item, client.storefront)),
  });
  return { [kind]: items, more };
}

export function libraryPlaylists(client) {
  if (playlistRequest) return playlistRequest;
  const job = allPages(client.get, `${libraryPath}/playlists?limit=100`);
  playlistRequest = job;
  const done = () => { if (playlistRequest === job) playlistRequest = undefined; };
  void job.then(done, done);
  return job;
}

export async function playlists() {
  const client = personalClient();
  return (await libraryPlaylists(client)).map((item) => toItem(item, client.storefront));
}

export async function playlist({ id }) {
  const { item, tracks } = await collection("playlists", id);
  return { ...item, tracks, trackCount: tracks.length };
}

export async function album({ id }) {
  const { item, tracks } = await collection("albums", id);
  return { album: { ...item, trackCount: tracks.length }, tracks };
}

async function collection(group, value) {
  const catalog = parseCatalogId(value, group);
  const client = !catalog || hasSession() ? personalClient() : null;
  const storefront = catalog?.storefront ?? client.storefront;
  const id = catalog?.id ?? value;
  const path = catalog ? `/v1/catalog/${storefront}/${group}/${id}` : collectionPath(group, id);
  const get = catalog ? publicCatalog : client.get;
  const include = group === "albums" ? "tracks,artists" : "tracks";
  const sameRegion = catalog && client?.storefront === storefront;
  const metadata = `${path}?include=${include}`;
  const [result, otherRegionSaved] = await Promise.all([
    sameRegion ? client.get(`${metadata}&relate=library`).catch((err) => {
      if (err.code !== "signIn") throw err;
      return publicCatalog(metadata);
    }) : get(metadata),
    catalog && client && !sameRegion ? findLibraryId(client, group, catalog).catch(() => null) : null,
  ]);
  const resource = result?.data?.[0];
  if (!resource) throw error("unavailable", "This Apple Music item is unavailable.");
  const item = toItem(resource, storefront, 1600);
  if (catalog) {
    const pattern = resourceIdPattern(group);
    item.saved = Boolean(otherRegionSaved || resource.relationships?.library?.data?.some((entry) => pattern.test(entry.id)));
  }
  const relationship = resource.relationships?.tracks;
  const initial = Array.isArray(relationship?.data) ? relationship : undefined;
  const songs = await allPages(get, `${path}/tracks?limit=100`, initial).catch((err) => {
    if (!initial && !catalog && err.code === "unavailable" && !item.trackCount) return [];
    throw err;
  });
  const tracks = toTracks(songs, storefront, 1200);
  if (group === "albums") {
    for (const track of tracks) track.album = { id: item.id, name: item.name, imageUrl: item.imageUrl || track.album.imageUrl };
  }
  return { item, tracks };
}

function resourceIdPattern(group) {
  return group === "albums" ? /^l\.[\w.-]+$/ : /^p\.[\w.-]+$/;
}

export async function findLibraryId(client, group, { id, storefront }) {
  const libraryId = resourceIdPattern(group);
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

async function findIfAvailable(get, path) {
  try {
    return await get(path);
  } catch (err) {
    if (err.code !== "unavailable") throw err;
    return null;
  }
}

function namedArtist(items, name) {
  const normalized = name.trim().normalize("NFC").toLowerCase();
  const matches = items.filter((item) => item.attributes?.name?.trim().normalize("NFC").toLowerCase() === normalized);
  return matches.length === 1 ? matches[0] : undefined;
}

export async function artist({ id }) {
  if (typeof id !== "string") throw error("unavailable", "This Apple Music item is unavailable.");
  let resolved = parseCatalogId(id, "artists");
  if (!resolved && /^r\.[\w.-]+$/.test(id)) {
    const client = personalClient();
    const result = await client.get(`${libraryPath}/artists/${id}?include=catalog`);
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
      ? await findIfAvailable(publicCatalog, `${path}/${song ? "songs" : "albums"}/${song || album}/artists`)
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
  const result = await publicCatalog(`/v1/catalog/${storefront}/artists/${catalogId}?views=top-songs,full-albums,singles,similar-artists`);
  const item = result?.data?.[0];
  if (!item) throw error("unavailable", "This Apple Music item is unavailable.");
  const views = item.views ?? {};
  const albums = [...(views["full-albums"]?.data ?? []), ...(views.singles?.data ?? [])];
  return {
    artist: toItem(item, storefront, 1600),
    related: (views["similar-artists"]?.data ?? []).map((resource) => toItem(resource, storefront)),
    tracks: toTracks(views["top-songs"]?.data, storefront, 1200),
    albums: [...new Map(albums.map((entry) => [entry.id, toItem(entry, storefront)])).values()],
  };
}

export function collectionPath(group, id) {
  if (typeof id !== "string" || !resourceIdPattern(group).test(id)) {
    throw error("unavailable", "This Apple Music item is unavailable.");
  }
  return `${libraryPath}/${group}/${id}`;
}
