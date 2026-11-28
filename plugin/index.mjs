import { findCatalog, parseMusicLink } from "./catalog.mjs";
import { error, hasSession } from "./account.mjs";
import { personalStation } from "./browse.mjs";
import { toItem, toTracks } from "./library.mjs";
import { stream as mygoStream, resetPlayback } from "./mygo-playback.mjs";

export { account, signIn, signOut } from "./account.mjs";
export { addToPlaylist, album, artist, createPlaylist, library, playlist, playlists } from "./library.mjs";
export { suggest } from "./catalog.mjs";
export { browse, home, recent, station } from "./browse.mjs";
export { liked, isLiked, like, saveAlbum, savePlaylist } from "./favorites.mjs";
export { lyrics } from "./lyrics.mjs";

const openAction = "open-apple-music";
const stationAction = "play-personal-station";

export async function search({ query = "", kind = "tracks", offset = 0 }) {
  const { items, more, storefront } = await findCatalog(query.trim(), kind, offset);
  const results = kind === "tracks" ? toTracks(items, storefront) : items.map((item) => toItem(item, storefront));
  return { [kind]: results, more };
}

export async function stream({ id, quality }) {
  const session = host.storage.get("appleMusicAccount");
  if (!session?.userToken) {
    throw Object.assign(new Error(host.t("Sign in to play Apple Music songs.")), { code: "signIn" });
  }
  if (host.storage.get("mediaUserToken") !== session.userToken) {
    resetPlayback();
    host.storage.remove("resolved");
    host.storage.set("mediaUserToken", session.userToken);
  }
  const result = await mygoStream({ id, quality });
  if (host.storage.get("appleMusicAccount")?.id !== session.id) {
    throw Object.assign(new Error(host.t("The Apple Music account changed.")), { code: "signIn" });
  }
  return result;
}

export function trackMenu({ track }) {
  const items = [];
  if (hasSession()) items.push({ id: stationAction, title: host.t("Play Your Station") });
  const link = parseMusicLink(track.url);
  if (link?.type === "song" && link.id === track.id) {
    items.push({ id: openAction, title: host.t("Open in Apple Music") });
  }
  return items;
}

export async function menuAction({ id, track }) {
  if (id === stationAction) {
    if (!hasSession()) throw error("signIn", "Sign in to play Apple Music songs.");
    const station = await personalStation();
    if (!station) throw error("unavailable", "Your Apple Music station is unavailable.");
    return { station: { id: station.id } };
  }
  const link = parseMusicLink(track.url);
  if (id !== openAction || link?.type !== "song" || link.id !== track.id) {
    throw Object.assign(new Error(host.t("This song has no Apple Music link.")), { code: "unavailable" });
  }
  host.openURL(link.url);
  return {};
}
