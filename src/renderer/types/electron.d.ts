import type {
  AppSettings, LyricsRequest, LyricsResult,
  YoutubeDownloadRequest, YoutubeDownloadResult, YoutubeInfoResult,
  YoutubePlaylistInfoResult, YoutubePlaylistDownloadRequest, YoutubePlaylistDownloadResult,
  YoutubePlaylistDownloadProgress,
} from './index'

interface MuzeElectronAPI {
  scanLibrary: (musicPath: string, options?: { organize?: boolean }) => Promise<{ success: true; data: import('./index').Library } | { success: false; error: string }>
  undoLastOrganize: () => Promise<
    | { success: true; data: { restored: number; skipped: number } }
    | { success: false; error: string }
  >
  getCoverArt: (coverPath: string) => Promise<string | null>
  chooseLibraryImage: (folderPath: string, kind: 'artist' | 'album') => Promise<
    | { success: true; imagePath: string }
    | { success: false; canceled?: boolean; error?: string }
  >
  getSongRating: (songId: string) => Promise<{ rating: number; review: string } | null>
  saveSongRating: (songId: string, rating: number, review: string) => Promise<void>
  getAlbumRating: (albumId: string) => Promise<{ rating: number; review: string } | null>
  saveAlbumRating: (albumId: string, rating: number, review: string) => Promise<void>
  recordPlay: (songId: string) => Promise<void>
  getRecentlyPlayed: (limit: number) => Promise<Array<{ song_id: string; played_at: string }>>
  getKnowledgeGraphSummary: () => Promise<{ entities: number; edges: number; pendingJobs: number }>
  getTrackIntelligence: (songId: string) => Promise<import('./index').TrackIntelligence | null>
  getGraphNeighborhood: (entityId: string, depth?: number) => Promise<import('./index').GraphData>
  getGraphOverview: () => Promise<import('./index').GraphData>
  getGenreDistribution: () => Promise<import('./index').GenreDistribution[]>
  getEnrichmentDashboard: () => Promise<import('./index').EnrichmentDashboard>
  searchGraphEntities: (query: string, limit?: number) => Promise<import('./index').GraphNode[]>
  getEntityPlayableTracks: (entityId: string, limit?: number) => Promise<import('./index').EntityPlayableTracks>
  getSonicWalkNext: (seedSongId: string, excludeSongIds?: string[]) => Promise<import('./index').SonicWalkStep | null>
  findGraphPath: (sourceId: string, targetId: string) => Promise<import('./index').GraphPathResult>
  getLyrics: (request: LyricsRequest) => Promise<LyricsResult>
  getYoutubeInfo: (url: string) => Promise<YoutubeInfoResult>
  downloadYoutubeAudio: (downloadId: string, request: YoutubeDownloadRequest) => Promise<YoutubeDownloadResult>
  getYoutubePlaylistInfo: (url: string) => Promise<YoutubePlaylistInfoResult>
  downloadYoutubePlaylist: (downloadId: string, request: YoutubePlaylistDownloadRequest) => Promise<YoutubePlaylistDownloadResult>
  onYoutubePlaylistDownloadProgress: (cb: (progress: YoutubePlaylistDownloadProgress) => void) => () => void
  cancelYoutubeDownload: (downloadId: string) => Promise<boolean>
  onYoutubeDownloadProgress: (cb: (progress: import('./index').YoutubeDownloadProgress) => void) => () => void
  openMusicFolder: () => Promise<string | null>
  getSettings: () => Promise<AppSettings>
  saveSettings: (settings: Partial<AppSettings>) => Promise<void>
  windowMinimize: () => Promise<void>
  windowToggleMaximize: () => Promise<void>
  windowClose: () => Promise<void>
  maximizeFromMini: () => Promise<void>
  setPlayerFullscreen: (enabled: boolean) => Promise<void>
  onMediaNext: (cb: () => void) => () => void
  onMediaPrev: (cb: () => void) => () => void
  onMediaPlayPause: (cb: () => void) => () => void
}

declare global {
  interface Window {
    muze: MuzeElectronAPI
  }
}

export {}
