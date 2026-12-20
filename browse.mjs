import { error, hasSession, personalClient, publicCatalog } from "./account.mjs";
import { catalogStorefront } from "./catalog.mjs";
import { favoritePage } from "./favorites.mjs";
import { fillTrackAlbums } from "./library.mjs";
import { artworkUrl, toItem, toTracks } from "./models.mjs";
import { pages } from "./pagination.mjs";

const stationId = /^[a-z0-9][a-z0-9._-]*$/i;
const hitsCurator = "1526756058"; // Apple Music Hits
const genres = new Map([
  ["14", "Pop"], ["21", "Rock"], ["18", "Hip-Hop/Rap"], ["11", "Jazz"], ["5", "Classical"],
]);
const chartKinds = [
  { type: "songs", slot: "tracks", title: "Top Songs", style: "songs" },
  { type: "albums", slot: "albums", title: "Top Albums", style: "shelf" },
  { type: "playlists", slot: "playlists", title: "Top Playlists", style: "shelf" },
];

function catalogItems(resources, type, storefront) {
  return (resources ?? [])
    .filter((item) => item?.type === type && item.id && item.attributes)
    .map((item) => toItem(item, storefront));
}

async function chartSections(storefront, limit, kinds = chartKinds, genre = "") {
  const types = kinds.map(({ type }) => type).join(",");
  const params = new URLSearchParams({ types, limit: String(limit) });
  if (genre) params.set("genre", genre);
  const body = await publicCatalog(`/v1/catalog/${storefront}/charts?${params}`);
  const sections = [];
  for (const { type, slot, title, style } of kinds) {
    const charts = body?.results?.[type] ?? [];
    const chart = charts.find((item) => item.chart === "most-played") ?? charts[0];
    const items = type === "songs" ? toTracks(chart?.data, storefront) : catalogItems(chart?.data, type, storefront);
    if (items.length) sections.push({
      title: host.t(title), style, [slot]: items,
      ...(limit < 100 && chart?.next ? { morePage: `charts/${genre || "all"}/${type}` } : {}),
    });
  }
  return sections;
}

export async function hotSearches() {
  const [section] = await chartSections(catalogStorefront(), 10, chartKinds.slice(0, 1));
  const words = new Map();
  for (const track of section?.tracks ?? []) {
    if (track.name && !words.has(track.name)) {
      words.set(track.name, { word: track.name, hint: track.artists.map(({ name }) => name).join(", ") });
    }
  }
  return [...words.values()];
}

async function recommendationSections(client) {
  const body = await client.get("/v1/me/recommendations?limit=12");
  const sections = [];
  for (const recommendation of body?.data ?? []) {
    const contents = recommendation.relationships?.contents?.data;
    const albums = catalogItems(contents, "albums", client.storefront);
    const playlists = catalogItems(contents, "playlists", client.storefront);
    const tracks = toTracks(contents, client.storefront);
    if (albums.length || playlists.length || tracks.length) {
      sections.push({
        title: recommendation.attributes?.title?.stringForDisplay || host.t("Recommended for You"),
        style: "shelf",
        albums,
        playlists,
        tracks,
      });
    }
  }
  return sections;
}

async function recentTracks(client, limit) {
  const songs = [];
  const params = new URLSearchParams({ types: "songs,library-songs", limit: String(Math.min(limit, 30)) });
  for await (const page of pages(client.get, `/v1/me/recent/played/tracks?${params}`)) {
    songs.push(...(page.data ?? []));
    if (songs.length >= limit) break;
  }
  const tracks = toTracks(songs, client.storefront).slice(0, limit);
  await fillTrackAlbums(client, tracks);
  return tracks;
}

export async function recent() {
  return hasSession() ? recentTracks(personalClient(), 50) : [];
}

function stationItem(resource, fallbackName) {
  const attributes = resource?.attributes;
  if (resource?.type !== "stations" || typeof resource.id !== "string" || !stationId.test(resource.id)
      || !attributes || attributes.isLive) return null;
  return {
    id: resource.id,
    name: attributes.name || host.t(fallbackName),
    imageUrl: artworkUrl(attributes.artwork),
    description: attributes.editorialNotes?.short ?? "",
  };
}

async function ownStation(client) {
  const body = await client.get(`/v1/catalog/${client.storefront}/stations?filter%5Bidentity%5D=personal`).catch((err) => {
    if (err.code === "unavailable") return null;
    throw err;
  });
  for (const resource of body?.data ?? []) {
    const item = stationItem(resource, "Your Station");
    if (item) return item;
  }
  return null;
}

export async function songStation(id) {
  const client = personalClient();
  const body = await client.get(`/v1/catalog/${client.storefront}/songs/${id}/station`);
  return (body?.data ?? []).map((item) => stationItem(item, "Radio")).find(Boolean) ?? null;
}

export async function personalStation() {
  return hasSession() ? ownStation(personalClient()) : null;
}

