import { findCatalog, parseMusicLink } from "./catalog.mjs";
import { error, hasSession } from "./account.mjs";
import { personalStation } from "./browse.mjs";
import { toItem, toTracks } from "./library.mjs";
import * as libraryFunctions from "./library.mjs";
import * as browseFunctions from "./browse.mjs";
import { liked as originalLiked } from "./favorites.mjs";
import { lyrics as originalLyrics } from "./lyrics.mjs";
import { stream as originalStream } from "./playback.mjs";
import { signOut as originalSignOut } from "./account.mjs";
import { requestMotionArtwork, resetMotionArtwork, withMotionArtwork } from "./motion-artwork.mjs";

export { account, signIn } from "./account.mjs";
export { addToPlaylist, createPlaylist, playlists } from "./library.mjs";
export { suggest } from "./catalog.mjs";
export { isLiked, like, saveAlbum, savePlaylist } from "./favorites.mjs";

export async function album(params) { return withMotionArtwork(await libraryFunctions.album(params)); }
export async function artist(params) { return withMotionArtwork(await libraryFunctions.artist(params)); }
export async function library(params) { return withMotionArtwork(await libraryFunctions.library(params)); }
export async function playlist(params) { return withMotionArtwork(await libraryFunctions.playlist(params)); }
export async function browse(params) { return withMotionArtwork(await browseFunctions.browse(params)); }
export async function home(params) { return withMotionArtwork(await browseFunctions.home(params)); }
export async function recent(params) { return withMotionArtwork(await browseFunctions.recent(params)); }
export async function station(params) { return withMotionArtwork(await browseFunctions.station(params)); }
export async function liked(params) { return withMotionArtwork(await originalLiked(params)); }
export function stream(params) { requestMotionArtwork(params?.id); return originalStream(params); }
export function lyrics(params) { requestMotionArtwork(params?.id); return originalLyrics(params); }
export async function signOut(params) {
  try { return await originalSignOut(params); }
  finally { resetMotionArtwork(); }
}

const openAction = "open-apple-music";
const stationAction = "play-personal-station";

export async function search({ query = "", kind = "tracks", offset = 0 }) {
  const { items, more, storefront } = await findCatalog(query.trim(), kind, offset);
  const results = kind === "tracks" ? toTracks(items, storefront) : items.map((item) => toItem(item, storefront));
  return withMotionArtwork({ [kind]: results, more });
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
