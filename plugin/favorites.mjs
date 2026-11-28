import { error, hasSession, personalClient } from "./account.mjs";
import { parseCatalogId } from "./catalog.mjs";
import { allPages, findLibraryId, invalidateLibrary, toTracks } from "./library.mjs";

const libraryPath = "/v1/me/library";
const songRatingsPath = "/v1/me/ratings/songs";
const pageSize = 100;
const libraryIds = {
  albums: /^l\.[\w.-]+$/,
  playlists: /^p\.[\w.-]+$/,
};

function songId(id) {
  return typeof id === "string" ? /^(?:[a-z]{2}:)?(\d+)$/i.exec(id)?.[1] : undefined;
}

async function getIfAvailable(client, path) {
  try {
    return await client.get(path);
  } catch (err) {
    if (err.code !== "unavailable") throw err;
    return null;
  }
}

export async function liked({ offset = 0 } = {}) {
  const client = personalClient();
  const playlists = await allPages(client, `${libraryPath}/playlists?limit=${pageSize}`);
  const favorites = playlists.find(({ id, attributes }) =>
    libraryIds.playlists.test(id) && attributes?.canDelete === false && !attributes.hasCatalog,
  );
  if (!favorites) return { tracks: [], more: false };

  const params = new URLSearchParams({ limit: String(pageSize), offset: String(offset), include: "catalog" });
  const page = await getIfAvailable(client, `${libraryPath}/playlists/${favorites.id}/tracks?${params}`);
  return { tracks: toTracks(page?.data ?? [], client.storefront), more: Boolean(page?.next) };
}

export async function isLiked({ ids = [] } = {}) {
  const result = Object.fromEntries(ids.map((id) => [id, false]));
  const catalogIds = [...new Set(ids.map(songId).filter(Boolean))];
  if (!catalogIds.length || !hasSession()) return result;

  const client = personalClient();
  const positive = new Set();
  for (let i = 0; i < catalogIds.length; i += pageSize) {
    const params = new URLSearchParams({ ids: catalogIds.slice(i, i + pageSize).join(",") });
    const page = await client.get(`${songRatingsPath}?${params}`);
    for (const rating of page?.data ?? []) {
      if (rating.attributes?.value === 1) positive.add(rating.id);
    }
  }
  for (const id of ids) result[id] = positive.has(songId(id));
  return result;
}

export async function like({ id, on }) {
  const catalogId = songId(id);
  if (!catalogId || typeof on !== "boolean") {
    throw error("unsupported", "Only Apple Music catalog songs can be favorited.");
  }

  const client = personalClient();
  const path = `${songRatingsPath}/${catalogId}`;
  if (on) {
    await client.put(path, { type: "rating", attributes: { value: 1 } });
    // Adding the song to the library is best effort once the rating is saved.
    await addToLibrary(client, "songs", catalogId).catch(() => {});
    invalidateLibrary("tracks");
  } else {
    await client.delete(path);
  }
  invalidateLibrary("playlists");
}

function addToLibrary(client, group, id) {
  const params = new URLSearchParams({ [`ids[${group}]`]: id });
  return client.post(`${libraryPath}?${params}`);
}

async function saveResource(group, id, on) {
  const isLibraryId = typeof id === "string" && libraryIds[group].test(id);
  const catalog = isLibraryId ? null : parseCatalogId(id, group);
  if ((!isLibraryId && !catalog) || typeof on !== "boolean") {
    throw error("unavailable", "This Apple Music item is unavailable.");
  }

  const client = personalClient();
  if (on) {
    if (!catalog) return;
    await addToLibrary(client, group, catalog.id);
    invalidateLibrary(group);
    return;
  }

  const ownId = catalog ? await findLibraryId(client, group, catalog) : id;
  if (!ownId) return;

  const path = `${libraryPath}/${group}/${ownId}`;
  if (group === "playlists") {
    // Removing an owned playlist from the library would delete it for its owner.
    const page = await getIfAvailable(client, path);
    if (!page) return;
    const playlist = page.data?.[0];
    if (playlist?.id !== ownId || playlist.attributes?.canEdit !== false || playlist.attributes.canDelete === false) {
      throw error("unsupported", "Only saved playlists from other creators can be removed here.");
    }
  }

  try {
    await client.delete(path);
  } catch (err) {
    if (err.code !== "unavailable") throw err;
  }
  invalidateLibrary(group, ownId);
}

export async function saveAlbum({ id, on }) {
  await saveResource("albums", id, on);
}

export async function savePlaylist({ id, on }) {
  await saveResource("playlists", id, on);
}
