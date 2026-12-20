import { parseMusicLink } from "./catalog.mjs";
import { error, hasSession } from "./account.mjs";
import { personalStation, songStation } from "./browse.mjs";
import { isCatalogSong } from "./models.mjs";

export { account, profile, signIn, signOut, testConnection } from "./account.mjs";
export { album, artist, library, playlist, playlists } from "./library.mjs";
export { addToPlaylist, createPlaylist, deletePlaylist, movePlaylistTrack, removeFromPlaylist, renamePlaylist } from "./playlists.mjs";
export { search, similar, suggest } from "./catalog.mjs";
export { browse, home, hotSearches, recent, station } from "./browse.mjs";
export { liked, isLiked, like, saveAlbum, savePlaylist } from "./favorites.mjs";
export { lyrics } from "./lyrics.mjs";
export { scrobble } from "./activity.mjs";
export { stream } from "./playback.mjs";

const openAction = "open-apple-music";
const stationAction = "play-personal-station";
const songStationAction = "play-song-station";

export function trackMenu({ track }) {
  const items = [];
  if (hasSession()) {
    items.push({ id: stationAction, title: host.t("Play Your Station") });
    if (isCatalogSong(track.id) && !track.unavailable) {
      items.push({ id: songStationAction, title: host.t("Play Song Station") });
    }
  }
  const link = parseMusicLink(track.url);
  if (link?.type === "song" && link.id === track.id) {
    items.push({ id: openAction, title: host.t("Open in Apple Music") });
  }
  return items;
}

export async function menuAction({ id, track }) {
  if (id === stationAction || (id === songStationAction && isCatalogSong(track.id))) {
    if (!hasSession()) throw error("signIn", "Sign in to play Apple Music songs.");
    const station = id === songStationAction ? await songStation(track.id) : await personalStation();
    if (!station) throw error("unavailable", "This Apple Music station is unavailable.");
    return { station: { id: station.id } };
  }
  const link = parseMusicLink(track.url);
  if (id !== openAction || link?.type !== "song" || link.id !== track.id) {
    throw Object.assign(new Error(host.t("This song has no Apple Music link.")), { code: "unavailable" });
  }
  host.openURL(link.url);
  return {};
}