async function stationModes(client) {
  const [own, history] = await Promise.allSettled([
    ownStation(client),
    client.get("/v1/me/recent/radio-stations?limit=10"),
  ]);
  if (own.status === "rejected" && history.status === "rejected") throw own.reason;

  const items = new Map();
  if (own.value) items.set(own.value.id, own.value);
  for (const resource of history.value?.data ?? []) {
    const item = stationItem(resource, "Radio");
    if (item && !items.has(item.id)) items.set(item.id, item);
  }
  return [...items.values()].map(({ id, name, imageUrl, description }) => ({
    title: name, subtitle: description, imageUrl, station: id,
  }));
}

export async function station({ id, seed = "" } = {}) {
  if (typeof id !== "string" || !stationId.test(id)) {
    throw error("unavailable", "This Apple Music item is unavailable.");
  }
  const client = personalClient();
  // Apple advances the station by ID. The host supplies its last song as a seed.
  const body = await client.post(`/v1/me/stations/next-tracks/${id}?limit=10`);
  const songs = toTracks(body?.data, client.storefront);
  const seen = new Set([seed]);
  const tracks = [];
  for (const track of songs) {
    if (!track.id || track.unavailable || seen.has(track.id)) continue;
    seen.add(track.id);
    tracks.push(track);
  }
  return { tracks, more: tracks.length > 0 };
}

export async function home() {
  const storefront = catalogStorefront();
  const client = hasSession() ? personalClient() : null;
  const [charts, recommendations, history, radio] = await Promise.allSettled([
    chartSections(storefront, 24),
    client ? recommendationSections(client) : [],
    client ? recentTracks(client, 30) : [],
    client ? stationModes(client) : [],
  ]);
  const sections = [...(recommendations.value ?? [])];
  if (history.value?.length) sections.push({ title: host.t("Recently Played"), style: "songs", tracks: history.value });
  if (radio.value?.length) sections.push({ style: "modes", modes: radio.value });
  sections.push(...(charts.value ?? []));
  if (!sections.length && charts.status === "rejected") throw charts.reason;
  return { title: "Apple Music", sections };
}

export async function browse({ page = "" } = {}) {
  const signedIn = hasSession();
  const favorite = /^favorites(?:[:/]([1-9]\d*))?$/.exec(page);
  const charts = /^charts(?:\/(all|\d+)(?:\/(songs|albums|playlists))?)?$/.exec(page);
  const active = favorite ? "favorites" : charts ? "charts" : page;
  if ((active === "radio" || active === "favorites") && !signedIn) {
    throw error("signIn", "Sign in to browse your Apple Music library.");
  }
  const pages = [["", "Discover"], ["charts", "Charts"]];
  if (signedIn) pages.push(["radio", "Radio"], ["favorites", "Favorite Songs"]);
  const tabs = pages.map(([id, title]) => ({ title: host.t(title), page: id, selected: id === active }));
  const tab = tabs.find((item) => item.selected);
  if (!tab) throw error("unsupported", "This Apple Music page is unavailable.");

  if (favorite) {
    const offset = Number(favorite[1] ?? 0);
    if (!Number.isSafeInteger(offset)) throw error("unsupported", "This Apple Music page is unavailable.");
    const { items: tracks, more, previous } = await favoritePage(offset);
    const choices = [];
    if (offset > 0) {
      choices.push({ title: host.t("Previous Page"), page: previous ? `favorites/${previous}` : "favorites" });
    }
    if (more) choices.push({ title: host.t("Next Page"), page: `favorites/${offset + tracks.length}` });
    return {
      title: tab.title,
      sections: tracks.length ? [{ title: tab.title, style: "songs", tracks }] : [],
      tabs,
      filters: choices.length ? [choices] : [],
    };
  }

  const storefront = catalogStorefront();
  let sections;
  let filters;
  if (page === "radio") {
    const modes = await stationModes(personalClient());
    sections = modes.length ? [{ style: "modes", modes }] : [];
  } else if (charts) {
    const [, rawGenre, type] = charts;
    const genre = rawGenre && rawGenre !== "all" ? rawGenre : "";
    if (genre && !genres.has(genre)) throw error("unsupported", "This Apple Music page is unavailable.");
    const kinds = type ? chartKinds.filter((kind) => kind.type === type) : chartKinds;
    sections = await chartSections(storefront, type ? 100 : 24, kinds, genre);
    filters = [[
      { title: host.t("All Genres"), page: "charts", selected: !genre },
      ...[...genres].map(([key, title]) => ({ title: host.t(title), page: `charts/${key}`, selected: genre === key })),
    ]];
  } else {
    const [editorial, popular] = await Promise.allSettled([
      publicCatalog(`/v1/catalog/${storefront}/apple-curators/${hitsCurator}/playlists?limit=24`),
      chartSections(storefront, 24, chartKinds.slice(1)),
    ]);
    const playlists = catalogItems(editorial.value?.data, "playlists", storefront);
    sections = playlists.length ? [{ title: host.t("Editorial Playlists"), style: "shelf", playlists }] : [];
    sections.push(...(popular.value ?? []));
    if (!sections.length && popular.status === "rejected") throw popular.reason;
  }
  return { title: tab.title, subtitle: charts ? storefront.toUpperCase() : "", sections, tabs, filters };
}
