export const isCatalogSong = (id) => typeof id === "string" && /^\d+$/.test(id);
export const isLibrarySong = (id) => typeof id === "string" && /^i\.[\w-]+$/.test(id);
export const isSongResource = (item) => item?.type === "songs" || item?.type === "library-songs";

const albumKinds = new Set(["album", "single", "ep", "compilation"]);

export function artworkUrl(artwork, size = 600) {
  if (typeof artwork?.url !== "string") return "";
  const dimension = (value) => String(Number.isFinite(value) && value > 0 ? Math.min(size, value) : size);
  return artwork.url
    .replaceAll("{w}", dimension(artwork.width))
    .replaceAll("{h}", dimension(artwork.height))
    .replaceAll("{c}", "cc")
    .replaceAll("{f}", "jpg");
}

function artistLinks(resource, storefront, fallback, fallbackName) {
  const artists = resource.relationships?.artists?.data ?? [];
  const links = artists.flatMap((artist) => {
    if (artist.type !== "artists" && artist.type !== "library-artists") return [];
    const id = artist.type === "artists" ? `${storefront}:${artist.id}` : artist.id;
    const name = artist.attributes?.name ?? (artists.length === 1 ? fallbackName : "");
    const imageUrl = artworkUrl(artist.attributes?.artwork);
    return name && artist.id ? [{ id, name, ...(imageUrl ? { imageUrl } : {}) }] : [];
  });
  return links.length || !fallbackName ? links
    : [{ id: `${storefront}:${fallback}:${fallbackName}`, name: fallbackName }];
}

export function toItem(resource, storefront, size) {
  const a = resource.attributes ?? {};
  const item = { id: resource.id, name: a.name ?? "" };
  const imageUrl = artworkUrl(a.artwork, size);
  if (imageUrl) item.imageUrl = imageUrl;

  if (resource.type === "library-albums" || resource.type === "albums") {
    const catalog = resource.type === "albums";
    if (catalog) item.id = `${storefront}:${item.id}`;
    item.artists = artistLinks(resource, storefront, catalog ? `album-artist:${resource.id}` : "artist-name", a.artistName);
    item.trackCount = a.trackCount ?? 0;
    const kind = typeof a.albumType === "string" ? a.albumType.toLowerCase() : "";
    if (albumKinds.has(kind)) item.kind = kind;
    else if (a.isCompilation) item.kind = "compilation";
    else if (a.isSingle) item.kind = "single";
    if (typeof a.releaseDate === "string") item.released = a.releaseDate;
    if (typeof a.dateAdded === "string") item.added = a.dateAdded;
    if (typeof a.copyright === "string") item.copyright = a.copyright;
    if (!catalog) item.saved = true;
  } else if (resource.type === "playlists" || resource.type === "library-playlists") {
    item.description = a.description?.standard ?? a.description?.short ?? "";
    item.owner = a.curatorName ?? "";
    if (resource.type === "playlists") item.id = `${storefront}:${item.id}`;
    else {
      item.fixed = a.canDelete === false && !a.hasCatalog;
      item.mine = a.canEdit === true || item.fixed;
      item.saved = !item.mine;
    }
    item.trackCount = a.trackCount ?? 0;
  } else if (resource.type === "artists" || resource.type === "library-artists") {
    if (resource.type === "artists") item.id = `${storefront}:${item.id}`;
    if (typeof a.isFavorite === "boolean") item.following = a.isFavorite;
  }
  return item;
}

export function toTracks(songs, storefront, size) {
  return (songs ?? []).filter(isSongResource).map((song) => toTrack(song, storefront, size));
}

export function toTrack(song, storefront, size) {
  const a = song.attributes ?? {};
  const play = a.playParams;
  const linkedCatalog = song.relationships?.catalog?.data?.find((item) => item.type === "songs");
  const catalogId = [play?.catalogId, linkedCatalog?.id, play?.reportingId, song.type === "songs" ? song.id : ""]
    .map((id) => String(id ?? "")).find(isCatalogSong);
  const uploadId = [play?.id, song.id].find(isLibrarySong);
  const uploaded = !catalogId && song.type === "library-songs" && play?.kind === "song" && uploadId;
  const album = song.relationships?.albums?.data?.[0];
  const catalogAttributes = linkedCatalog?.attributes;
  const linkAlbum = (a.url ?? catalogAttributes?.url)?.match(/^https:\/\/music\.apple\.com\/([a-z]{2})\/album\/(?:[^/]+\/)?(\d+)/i);
  const albumId = album?.type === "library-albums" ? album.id
    : album?.type === "albums" ? `${storefront}:${album.id}`
    : linkAlbum ? `${linkAlbum[1].toLowerCase()}:${linkAlbum[2]}` : "";
  const imageUrl = artworkUrl(album?.attributes?.artwork ?? a.artwork ?? catalogAttributes?.artwork, size);
  return {
    id: catalogId || uploaded || song.id,
    name: a.name ?? "",
    artists: artistLinks(song, storefront, catalogId ? `song-artist:${catalogId}` : "artist-name", a.artistName),
    album: {
      id: albumId,
      name: album?.attributes?.name ?? a.albumName ?? catalogAttributes?.albumName ?? "",
      ...(imageUrl ? { imageUrl } : {}),
    },
    duration: a.durationInMillis ?? 0,
    url: typeof a.url === "string" && a.url.startsWith("https://music.apple.com/")
      ? a.url
      : catalogId ? `https://music.apple.com/${storefront}/song/${catalogId}` : "",
    unavailable: !uploaded && (!catalogId || (!play && song.type === "songs")),
    ...(typeof a.dateAdded === "string" ? { added: a.dateAdded } : {}),
  };
}
