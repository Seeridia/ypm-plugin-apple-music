import { publicCatalog } from "./account.mjs";

const musicOrigin = "https://music.apple.com";
const types = new Map([
  ["tracks", "songs"], ["albums", "albums"], ["artists", "artists"], ["playlists", "playlists"],
]);

export function catalogStorefront() {
  const value = host.setting("storefront").trim().toLowerCase();
  return /^[a-z]{2}$/.test(value) ? value : "us";
}

export function parseCatalogId(value, kind) {
  if (typeof value !== "string") return null;
  const parts = /^(?:([a-z]{2}):)?(.+)$/.exec(value);
  if (!parts) return null;
  const [, country, id] = parts;
  if (!(kind === "playlists" ? /^pl\.[\w.-]+$/ : /^\d+$/).test(id)) return null;
  return { id, storefront: country || catalogStorefront() };
}

export function parseMusicLink(text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }

  if (url.origin !== musicOrigin || url.username || url.password) return null;
  const route = /^\/([a-z]{2})\/(song|album|artist|playlist)\/(?:[^/]+\/)?([\w.-]+)\/?$/.exec(url.pathname);
  if (!route) return null;
  const [, storefront, type, id] = route;
  if (!parseCatalogId(`${storefront}:${id}`, `${type}s`)) return null;
  const linkedSong = type === "album" ? url.searchParams.get("i") : null;
  if (linkedSong !== null && !/^\d+$/.test(linkedSong)) return null;
  return { storefront, type: linkedSong ? "song" : type, id: linkedSong ?? id, url: url.href };
}

export async function findCatalog(term, kind, offset) {
  const storefront = catalogStorefront();
  const type = types.get(kind);
  if (!type || !term) return { items: [], more: false, storefront };
  const link = parseMusicLink(term);
  if (!link) {
    const params = new URLSearchParams({ term, types: type, limit: "25", offset: String(offset) });
    const result = await publicCatalog(`/v1/catalog/${storefront}/search?${params}`);
    const page = result?.results?.[type];
    return { items: page?.data ?? [], more: Boolean(page?.next), storefront };
  }

  const albumTracks = link.type === "album" && kind === "tracks";
  if (offset || (!albumTracks && `${link.type}s` !== type)) return { items: [], more: false, storefront };
  const resource = albumTracks ? `albums/${link.id}/tracks?limit=100` : `${type}/${link.id}`;
  for (const region of new Set([link.storefront, storefront])) {
    let result;
    try {
      result = await publicCatalog(`/v1/catalog/${region}/${resource}`);
    } catch (err) {
      if (err.code !== "unavailable") throw err;
      continue;
    }
    const items = [...(result?.data ?? [])];
    if (!items.length) continue;
    for (let page = 0; albumTracks && result?.next && page < 10; page++) {
      result = await publicCatalog(result.next);
      items.push(...(result?.data ?? []));
    }
    return { items, more: false, storefront: region };
  }
  return { items: [], more: false, storefront };
}

export async function suggest({ query = "" }) {
  const term = query.trim();
  if (!term || parseMusicLink(term)) return [];
  const params = new URLSearchParams({ term, kinds: "terms", limit: "10" });
  const result = await publicCatalog(`/v1/catalog/${catalogStorefront()}/search/suggestions?${params}`);
  return [...new Set((result?.results?.suggestions ?? []).map((item) => item.displayTerm || item.searchTerm).filter(Boolean))];
}
