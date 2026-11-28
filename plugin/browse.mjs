import { error, hasSession, personalClient, publicCatalog } from "./account.mjs";
import { catalogStorefront } from "./catalog.mjs";
import { liked } from "./favorites.mjs";
import { artworkUrl, toItem, toTracks } from "./library.mjs";

const stationId = /^[a-z0-9][a-z0-9._-]*$/i;
const recentPageSize = 10;
const favoritesPageSize = 100; // The offset step used by liked().
const hitsCurator = "1526756058"; // Apple Music Hits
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

async function chartSections(storefront, limit, kinds = chartKinds) {
  const types = kinds.map(({ type }) => type).join(",");
  const body = await publicCatalog(`/v1/catalog/${storefront}/charts?types=${types}&limit=${limit}`);
  const sections = [];
  for (const { type, slot, title, style } of kinds) {
    const charts = body?.results?.[type] ?? [];
    const chart = charts.find((item) => item.chart === "most-played") ?? charts[0];
    const items = type === "songs" ? toTracks(chart?.data, storefront) : catalogItems(chart?.data, type, storefront);
    if (items.length) sections.push({ title: host.t(title), style, [slot]: items });
  }
  return sections;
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
  for (let offset = 0; offset < limit; offset += recentPageSize) {
    const path = `/v1/me/recent/played/tracks?types=songs,library-songs&limit=${recentPageSize}&offset=${offset}`;
    const body = await client.get(path);
    songs.push(...(body?.data ?? []));
    if (!body?.next) break;
  }
  return toTracks(songs, client.storefront).slice(0, limit);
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
  const favoritePage = /^favorites(?::([1-9]\d*))?$/.exec(page);
  const active = favoritePage ? "favorites" : page;
  if ((active === "radio" || active === "favorites") && !signedIn) {
    throw error("signIn", "Sign in to browse your Apple Music library.");
  }
  const pages = [["", "Discover"], ["charts", "Charts"]];
  if (signedIn) pages.push(["radio", "Radio"], ["favorites", "Favorite Songs"]);
  const tabs = pages.map(([id, title]) => ({ title: host.t(title), page: id, selected: id === active }));
  const tab = tabs.find((item) => item.selected);
  if (!tab) throw error("unsupported", "This Apple Music page is unavailable.");

  if (favoritePage) {
    const offset = Number(favoritePage[1] ?? 0);
    if (!Number.isSafeInteger(offset + favoritesPageSize) || offset % favoritesPageSize !== 0) {
      throw error("unsupported", "This Apple Music page is unavailable.");
    }
    const { tracks, more } = await liked({ offset });
    const choices = [];
    if (offset > 0) {
      const previous = offset - favoritesPageSize;
      choices.push({ title: host.t("Previous Page"), page: previous ? `favorites:${previous}` : "favorites" });
    }
    if (more) choices.push({ title: host.t("Next Page"), page: `favorites:${offset + favoritesPageSize}` });
    return {
      title: tab.title,
      sections: tracks.length ? [{ title: tab.title, style: "songs", tracks }] : [],
      tabs,
      filters: choices.length ? [choices] : [],
    };
  }

  const storefront = catalogStorefront();
  let sections;
  if (page === "radio") {
    const modes = await stationModes(personalClient());
    sections = modes.length ? [{ style: "modes", modes }] : [];
  } else if (page === "charts") {
    sections = await chartSections(storefront, 100);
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
  return { title: tab.title, subtitle: page === "charts" ? storefront.toUpperCase() : "", sections, tabs };
}
