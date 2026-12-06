import { contextBridge, ipcRenderer } from "electron";

// Expose a typed, safe API to the renderer process
contextBridge.exposeInMainWorld("muze", {
  scanLibrary: (musicPath: string, options?: { organize?: boolean }) =>
    ipcRenderer.invoke("scan-library", musicPath, options),

  undoLastOrganize: () => ipcRenderer.invoke("undo-last-organize"),

  getCoverArt: (coverPath: string) =>
    ipcRenderer.invoke("get-cover-art", coverPath),

  chooseLibraryImage: (folderPath: string, kind: "artist" | "album") =>
    ipcRenderer.invoke("choose-library-image", folderPath, kind),

  getSongRating: (songId: string) =>
    ipcRenderer.invoke("get-song-rating", songId),

  saveSongRating: (songId: string, rating: number, review: string) =>
    ipcRenderer.invoke("save-song-rating", songId, rating, review),

  getAlbumRating: (albumId: string) =>
    ipcRenderer.invoke("get-album-rating", albumId),

  saveAlbumRating: (albumId: string, rating: number, review: string) =>
    ipcRenderer.invoke("save-album-rating", albumId, rating, review),

  recordPlay: (songId: string) => ipcRenderer.invoke("record-play", songId),

  getRecentlyPlayed: (limit: number) =>
    ipcRenderer.invoke("get-recently-played", limit),

  getKnowledgeGraphSummary: () => ipcRenderer.invoke("get-knowledge-graph-summary"),

  getTrackIntelligence: (songId: string) => ipcRenderer.invoke("get-track-intelligence", songId),

  getGraphNeighborhood: (entityId: string, depth?: number) => ipcRenderer.invoke("get-graph-neighborhood", entityId, depth),
  getGraphOverview: () => ipcRenderer.invoke("get-graph-overview"),
  getGenreDistribution: () => ipcRenderer.invoke("get-genre-distribution"),
  getEnrichmentDashboard: () => ipcRenderer.invoke("get-enrichment-dashboard"),
  searchGraphEntities: (query: string, limit?: number) => ipcRenderer.invoke("search-graph-entities", query, limit),
  getEntityPlayableTracks: (entityId: string, limit?: number) => ipcRenderer.invoke("get-entity-playable-tracks", entityId, limit),
  getSonicWalkNext: (seedSongId: string, excludeSongIds?: string[]) => ipcRenderer.invoke("get-sonic-walk-next", seedSongId, excludeSongIds),
  findGraphPath: (sourceId: string, targetId: string) => ipcRenderer.invoke("find-graph-path", sourceId, targetId),

  getLyrics: (request: unknown) => ipcRenderer.invoke("get-lyrics", request),

  getYoutubeInfo: (url: string) => ipcRenderer.invoke("yt-fetch-info", url),

  downloadYoutubeAudio: (downloadId: string, request: unknown) =>
    ipcRenderer.invoke("yt-download", downloadId, request),

  getYoutubePlaylistInfo: (url: string) => ipcRenderer.invoke("yt-fetch-playlist-info", url),

  downloadYoutubePlaylist: (downloadId: string, request: unknown) =>
    ipcRenderer.invoke("yt-download-playlist", downloadId, request),

  onYoutubePlaylistDownloadProgress: (cb: (progress: unknown) => void) => {
    const listener = (_event: unknown, progress: unknown) => cb(progress);
    ipcRenderer.on("yt-playlist-download-progress", listener);
    return () => ipcRenderer.removeListener("yt-playlist-download-progress", listener);
  },

  cancelYoutubeDownload: (downloadId: string) =>
    ipcRenderer.invoke("yt-cancel-download", downloadId),

  onYoutubeDownloadProgress: (cb: (progress: unknown) => void) => {
    const listener = (_event: unknown, progress: unknown) => cb(progress);
    ipcRenderer.on("yt-download-progress", listener);
    return () => ipcRenderer.removeListener("yt-download-progress", listener);
  },

  openMusicFolder: () => ipcRenderer.invoke("open-music-folder"),

  getSettings: () => ipcRenderer.invoke("get-settings"),

  saveSettings: (settings: unknown) =>
    ipcRenderer.invoke("save-settings", settings),

  windowMinimize: () => ipcRenderer.invoke("window-minimize"),

  windowToggleMaximize: () => ipcRenderer.invoke("window-toggle-maximize"),

  windowClose: () => ipcRenderer.invoke("window-close"),

  maximizeFromMini: () => ipcRenderer.invoke("maximize-from-mini"),

  setPlayerFullscreen: (enabled: boolean) =>
    ipcRenderer.invoke("set-player-fullscreen", enabled),

  // Listen for OS media key events pushed from main
  onMediaNext: (cb: () => void) => {
    ipcRenderer.on("media-next", cb);
    return () => ipcRenderer.removeListener("media-next", cb);
  },
  onMediaPrev: (cb: () => void) => {
    ipcRenderer.on("media-prev", cb);
    return () => ipcRenderer.removeListener("media-prev", cb);
  },
  onMediaPlayPause: (cb: () => void) => {
    ipcRenderer.on("media-play-pause", cb);
    return () => ipcRenderer.removeListener("media-play-pause", cb);
  },
});
