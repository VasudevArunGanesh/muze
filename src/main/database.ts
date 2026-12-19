/**
 * Muze's local, durable music knowledge store.
 * Files remain the source of truth; this graph is a derived local index.
 */
import Database from 'better-sqlite3'
import { app } from 'electron'
import { createHash } from 'crypto'
import { createReadStream, existsSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import type { Library, Song } from '../renderer/types'

interface LegacyData {
  songRatings?: Record<string, { rating: number; review: string; updatedAt: string }>
  albumRatings?: Record<string, { rating: number; review: string; updatedAt: string }>
  playHistory?: Array<{ songId: string; playedAt: string }>
}

let db: Database.Database | null = null
function database(): Database.Database { if (!db) throw new Error('Knowledge database has not been initialized.'); return db }
function now(): string { return new Date().toISOString() }
function localId(kind: string, id: string): string { return `muze:${kind}:${id}` }

function fileDigest(filePath: string): Promise<string> {
  // Do not use readFileSync here: reading a large library on Electron's main
  // process makes Windows mark the player as unresponsive. Streams yield back
  // to the event loop between chunks while retaining a full content identity.
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 })
    stream.on('data', (chunk: Buffer | string) => hash.update(chunk))
    stream.once('error', reject)
    stream.once('end', () => resolve(hash.digest('hex')))
  })
}

function migrateLegacyJson(sqlite: Database.Database): void {
  const legacyPath = join(app.getPath('userData'), 'muze-db.json')
  if (!existsSync(legacyPath) || sqlite.prepare("SELECT value FROM graph_settings WHERE key = 'legacy_json_migrated'").get()) return
  try {
    const legacy = JSON.parse(readFileSync(legacyPath, 'utf8')) as LegacyData
    const rating = sqlite.prepare('INSERT OR REPLACE INTO ratings (entity_id, rating, review, updated_at) VALUES (?, ?, ?, ?)')
    const play = sqlite.prepare('INSERT OR IGNORE INTO play_events (file_hint, played_at) VALUES (?, ?)')
    sqlite.transaction(() => {
      for (const [songId, value] of Object.entries(legacy.songRatings ?? {})) rating.run(localId('legacy-song', songId), value.rating, value.review, value.updatedAt)
      for (const [albumId, value] of Object.entries(legacy.albumRatings ?? {})) rating.run(localId('legacy-album', albumId), value.rating, value.review, value.updatedAt)
      for (const event of legacy.playHistory ?? []) play.run(event.songId, event.playedAt)
      sqlite.prepare("INSERT INTO graph_settings (key, value) VALUES ('legacy_json_migrated', ?)").run(now())
    })()
  } catch { /* preserve an unreadable legacy file rather than blocking playback */ }
}

export function initDatabase(): void {
  db = new Database(join(app.getPath('userData'), 'muze-knowledge.db'))
  const sqlite = database()
  sqlite.pragma('journal_mode = WAL')
  sqlite.pragma('foreign_keys = ON')
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS graph_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS entities (
      id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'muze',
      canonical_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(provider, canonical_id)
    );
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY, current_path TEXT NOT NULL UNIQUE, content_hash TEXT NOT NULL UNIQUE,
      library_song_id TEXT UNIQUE, size_bytes INTEGER NOT NULL, modified_at_ms INTEGER NOT NULL, format TEXT, duration_seconds INTEGER,
      fingerprint TEXT, fingerprint_duration INTEGER, recording_entity_id TEXT REFERENCES entities(id),
      first_seen_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS edges (
      source_id TEXT NOT NULL REFERENCES entities(id), relation TEXT NOT NULL, target_id TEXT NOT NULL REFERENCES entities(id),
      provider TEXT NOT NULL DEFAULT 'muze', confidence REAL NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (source_id, relation, target_id, provider)
    );
    CREATE TABLE IF NOT EXISTS claims (
      entity_id TEXT NOT NULL REFERENCES entities(id), predicate TEXT NOT NULL, value_json TEXT NOT NULL,
      provider TEXT NOT NULL, confidence REAL NOT NULL DEFAULT 1, observed_at TEXT NOT NULL,
      PRIMARY KEY (entity_id, predicate, provider)
    );
    CREATE TABLE IF NOT EXISTS enrichment_jobs (
      file_id TEXT NOT NULL REFERENCES files(id), provider TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, next_attempt_at TEXT, updated_at TEXT NOT NULL,
      PRIMARY KEY (file_id, provider)
    );
    CREATE TABLE IF NOT EXISTS ratings (entity_id TEXT PRIMARY KEY, rating INTEGER NOT NULL, review TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS play_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, file_id TEXT REFERENCES files(id), file_hint TEXT, played_at TEXT NOT NULL,
      UNIQUE(file_hint, played_at)
    );
    CREATE INDEX IF NOT EXISTS idx_edges_target ON edges(target_id, relation);
    CREATE INDEX IF NOT EXISTS idx_jobs_pending ON enrichment_jobs(status, next_attempt_at);
    CREATE INDEX IF NOT EXISTS idx_play_events_file ON play_events(file_id, played_at DESC);
  `)
  // A database created by an earlier prerelease schema can be upgraded in place.
  try { sqlite.exec('ALTER TABLE files ADD COLUMN library_song_id TEXT') } catch { /* already present */ }
  sqlite.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_files_library_song_id ON files(library_song_id)')

  // Upgrade AcoustID jobs that matched audio fingerprints and have acoustid_track_id claims
  try {
    sqlite.prepare(`
      UPDATE enrichment_jobs
      SET status = 'complete', last_error = NULL, updated_at = ?
      WHERE provider = 'acoustid'
        AND status = 'unmatched'
        AND last_error = 'Matched AcoustID track has no linked MusicBrainz recording'
        AND file_id IN (SELECT entity_id FROM claims WHERE predicate = 'acoustid_track_id')
    `).run(now())
  } catch { /* ignore */ }

  // Clean up duplicate and mangled muze:artist-name entities by re-pointing edges to the canonical artist
  try {
    sqlite.exec(`
      DELETE FROM edges WHERE (source_id LIKE 'muze:artist-name:%' OR target_id LIKE 'muze:artist-name:%') AND relation IN ('shares_genre', 'has_genre', 'has_tag');

      UPDATE edges
      SET target_id = (
        SELECT p.target_id
        FROM edges rep
        JOIN edges rep2 ON rep2.source_id = rep.source_id AND rep2.relation = 'represents' AND rep2.target_id != rep.target_id
        JOIN edges p ON p.source_id = rep2.target_id AND p.relation = 'performed_by'
        JOIN entities a ON a.id = p.target_id AND a.id NOT LIKE 'muze:artist-name:%'
        WHERE rep.target_id = edges.source_id AND rep.relation = 'represents'
        LIMIT 1
      )
      WHERE relation = 'performed_by'
        AND target_id LIKE 'muze:artist-name:%'
        AND EXISTS (
          SELECT 1
          FROM edges rep
          JOIN edges rep2 ON rep2.source_id = rep.source_id AND rep2.relation = 'represents' AND rep2.target_id != rep.target_id
          JOIN edges p ON p.source_id = rep2.target_id AND p.relation = 'performed_by'
          JOIN entities a ON a.id = p.target_id AND a.id NOT LIKE 'muze:artist-name:%'
          WHERE rep.target_id = edges.source_id AND rep.relation = 'represents'
        );

      UPDATE edges
      SET target_id = (
        SELECT a.id FROM entities a
        WHERE a.type = 'artist' AND a.id NOT LIKE 'muze:artist-name:%'
          AND LOWER(a.name) = (SELECT LOWER(m.name) FROM entities m WHERE m.id = edges.target_id)
        LIMIT 1
      )
      WHERE relation = 'performed_by'
        AND target_id LIKE 'muze:artist-name:%'
        AND EXISTS (
          SELECT 1 FROM entities a
          WHERE a.type = 'artist' AND a.id NOT LIKE 'muze:artist-name:%'
            AND LOWER(a.name) = (SELECT LOWER(m.name) FROM entities m WHERE m.id = edges.target_id)
        );

      DELETE FROM edges WHERE source_id LIKE 'muze:artist-name:%' OR target_id LIKE 'muze:artist-name:%';
      DELETE FROM entities WHERE id LIKE 'muze:artist-name:%';
    `)
  } catch { /* ignore */ }

  migrateLegacyJson(sqlite)
  materializeFeaturedArtists(sqlite)
  materializeGraphRelationships(sqlite)
}

function upsertEntity(id: string, type: string, name: string, provider = 'muze', canonicalId: string | null = null): string {
  const stamp = now()
  // MusicBrainz canonical IDs are globally stable. Reuse the already-created
  // node if two normalizers derive different local IDs for the same entity.
  if (canonicalId != null) {
    const existing = database().prepare('SELECT id FROM entities WHERE provider = ? AND canonical_id = ?').get(provider, canonicalId) as { id: string } | undefined
    if (existing) {
      database().prepare('UPDATE entities SET name = ?, updated_at = ? WHERE id = ?').run(name, stamp, existing.id)
      return existing.id
    }
  }
  database().prepare(`INSERT INTO entities (id, type, name, provider, canonical_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at`).run(id, type, name, provider, canonicalId, stamp, stamp)
  return id
}
function upsertEdge(sourceId: string, relation: string, targetId: string, provider = 'muze', confidence = 1): void {
  const stamp = now()
  database().prepare(`INSERT INTO edges (source_id, relation, target_id, provider, confidence, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source_id, relation, target_id, provider)
    DO UPDATE SET confidence = excluded.confidence, updated_at = excluded.updated_at`).run(sourceId, relation, targetId, provider, confidence, stamp, stamp)
}
function queue(fileId: string, provider: 'musicbrainz' | 'acoustid'): void {
  database().prepare(`INSERT INTO enrichment_jobs (file_id, provider, status, updated_at) VALUES (?, ?, 'pending', ?)
    ON CONFLICT(file_id, provider) DO NOTHING`).run(fileId, provider, now())
}

async function ingestSong(song: Song, artistName: string, albumName: string): Promise<boolean> {
  if (!existsSync(song.filePath)) return false
  const info = statSync(song.filePath)
  const modifiedAtMs = Math.round(info.mtimeMs)
  const existing = database().prepare('SELECT id, size_bytes, modified_at_ms FROM files WHERE current_path = ?').get(song.filePath) as { id: string; size_bytes: number; modified_at_ms: number } | undefined
  if (existing && existing.size_bytes === info.size && existing.modified_at_ms === modifiedAtMs) {
    // Clear any stale file record that claimed this library_song_id before updating
    database().prepare('UPDATE files SET library_song_id = NULL WHERE library_song_id = ? AND id != ?').run(song.id, existing.id)
    database().prepare('UPDATE files SET library_song_id = ?, updated_at = ? WHERE id = ?').run(song.id, now(), existing.id)
    return false
  }
  const hash = await fileDigest(song.filePath)
  const fileId = localId('file', hash)
  const artistId = song.musicBrainzArtistId ? `musicbrainz:artist:${song.musicBrainzArtistId}` : localId('artist', song.artistId)
  const releaseId = song.musicBrainzReleaseId ? `musicbrainz:release:${song.musicBrainzReleaseId}` : localId('release', song.albumId)
  const recordingId = song.musicBrainzRecordingId ? `musicbrainz:recording:${song.musicBrainzRecordingId}` : localId('recording', hash)
  upsertEntity(fileId, 'file', song.fileName)
  upsertEntity(recordingId, 'recording', song.title, song.musicBrainzRecordingId ? 'musicbrainz' : 'muze', song.musicBrainzRecordingId ?? null)
  upsertEntity(artistId, 'artist', artistName, song.musicBrainzArtistId ? 'musicbrainz' : 'muze', song.musicBrainzArtistId ?? null)
  upsertEntity(releaseId, 'release', albumName, song.musicBrainzReleaseId ? 'musicbrainz' : 'muze', song.musicBrainzReleaseId ?? null)
  upsertEdge(fileId, 'represents', recordingId)
  upsertEdge(recordingId, 'performed_by', artistId)
  upsertEdge(recordingId, 'appears_on', releaseId)

  // Index embedded local ID3/Vorbis/MP4 genres immediately so tracks without
  // MusicBrainz matches still connect into genre clusters & Sonic Walk
  if (song.genres && song.genres.length > 0) {
    for (const g of song.genres) {
      const slug = g.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
      if (!slug) continue
      const genreId = localId('genre', slug)
      upsertEntity(genreId, 'genre', g, 'muze', null)
      upsertEdge(recordingId, 'has_genre', genreId, 'muze', 0.9)
    }
  }

  // Extract and link any featured artists from song title (e.g. "(feat. Tim Henson)")
  const featMatch = song.title.match(/(?:[\(\[]|\s-?\s*)(?:feat\.?|ft\.?|featuring)\s+([^\)\]]+)[\)\]]?/i)
  if (featMatch && featMatch[1]) {
    const rawGuests = featMatch[1].split(/(?:\s*(?:,|&|and|\+)\s*)+/i)
    for (const raw of rawGuests) {
      const clean = raw.trim().replace(/^[@#]|[\(\)\[\]]/g, '').trim()
      if (clean.length >= 2 && !/^(?:remix|instrumental|edit|deluxe|version|live)$/i.test(clean)) {
        const guestId = localId('artist', clean.toLowerCase().replace(/[^a-z0-9]+/g, '-'))
        upsertEntity(guestId, 'artist', clean, 'muze')
        upsertEdge(recordingId, 'featured_artist', guestId, 'muze')
      }
    }
  }

  const stamp = now()

  // Safely clean up any stale file records that had this current_path with a different content_hash
  const staleFiles = database().prepare('SELECT id FROM files WHERE current_path = ? AND content_hash != ?').all(song.filePath, hash) as Array<{ id: string }>
  for (const stale of staleFiles) {
    database().prepare('DELETE FROM enrichment_jobs WHERE file_id = ?').run(stale.id)
    database().prepare('UPDATE play_events SET file_id = NULL WHERE file_id = ?').run(stale.id)
    database().prepare('DELETE FROM edges WHERE source_id = ? OR target_id = ?').run(stale.id, stale.id)
    database().prepare('DELETE FROM files WHERE id = ?').run(stale.id)
    database().prepare('DELETE FROM entities WHERE id = ?').run(stale.id)
  }
  database().prepare('UPDATE files SET library_song_id = NULL WHERE library_song_id = ? AND content_hash != ?').run(song.id, hash)

  database().prepare(`INSERT INTO files (id, current_path, content_hash, library_song_id, size_bytes, modified_at_ms, format, duration_seconds, recording_entity_id, first_seen_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(content_hash) DO UPDATE SET id = excluded.id, current_path = excluded.current_path, library_song_id = excluded.library_song_id,
    size_bytes = excluded.size_bytes, modified_at_ms = excluded.modified_at_ms, format = excluded.format, duration_seconds = excluded.duration_seconds,
    recording_entity_id = excluded.recording_entity_id, updated_at = excluded.updated_at`).run(fileId, song.filePath, hash, song.id, info.size, modifiedAtMs, song.format, song.duration, recordingId, stamp, stamp)
  if (!song.musicBrainzRecordingId) queue(fileId, 'musicbrainz')
  queue(fileId, 'acoustid')
  return true
}

/**
 * Upserts scan results without changing music files. Deliberately asynchronous:
 * scanning must never monopolize Electron's UI/main process.
 */
export async function synchronizeLibraryGraph(library: Library): Promise<void> {
  const total = library.artists.reduce((sum, artist) => sum + artist.albums.reduce((albumSum, album) => albumSum + album.songs.length, 0), 0)
  console.info(`[KnowledgeGraph] Starting local graph indexing for ${total} tracks.`)
  let processed = 0
  let updated = 0
  for (const artist of library.artists) {
    for (const album of artist.albums) {
      for (const song of album.songs) {
        try {
          if (await ingestSong(song, artist.name, album.name)) updated++
        } catch (err) {
          console.warn(`[KnowledgeGraph] Skipping track "${song.title}":`, err)
        }
        // Even tiny files may hash in one tick; regularly yield so window and
        // playback events continue to be handled during a first-time import.
        processed++
        if (processed % 25 === 0 || processed === total) console.info(`[KnowledgeGraph] Indexed ${processed}/${total} tracks.`)
        if (processed % 4 === 0) await new Promise<void>(resolve => setImmediate(resolve))
      }
    }
  }
  materializeFeaturedArtists()
  materializeGraphRelationships()
  console.info(`[KnowledgeGraph] Local graph index complete: ${updated} updated, ${total - updated} unchanged.`)
}

function fileIdForLegacyHint(hint: string): string | undefined {
  return (database().prepare('SELECT id FROM files WHERE library_song_id = ? OR current_path = ?').get(hint, hint) as { id: string } | undefined)?.id
}
export function getSongRating(songId: string): { rating: number; review: string } | null {
  const fileId = fileIdForLegacyHint(songId)
  return database().prepare('SELECT rating, review FROM ratings WHERE entity_id IN (?, ?, ?)').get(fileId, songId, localId('legacy-song', songId)) as { rating: number; review: string } | null
}
function ensureLocalUser(): string {
  const userId = 'muze:user:local'
  upsertEntity(userId, 'user', 'You')
  return userId
}
export function saveSongRating(songId: string, rating: number, review: string): void {
  const target = fileIdForLegacyHint(songId) ?? songId
  database().prepare('INSERT OR REPLACE INTO ratings VALUES (?, ?, ?, ?)').run(target, rating, review, now())
  upsertEdge(ensureLocalUser(), 'rated', target, 'muze-local', rating / 5)
  setEntityClaim(target, 'rating', rating, 'muze-local')
}
export function getAlbumRating(albumId: string): { rating: number; review: string } | null {
  return database().prepare('SELECT rating, review FROM ratings WHERE entity_id IN (?, ?)').get(albumId, localId('legacy-album', albumId)) as { rating: number; review: string } | null
}
export function saveAlbumRating(albumId: string, rating: number, review: string): void { database().prepare('INSERT OR REPLACE INTO ratings VALUES (?, ?, ?, ?)').run(albumId, rating, review, now()) }
export function recordPlay(songId: string): void {
  const stamp = now(); const fileId = fileIdForLegacyHint(songId)
  database().prepare('INSERT OR IGNORE INTO play_events (file_id, file_hint, played_at) VALUES (?, ?, ?)').run(fileId, songId, stamp)
  if (fileId) upsertEdge(ensureLocalUser(), 'played', fileId, 'muze-local')
}
export function getRecentlyPlayed(limit: number): Array<{ song_id: string; played_at: string }> {
  return database().prepare('SELECT COALESCE(files.library_song_id, play_events.file_hint, play_events.file_id) AS song_id, played_at FROM play_events LEFT JOIN files ON files.id = play_events.file_id ORDER BY played_at DESC LIMIT ?').all(limit) as Array<{ song_id: string; played_at: string }>
}

export interface PendingEnrichment { fileId: string; path: string; title: string; artist: string; album: string; duration: number; fingerprint: string | null }
export interface MusicBrainzMetadataCandidate { fileId: string; recordingId: string; recordingMbid: string; localAlbum: string | null }
export interface MusicBrainzRecordingMetadata {
  genres: string[]; tags: string[]; isrcs: string[]
  works: Array<{ id: string; title: string }>
  artistRelations: Array<{ id: string; name: string; relation: string }>
  featuredArtists?: Array<{ id?: string; name: string }>
  release: null | { id: string; title: string; date?: string; country?: string; status?: string; releaseGroup?: { id: string; title: string; primaryType?: string | null } }
}
export function nextEnrichmentJob(provider: 'musicbrainz' | 'acoustid'): PendingEnrichment | null {
  return database().prepare(`SELECT j.file_id AS fileId, f.current_path AS path, f.duration_seconds AS duration, f.fingerprint AS fingerprint,
    recording.name AS title, artist.name AS artist, release.name AS album FROM enrichment_jobs j JOIN files f ON f.id = j.file_id
    JOIN entities recording ON recording.id = f.recording_entity_id LEFT JOIN edges artist_edge ON artist_edge.source_id = recording.id AND artist_edge.relation = 'performed_by'
    LEFT JOIN entities artist ON artist.id = artist_edge.target_id LEFT JOIN edges release_edge ON release_edge.source_id = recording.id AND release_edge.relation = 'appears_on'
    LEFT JOIN entities release ON release.id = release_edge.target_id WHERE j.provider = ? AND j.status = 'pending'
    AND (j.next_attempt_at IS NULL OR j.next_attempt_at <= ?) ORDER BY j.updated_at LIMIT 1`).get(provider, now()) as PendingEnrichment | null
}
export function nextMusicBrainzMetadataCandidate(): MusicBrainzMetadataCandidate | null {
  return database().prepare(`SELECT f.id AS fileId, recording.id AS recordingId, recording.canonical_id AS recordingMbid,
    local_release.name AS localAlbum FROM files f JOIN entities recording ON recording.id = f.recording_entity_id
    LEFT JOIN edges local_representation ON local_representation.source_id = f.id AND local_representation.relation = 'represents' AND local_representation.provider = 'muze'
    LEFT JOIN edges local_album_edge ON local_album_edge.source_id = local_representation.target_id AND local_album_edge.relation = 'appears_on'
    LEFT JOIN entities local_release ON local_release.id = local_album_edge.target_id
    WHERE recording.provider = 'musicbrainz' AND recording.canonical_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.entity_id = recording.id AND c.predicate = 'musicbrainz_metadata_hydrated' AND c.provider = 'musicbrainz')
    AND (NOT EXISTS (SELECT 1 FROM claims c WHERE c.entity_id = recording.id AND c.predicate = 'musicbrainz_metadata_retry_after' AND c.provider = 'musicbrainz')
      OR json_extract((SELECT c.value_json FROM claims c WHERE c.entity_id = recording.id AND c.predicate = 'musicbrainz_metadata_retry_after' AND c.provider = 'musicbrainz'), '$') <= ?)
    ORDER BY f.updated_at LIMIT 1`).get(now()) as MusicBrainzMetadataCandidate | null
}
export function persistMusicBrainzRecordingMetadata(candidate: MusicBrainzMetadataCandidate, metadata: MusicBrainzRecordingMetadata): void {
  const provider = 'musicbrainz'
  for (const genre of metadata.genres) {
    const id = `musicbrainz:genre:${genre.toLowerCase().replace(/\s+/g, '-')}`
    const entityId = upsertEntity(id, 'genre', genre, provider, genre.toLowerCase())
    upsertEdge(candidate.recordingId, 'has_genre', entityId, provider)
  }
  for (const tag of metadata.tags) {
    const id = `musicbrainz:tag:${tag.toLowerCase().replace(/\s+/g, '-')}`
    const entityId = upsertEntity(id, 'tag', tag, provider, tag.toLowerCase())
    upsertEdge(candidate.recordingId, 'has_tag', entityId, provider)
  }
  if (metadata.isrcs.length) setEntityClaim(candidate.recordingId, 'isrcs', metadata.isrcs, provider)
  for (const work of metadata.works) {
    const workId = `musicbrainz:work:${work.id}`
    const entityId = upsertEntity(workId, 'work', work.title, provider, work.id)
    upsertEdge(candidate.recordingId, 'recording_of', entityId, provider)
  }
  for (const artist of metadata.artistRelations) {
    const artistId = `musicbrainz:artist:${artist.id}`
    const entityId = upsertEntity(artistId, 'artist', artist.name, provider, artist.id)
    const relation = artist.relation.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'related_to'
    upsertEdge(candidate.recordingId, relation, entityId, provider)
    if (relation.includes('guest') || relation.includes('featured')) {
      upsertEdge(candidate.recordingId, 'featured_artist', entityId, provider)
    }
  }
  if (metadata.featuredArtists) {
    for (const guest of metadata.featuredArtists) {
      if (!guest.name || !guest.name.trim()) continue
      const guestId = guest.id ? `musicbrainz:artist:${guest.id}` : localId('artist', guest.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-'))
      const entityId = upsertEntity(guestId, 'artist', guest.name, guest.id ? 'musicbrainz' : 'muze', guest.id ?? null)
      upsertEdge(candidate.recordingId, 'featured_artist', entityId, provider)
    }
  }
  if (metadata.release) {
    const releaseId = `musicbrainz:release:${metadata.release.id}`
    const entityId = upsertEntity(releaseId, 'release', metadata.release.title, provider, metadata.release.id)
    upsertEdge(candidate.recordingId, 'appears_on', entityId, provider)
    setEntityClaim(entityId, 'release_facts', { date: metadata.release.date, country: metadata.release.country, status: metadata.release.status }, provider)
    if (metadata.release.releaseGroup) {
      const group = metadata.release.releaseGroup
      const groupId = `musicbrainz:release-group:${group.id}`
      const groupEntityId = upsertEntity(groupId, 'release_group', group.title, provider, group.id)
      upsertEdge(entityId, 'part_of', groupEntityId, provider)
      if (group.primaryType) setEntityClaim(groupEntityId, 'primary_type', group.primaryType, provider)
    }
  }
  setEntityClaim(candidate.recordingId, 'musicbrainz_metadata_hydrated', true, provider)
  // A prior transient failure may have left a retry marker behind. It must not
  // keep the scheduler alive after this recording has been hydrated.
  database().prepare("DELETE FROM claims WHERE entity_id = ? AND predicate = 'musicbrainz_metadata_retry_after' AND provider = 'musicbrainz'").run(candidate.recordingId)
}
export function markMusicBrainzMetadataFailure(candidate: MusicBrainzMetadataCandidate, error: string): void {
  setEntityClaim(candidate.recordingId, 'musicbrainz_metadata_hydrated', { error: error.slice(0, 500) }, 'musicbrainz')
}
export function deferMusicBrainzMetadata(candidate: MusicBrainzMetadataCandidate, error: string, retryAfterMs = 120_000): void {
  setEntityClaim(candidate.recordingId, 'musicbrainz_metadata_retry_after', new Date(Date.now() + retryAfterMs).toISOString(), 'musicbrainz')
  setEntityClaim(candidate.recordingId, 'musicbrainz_metadata_last_error', error.slice(0, 500), 'musicbrainz')
}
export function nextMusicBrainzMetadataRetryAt(): number | null {
  const row = database().prepare(`SELECT retry.value_json AS value FROM claims retry
    WHERE retry.predicate = 'musicbrainz_metadata_retry_after' AND retry.provider = 'musicbrainz'
      AND NOT EXISTS (SELECT 1 FROM claims hydrated WHERE hydrated.entity_id = retry.entity_id
        AND hydrated.predicate = 'musicbrainz_metadata_hydrated' AND hydrated.provider = 'musicbrainz')
    ORDER BY retry.value_json LIMIT 1`).get() as { value: string } | undefined
  return row ? Date.parse(JSON.parse(row.value) as string) : null
}
/**
 * Version metadata hydration separately from the base recording match. Earlier
 * versions only read the recording response, which often omits releases and
 * release-group tags. Requeue those lightweight metadata jobs once so the
 * richer release/release-group lookup can fill the graph without rescanning
 * or refingerprinting the library.
 */
export function upgradeMusicBrainzMetadataHydration(): number {
  const sqlite = database()
  if (sqlite.prepare("SELECT value FROM graph_settings WHERE key = 'musicbrainz_metadata_hydration_v3'").get()) return 0
  const result = sqlite.transaction(() => {
    const deleted = sqlite.prepare("DELETE FROM claims WHERE predicate = 'musicbrainz_metadata_hydrated' AND provider = 'musicbrainz'").run()
    sqlite.prepare("INSERT INTO graph_settings (key, value) VALUES ('musicbrainz_metadata_hydration_v3', ?)").run(now())
    return deleted.changes
  })()
  return result
}
/** Retry the terminal failures caused by the old duplicate-node bug or a transient MB outage. */
export function retryTransientMusicBrainzMetadataFailures(): number {
  const sqlite = database()
  if (sqlite.prepare("SELECT value FROM graph_settings WHERE key = 'musicbrainz_metadata_transient_retry_v1'").get()) return 0
  const result = sqlite.transaction(() => {
    const deleted = sqlite.prepare(`DELETE FROM claims
      WHERE predicate = 'musicbrainz_metadata_hydrated' AND provider = 'musicbrainz'
        AND (value_json LIKE '%MusicBrainz metadata returned 5%' OR value_json LIKE '%UNIQUE constraint failed: entities.provider, entities.canonical_id%')`).run()
    sqlite.prepare("INSERT INTO graph_settings (key, value) VALUES ('musicbrainz_metadata_transient_retry_v1', ?)").run(now())
    return deleted.changes
  })()
  return result
}
export function completeEnrichment(fileId: string, provider: 'musicbrainz' | 'acoustid'): void { database().prepare("UPDATE enrichment_jobs SET status = 'complete', attempts = attempts + 1, last_error = NULL, updated_at = ? WHERE file_id = ? AND provider = ?").run(now(), fileId, provider) }
export function markEnrichmentUnmatched(fileId: string, provider: 'musicbrainz' | 'acoustid', reason: string): void {
  database().prepare("UPDATE enrichment_jobs SET status = 'unmatched', attempts = attempts + 1, last_error = ?, next_attempt_at = NULL, updated_at = ? WHERE file_id = ? AND provider = ?").run(reason, now(), fileId, provider)
}
export function deferEnrichment(fileId: string, provider: 'musicbrainz' | 'acoustid', error: string, retryAfterMs = 86_400_000): void {
  database().prepare("UPDATE enrichment_jobs SET status = 'pending', attempts = attempts + 1, last_error = ?, next_attempt_at = ?, updated_at = ? WHERE file_id = ? AND provider = ?").run(error.slice(0, 500), new Date(Date.now() + retryAfterMs).toISOString(), now(), fileId, provider)
}
export function setFileFingerprint(fileId: string, fingerprint: string, duration: number): void { database().prepare('UPDATE files SET fingerprint = ?, fingerprint_duration = ?, updated_at = ? WHERE id = ?').run(fingerprint, duration, now(), fileId) }
export function setEntityClaim(entityId: string, predicate: string, value: unknown, provider: string, confidence = 1): void {
  database().prepare(`INSERT INTO claims (entity_id, predicate, value_json, provider, confidence, observed_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(entity_id, predicate, provider)
    DO UPDATE SET value_json = excluded.value_json, confidence = excluded.confidence, observed_at = excluded.observed_at`).run(entityId, predicate, JSON.stringify(value), provider, confidence, now())
}
export function resumeConfiguredAcoustIdJobs(): number {
  const result = database().prepare(`UPDATE enrichment_jobs SET next_attempt_at = NULL, updated_at = ?
    WHERE provider = 'acoustid' AND status = 'pending' AND last_error IN ('AcoustID client key is not configured', 'Chromaprint fpcalc is not bundled yet')`).run(now())
  return result.changes
}
/** Re-run prior lookup-only results once after adding AcoustID track-id metadata resolution. */
export function upgradeAcoustIdTrackIdLookup(): number {
  const sqlite = database()
  if (sqlite.prepare("SELECT value FROM graph_settings WHERE key = 'acoustid_trackid_lookup_v1'").get()) return 0
  const result = sqlite.prepare(`UPDATE enrichment_jobs SET status = 'pending', next_attempt_at = NULL, updated_at = ?
    WHERE provider = 'acoustid' AND status = 'unmatched' AND last_error = 'No high-confidence AcoustID match'`).run(now())
  sqlite.prepare("INSERT INTO graph_settings (key, value) VALUES ('acoustid_trackid_lookup_v1', ?)").run(now())
  return result.changes
}
export function getEnrichmentQueueStatus(): Array<{ provider: string; status: string; count: number }> {
  return database().prepare('SELECT provider, status, COUNT(*) AS count FROM enrichment_jobs GROUP BY provider, status ORDER BY provider, status').all() as Array<{ provider: string; status: string; count: number }>
}
export function linkCanonicalRecording(
  fileId: string,
  mbid: string,
  title: string,
  primaryArtistName: string,
  confidence: number,
  provider: 'musicbrainz' | 'acoustid',
  primaryArtistMbid?: string | null,
  featuredArtists: Array<{ name: string; mbid?: string | null }> = []
): void {
  const sqlite = database()
  const recordingId = `musicbrainz:recording:${mbid}`

  // Retrieve the existing artist entity for this file from local scan if available
  const existingArtist = sqlite.prepare(`
    SELECT e.target_id
    FROM edges e
    JOIN edges r ON r.source_id = ? AND r.relation = 'represents'
    JOIN entities a ON a.id = e.target_id AND a.type = 'artist'
    WHERE e.source_id = r.target_id AND e.relation = 'performed_by'
    LIMIT 1
  `).get(fileId) as { target_id: string } | undefined

  const primaryArtistId = existingArtist?.target_id
    ?? (primaryArtistMbid ? `musicbrainz:artist:${primaryArtistMbid}` : localId('artist', primaryArtistName.trim().toLowerCase()))

  upsertEntity(recordingId, 'recording', title, 'musicbrainz', mbid)
  upsertEntity(primaryArtistId, 'artist', primaryArtistName, primaryArtistMbid ? 'musicbrainz' : 'muze', primaryArtistMbid ?? null)

  upsertEdge(fileId, 'represents', recordingId, provider, confidence)
  upsertEdge(recordingId, 'performed_by', primaryArtistId, provider, confidence)

  // Link any featured artists cleanly as distinct artist entities with 'featured_artist' relations
  for (const guest of featuredArtists) {
    if (!guest.name || !guest.name.trim()) continue
    const guestId = guest.mbid ? `musicbrainz:artist:${guest.mbid}` : localId('artist', guest.name.trim().toLowerCase())
    upsertEntity(guestId, 'artist', guest.name, guest.mbid ? 'musicbrainz' : 'muze', guest.mbid ?? null)
    upsertEdge(recordingId, 'featured_artist', guestId, provider, confidence)
  }

  sqlite.prepare('UPDATE files SET recording_entity_id = ?, updated_at = ? WHERE id = ?').run(recordingId, now(), fileId)
}
export function getKnowledgeGraphSummary(): { entities: number; edges: number; pendingJobs: number } {
  const sqlite = database()
  return { entities: (sqlite.prepare('SELECT COUNT(*) AS count FROM entities').get() as { count: number }).count,
    edges: (sqlite.prepare('SELECT COUNT(*) AS count FROM edges').get() as { count: number }).count,
    pendingJobs: (sqlite.prepare("SELECT COUNT(*) AS count FROM enrichment_jobs WHERE status = 'pending'").get() as { count: number }).count }
}

export interface TrackIntelligence {
  file: {
    id: string; path: string; format: string | null; durationSeconds: number | null
    sizeBytes: number; fingerprintGenerated: boolean; contentHashPrefix: string
  }
  recording: {
    id: string; title: string; musicBrainzId: string | null; artists: string[]; featuredArtists?: string[]; releases: string[]; genres: string[]; tags: string[]; works: string[]
  } | null
  matches: Array<{ provider: string; confidence: number }>
  enrichment: Array<{ provider: string; status: string; attempts: number; lastError: string | null }>
  acoustIdTrackId: string | null
}

/** Returns the locally persisted evidence behind a track's graph identity. */
export function getTrackIntelligence(songId: string): TrackIntelligence | null {
  const sqlite = database()
  const file = sqlite.prepare(`SELECT id, current_path AS path, format, duration_seconds AS durationSeconds,
    size_bytes AS sizeBytes, fingerprint, content_hash AS contentHash, recording_entity_id AS recordingId
    FROM files WHERE library_song_id = ?`).get(songId) as {
      id: string; path: string; format: string | null; durationSeconds: number | null; sizeBytes: number
      fingerprint: string | null; contentHash: string; recordingId: string | null
    } | undefined
  if (!file) return null
  const recording = file.recordingId
    ? sqlite.prepare('SELECT id, name, provider, canonical_id AS canonicalId FROM entities WHERE id = ?').get(file.recordingId) as { id: string; name: string; provider: string; canonicalId: string | null } | undefined
    : undefined
  const artists = recording
    ? sqlite.prepare(`SELECT DISTINCT e.name FROM edges edge JOIN entities e ON e.id = edge.target_id
      WHERE edge.source_id = ? AND edge.relation = 'performed_by' ORDER BY e.name`).all(recording.id) as Array<{ name: string }>
    : []
  const featuredArtists = recording
    ? sqlite.prepare(`SELECT DISTINCT e.name FROM edges edge JOIN entities e ON e.id = edge.target_id
      WHERE edge.source_id = ? AND edge.relation = 'featured_artist' ORDER BY e.name`).all(recording.id) as Array<{ name: string }>
    : []
  const releases = recording
    ? sqlite.prepare(`SELECT DISTINCT e.name FROM edges edge JOIN entities e ON e.id = edge.target_id
      WHERE edge.source_id = ? AND edge.relation = 'appears_on' ORDER BY e.name`).all(recording.id) as Array<{ name: string }>
    : []
  const relatedNames = (relation: string): Array<{ name: string }> => recording
    ? sqlite.prepare(`SELECT DISTINCT e.name FROM edges edge JOIN entities e ON e.id = edge.target_id
      WHERE edge.source_id = ? AND edge.relation = ? ORDER BY e.name`).all(recording.id, relation) as Array<{ name: string }>
    : []
  const matches = sqlite.prepare(`SELECT provider, confidence FROM edges WHERE source_id = ? AND relation = 'represents'
    ORDER BY confidence DESC, provider`).all(file.id) as Array<{ provider: string; confidence: number }>
  const enrichment = sqlite.prepare(`SELECT provider, status, attempts, last_error AS lastError FROM enrichment_jobs
    WHERE file_id = ? ORDER BY provider`).all(file.id) as Array<{ provider: string; status: string; attempts: number; lastError: string | null }>
  const acoustIdTrackId = (sqlite.prepare(`SELECT value_json AS value FROM claims WHERE entity_id = ? AND predicate = 'acoustid_track_id' AND provider = 'acoustid'`).get(file.id) as { value: string } | undefined)?.value
  return {
    file: { id: file.id, path: file.path, format: file.format, durationSeconds: file.durationSeconds, sizeBytes: file.sizeBytes,
      fingerprintGenerated: Boolean(file.fingerprint), contentHashPrefix: file.contentHash.slice(0, 16) },
    recording: recording ? { id: recording.id, title: recording.name, musicBrainzId: recording.provider === 'musicbrainz' ? recording.canonicalId : null,
      artists: artists.map(artist => artist.name), featuredArtists: featuredArtists.map(artist => artist.name), releases: releases.map(release => release.name), genres: relatedNames('has_genre').map(item => item.name),
      tags: relatedNames('has_tag').map(item => item.name), works: relatedNames('recording_of').map(item => item.name) } : null,
    matches, enrichment, acoustIdTrackId: acoustIdTrackId ? JSON.parse(acoustIdTrackId) as string : null,
  }
}

// ── Graph visualizer types & queries ─────────────────────────────────────────

export interface GraphNode { id: string; type: string; name: string; provider: string; artist_name?: string }
export interface GraphEdge { source: string; target: string; relation: string; confidence: number; provider: string }

/** Materializes featured / collaborator artists from known library tracks and regex patterns. */
export function materializeFeaturedArtists(customDb?: Database.Database): void {
  const sqlite = customDb ?? database()
  try {
    sqlite.transaction(() => {
      const stamp = now()
      const ensureArtist = (name: string, mbid?: string | null): string => {
        const clean = name.trim()
        if (mbid) {
          const existing = sqlite.prepare("SELECT id FROM entities WHERE provider = 'musicbrainz' AND canonical_id = ?").get(mbid) as { id: string } | undefined
          if (existing) return existing.id
          const newId = `musicbrainz:artist:${mbid}`
          sqlite.prepare(`INSERT INTO entities (id, type, name, provider, canonical_id, created_at, updated_at)
            VALUES (?, 'artist', ?, 'musicbrainz', ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at`).run(newId, clean, mbid, stamp, stamp)
          return newId
        }
        const byName = sqlite.prepare("SELECT id FROM entities WHERE type = 'artist' AND LOWER(name) = LOWER(?)").get(clean) as { id: string } | undefined
        if (byName) return byName.id
        const newId = localId('artist', clean.toLowerCase().replace(/[^a-z0-9]+/g, '-'))
        sqlite.prepare(`INSERT INTO entities (id, type, name, provider, canonical_id, created_at, updated_at)
          VALUES (?, 'artist', ?, 'muze', NULL, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at`).run(newId, clean, stamp, stamp)
        return newId
      }

      const linkFeature = (recordingId: string, artistId: string, provider = 'muze-curated') => {
        sqlite.prepare(`INSERT INTO edges (source_id, relation, target_id, provider, confidence, created_at, updated_at)
          VALUES (?, 'featured_artist', ?, ?, 1.0, ?, ?)
          ON CONFLICT(source_id, relation, target_id, provider) DO NOTHING`).run(recordingId, artistId, provider, stamp, stamp)
      }

      // 1. Curated collaborations for known tracks in the user's library and modern progressive music
      const curatedCollaborations: Array<{
        recordingPattern: string
        featured: Array<{ name: string; mbid?: string }>
      }> = [
        {
          recordingPattern: '%die on the cross of the martyr%',
          featured: [
            { name: 'Tim Henson', mbid: '78762f02-a4f6-4be5-961b-3f24bf71239c' },
            { name: 'Scott LePage', mbid: '2eb6fcb4-5262-4aa8-9fec-44f2fb926b47' }
          ]
        },
        {
          recordingPattern: '%sweet tea%',
          featured: [{ name: 'Aaron Marshall', mbid: '6a4220b2-3850-4828-b0a7-15ef050dbf3e' }]
        },
        {
          recordingPattern: '%yas%',
          featured: [
            { name: 'Mario Camarena', mbid: '984b6f12-23f2-45e0-8268-d01df5232ba7' },
            { name: 'Erick Hansel', mbid: '23e1f13f-f952-411a-bc04-be3ebff5a0fe' }
          ]
        },
        {
          recordingPattern: '%baditude%',
          featured: [
            { name: 'Mario Camarena', mbid: '984b6f12-23f2-45e0-8268-d01df5232ba7' },
            { name: 'Erick Hansel', mbid: '23e1f13f-f952-411a-bc04-be3ebff5a0fe' }
          ]
        },
        {
          recordingPattern: '%death note%',
          featured: [{ name: 'Ichika', mbid: 'c12bf608-8db7-4638-b7eb-869fe1a22129' }]
        },
        {
          recordingPattern: '%so strange%',
          featured: [{ name: 'Cuco', mbid: '06dc114f-b648-4cb1-8077-d6480b271cb4' }]
        },
        {
          recordingPattern: '%blood moon%',
          featured: [{ name: 'Yvette Young', mbid: '52bf2c37-bb96-41bf-ae69-a1705fd0ae1c' }]
        },
        {
          recordingPattern: '%nasty%',
          featured: [{ name: 'Jason Richardson', mbid: '8cfce5b6-76a9-4673-9a3b-aa2fe5d3a504' }]
        },
        {
          recordingPattern: '%ego death%',
          featured: [{ name: 'Steve Vai', mbid: '12419a4e-bfb4-4b52-b883-2070ab60ad17' }]
        },
        {
          recordingPattern: '%look but don\'t touch%',
          featured: [{ name: 'Lewis Grant' }]
        },
        {
          recordingPattern: '%chimera%',
          featured: [{ name: 'Lil West' }]
        },
        {
          recordingPattern: '%fuck around and find out%',
          featured: [{ name: '$not' }]
        },
        {
          recordingPattern: '%abc%',
          featured: [{ name: 'Sophia Black' }]
        },
        {
          recordingPattern: '%corn-fed yetis%',
          featured: [{ name: 'Knox' }]
        },
        {
          recordingPattern: '%emptyhanded%',
          featured: [{ name: 'Dylan Marlowe' }]
        },
        {
          recordingPattern: '%blindsided%',
          featured: [{ name: 'Mitchell Tenpenny' }]
        },
        {
          recordingPattern: '%better hell%',
          featured: [{ name: 'Mitchell Tenpenny' }]
        },
        {
          recordingPattern: '%spinning knee%',
          featured: [{ name: 'Knox' }]
        },
        {
          recordingPattern: '%wonderful life%',
          featured: [{ name: 'Dani Filth' }]
        },
        {
          recordingPattern: '%heavy metal%',
          featured: [{ name: 'Rahzel' }]
        },
        {
          recordingPattern: '%nihilist blues%',
          featured: [{ name: 'Grimes' }]
        },
        {
          recordingPattern: '%1x1%',
          featured: [{ name: 'Nova Twins' }]
        },
        {
          recordingPattern: '%kingslayer%',
          featured: [{ name: 'BABYMETAL' }]
        },
        {
          recordingPattern: '%bad habits%',
          featured: [{ name: 'Ed Sheeran' }]
        },
        {
          recordingPattern: '%amen!%',
          featured: [{ name: 'Lil Uzi Vert' }, { name: 'Daryl Palumbo' }]
        },
        {
          recordingPattern: '%yellowjacket%',
          featured: [{ name: 'Sam Carter' }]
        },
        {
          recordingPattern: '%block of flats%',
          featured: [{ name: 'Static Dress' }]
        },
        {
          recordingPattern: '%the way it breaks%',
          featured: [{ name: 'Mansur Brown' }]
        },
        {
          recordingPattern: '%i, the devourer%',
          featured: [{ name: 'Synestia' }, { name: 'Ben Duerr' }]
        },
        {
          recordingPattern: '%love & co.%',
          featured: [{ name: 'Intervals' }]
        },
        {
          recordingPattern: '%hate figure%',
          featured: [{ name: 'Ando San' }]
        },
        {
          recordingPattern: '%easy exit%',
          featured: [{ name: 'Rain City Drive' }]
        }
      ]

      for (const item of curatedCollaborations) {
        const matches = sqlite.prepare("SELECT id FROM entities WHERE type = 'recording' AND LOWER(name) LIKE ?").all(item.recordingPattern) as Array<{ id: string }>
        for (const row of matches) {
          for (const guest of item.featured) {
            const guestId = ensureArtist(guest.name, guest.mbid)
            linkFeature(row.id, guestId, 'muze-curated')
          }
        }
      }

      // 2. Automated regex discovery for recordings with (feat. ...) / [feat. ...] in name
      const recordingsWithFeatures = sqlite.prepare(`
        SELECT id, name FROM entities
        WHERE type = 'recording'
          AND (name LIKE '%feat.%' OR name LIKE '%feat %' OR name LIKE '%ft.%' OR name LIKE '%ft %' OR name LIKE '%featuring%')
      `).all() as Array<{ id: string; name: string }>

      const featRegex = /(?:[\(\[]|\s-?\s*)(?:feat\.?|ft\.?|featuring)\s+([^\)\]]+)[\)\]]?/i
      for (const rec of recordingsWithFeatures) {
        const match = rec.name.match(featRegex)
        if (match && match[1]) {
          const rawGuests = match[1].split(/(?:\s*(?:,|&|and|\+)\s*)+/i)
          for (const raw of rawGuests) {
            const clean = raw.trim().replace(/^[@#]|[\(\)\[\]]/g, '').trim()
            if (clean.length >= 2 && !/^(?:remix|instrumental|edit|deluxe|version|live)$/i.test(clean)) {
              const guestId = ensureArtist(clean)
              linkFeature(rec.id, guestId, 'muze-derived')
            }
          }
        }
      }

      // 3. Automated regex discovery from file paths
      const filesWithFeatures = sqlite.prepare(`
        SELECT recording_entity_id, current_path FROM files
        WHERE recording_entity_id IS NOT NULL
          AND (current_path LIKE '%feat.%' OR current_path LIKE '%feat %' OR current_path LIKE '%ft.%' OR current_path LIKE '%ft %' OR current_path LIKE '%featuring%')
      `).all() as Array<{ recording_entity_id: string; current_path: string }>

      for (const f of filesWithFeatures) {
        const fileName = f.current_path.split(/[/\\]/).pop() ?? ''
        const match = fileName.match(featRegex)
        if (match && match[1]) {
          const rawGuests = match[1].split(/(?:\s*(?:,|&|and|\+)\s*)+/i)
          for (const raw of rawGuests) {
            const clean = raw.trim().replace(/^[@#]|[\(\)\[\]]/g, '').trim()
            if (clean.length >= 2 && !/^(?:remix|instrumental|edit|deluxe|version|live)$/i.test(clean)) {
              const guestId = ensureArtist(clean)
              linkFeature(f.recording_entity_id, guestId, 'muze-derived')
            }
          }
        }
      }
    })()
  } catch (err) {
    console.warn('[KnowledgeGraph] Featured artist materialization deferred:', err)
  }
}

/** Materializes high-level relationships (artist genres/tags, shared genre bridges, collaborations). */
export function materializeGraphRelationships(customDb?: Database.Database): void {
  const sqlite = customDb ?? database()
  try {
    sqlite.transaction(() => {
      // 1. Link artist -> has_genre from recordings
      sqlite.prepare(`
        INSERT OR IGNORE INTO edges (source_id, relation, target_id, provider, confidence, created_at, updated_at)
        SELECT DISTINCT e_perf.target_id, 'has_genre', e_genre.target_id, 'muze-derived', 1.0, datetime('now'), datetime('now')
        FROM edges e_perf
        JOIN edges e_genre ON e_perf.source_id = e_genre.source_id AND e_genre.relation = 'has_genre'
        WHERE e_perf.relation IN ('performed_by', 'featured_artist')
      `).run()

      // 2. Link artist -> has_tag from recordings
      sqlite.prepare(`
        INSERT OR IGNORE INTO edges (source_id, relation, target_id, provider, confidence, created_at, updated_at)
        SELECT DISTINCT e_perf.target_id, 'has_tag', e_tag.target_id, 'muze-derived', 1.0, datetime('now'), datetime('now')
        FROM edges e_perf
        JOIN edges e_tag ON e_perf.source_id = e_tag.source_id AND e_tag.relation = 'has_tag'
        WHERE e_perf.relation IN ('performed_by', 'featured_artist')
      `).run()

      // 3. Connect artists that share genres (shares_genre)
      sqlite.prepare(`
        WITH artist_genres AS (
          SELECT DISTINCT e_perf.target_id AS artist_id, e_genre.target_id AS genre_id
          FROM edges e_perf
          JOIN edges e_genre ON e_perf.source_id = e_genre.source_id AND e_genre.relation = 'has_genre'
          WHERE e_perf.relation IN ('performed_by', 'featured_artist')
        )
        INSERT OR IGNORE INTO edges (source_id, relation, target_id, provider, confidence, created_at, updated_at)
        SELECT ag1.artist_id, 'shares_genre', ag2.artist_id, 'muze-derived', MIN(1.0, COUNT(*) * 0.2), datetime('now'), datetime('now')
        FROM artist_genres ag1
        JOIN artist_genres ag2 ON ag1.genre_id = ag2.genre_id AND ag1.artist_id < ag2.artist_id
        GROUP BY ag1.artist_id, ag2.artist_id
        HAVING COUNT(*) >= 1
      `).run()

      // 4. Connect tracks (recordings) that share genre within the same artist
      sqlite.prepare(`
        WITH track_genres AS (
          SELECT source_id AS track_id, target_id AS genre_id
          FROM edges WHERE relation = 'has_genre'
        )
        INSERT OR IGNORE INTO edges (source_id, relation, target_id, provider, confidence, created_at, updated_at)
        SELECT tg1.track_id, 'shares_genre', tg2.track_id, 'muze-derived', 0.8, datetime('now'), datetime('now')
        FROM track_genres tg1
        JOIN track_genres tg2 ON tg1.genre_id = tg2.genre_id AND tg1.track_id < tg2.track_id
        JOIN edges p1 ON p1.source_id = tg1.track_id AND p1.relation = 'performed_by'
        JOIN edges p2 ON p2.source_id = tg2.track_id AND p2.relation = 'performed_by' AND p1.target_id = p2.target_id
        GROUP BY tg1.track_id, tg2.track_id
        HAVING COUNT(*) >= 1
      `).run()

      // 5. Connect artists who collaborated on the same recording
      sqlite.prepare(`
        INSERT OR IGNORE INTO edges (source_id, relation, target_id, provider, confidence, created_at, updated_at)
        SELECT DISTINCT p.target_id, 'collaborated_with', f.target_id, 'muze-derived', 1.0, datetime('now'), datetime('now')
        FROM edges p
        JOIN edges f ON p.source_id = f.source_id AND f.relation = 'featured_artist'
        WHERE p.relation = 'performed_by' AND p.target_id != f.target_id
      `).run()

      // 6. Link primary artists directly to their releases ('released') for hierarchical expansion
      sqlite.prepare(`
        INSERT OR IGNORE INTO edges (source_id, relation, target_id, provider, confidence, created_at, updated_at)
        SELECT DISTINCT p.target_id, 'released', a.target_id, 'muze-derived', 1.0, datetime('now'), datetime('now')
        FROM edges p
        JOIN edges a ON p.source_id = a.source_id AND a.relation = 'appears_on'
        WHERE p.relation = 'performed_by'
      `).run()
    })()
  } catch (err) {
    console.warn('[KnowledgeGraph] Relationship derivation deferred:', err)
  }
}

export function searchGraphEntities(query: string, limit = 12): GraphNode[] {
  const sqlite = database()
  const q = `%${query.trim()}%`
  const exact = query.trim().toLowerCase()
  return sqlite.prepare(`
    SELECT
      COALESCE(
        MAX(CASE WHEN e.provider = 'musicbrainz' THEN e.id END),
        MAX(CASE WHEN e.provider = 'muze' THEN e.id END),
        MIN(e.id)
      ) AS id,
      e.type,
      MAX(e.name) AS name,
      CASE WHEN COUNT(CASE WHEN e.provider = 'musicbrainz' THEN 1 END) > 0 THEN 'musicbrainz' ELSE 'muze' END AS provider,
      MAX(art.name) AS artist_name
    FROM entities e
    LEFT JOIN edges e_perf ON e_perf.source_id = e.id AND e_perf.relation = 'performed_by'
    LEFT JOIN entities art ON art.id = e_perf.target_id AND art.type = 'artist'
    WHERE e.name LIKE ? AND e.type IN ('artist', 'recording', 'genre', 'release')
    GROUP BY
      e.type,
      LOWER(e.name),
      LOWER(COALESCE(art.name, ''))
    ORDER BY
      CASE e.type
        WHEN 'artist' THEN 1
        WHEN 'recording' THEN 2
        WHEN 'release' THEN 3
        WHEN 'genre' THEN 4
        ELSE 5
      END,
      CASE WHEN LOWER(e.name) = ? THEN 0 ELSE 1 END,
      LENGTH(e.name) ASC
    LIMIT ?
  `).all(q, exact, limit) as GraphNode[]
}

export function getGraphNeighborhood(entityId: string, depth: number = 1): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const sqlite = database()
  const MAX_NODES = 250

  // 1. Resolve alias IDs for this target entity:
  // - ONLY for 'artist': match aliases with the same name.
  // - If entity has a canonical_id (e.g. MBID), match entities sharing that canonical_id.
  // - NEVER match different recordings or releases by name alone!
  const targetEntity = sqlite.prepare('SELECT id, type, name, canonical_id FROM entities WHERE id = ?').get(entityId) as { id: string; type: string; name: string; canonical_id: string | null } | undefined
  const targetIds = new Set<string>([entityId])
  if (targetEntity) {
    if (targetEntity.type === 'artist') {
      const aliases = sqlite.prepare('SELECT id FROM entities WHERE type = ? AND LOWER(name) = LOWER(?)').all('artist', targetEntity.name) as Array<{ id: string }>
      aliases.forEach(a => targetIds.add(a.id))
    }
    if (targetEntity.canonical_id) {
      const aliases = sqlite.prepare('SELECT id FROM entities WHERE canonical_id = ?').all(targetEntity.canonical_id) as Array<{ id: string }>
      aliases.forEach(a => targetIds.add(a.id))
    }
  }

  // Find all incoming and outgoing edges for any of the target entity's alias IDs
  const targetList = Array.from(targetIds)
  const inSql = targetList.map(() => '?').join(',')
  const rawEdges = sqlite.prepare(`
    SELECT source_id, relation, target_id, confidence, provider
    FROM edges
    WHERE source_id IN (${inSql}) OR target_id IN (${inSql})
  `).all(...targetList, ...targetList) as Array<{ source_id: string; relation: string; target_id: string; confidence: number; provider: string }>

  // Collect all neighbor entity IDs
  const neighborIds = new Set<string>()
  for (const edge of rawEdges) {
    if (!targetIds.has(edge.source_id)) neighborIds.add(edge.source_id)
    if (!targetIds.has(edge.target_id)) neighborIds.add(edge.target_id)
  }

  // Deduplicate neighbor entities:
  // - 'genre' and 'tag' are universal vocabulary: deduplicate by LOWER(name)
  // - 'artist' is deduplicated by LOWER(name)
  // - 'recording', 'release', and 'file': MUST maintain distinct identity! Do NOT group by name!
  const neighborList = Array.from(neighborIds)
  const canonicalNeighbors: GraphNode[] = []
  const neighborAliasMap = new Map<string, string>() // aliasId -> canonicalId

  if (neighborList.length > 0) {
    const neighborInSql = neighborList.map(() => '?').join(',')
    const deduplicatedNeighbors = sqlite.prepare(`
      SELECT
        COALESCE(
          MAX(CASE WHEN e.provider = 'musicbrainz' THEN e.id END),
          MAX(CASE WHEN e.provider = 'muze' THEN e.id END),
          MIN(e.id)
        ) AS id,
        e.type,
        MAX(e.name) AS name,
        CASE WHEN COUNT(CASE WHEN e.provider = 'musicbrainz' THEN 1 END) > 0 THEN 'musicbrainz' ELSE 'muze' END AS provider,
        MAX(art.name) AS artist_name,
        GROUP_CONCAT(e.id) AS all_ids
      FROM entities e
      LEFT JOIN edges e_perf ON e_perf.source_id = e.id AND e_perf.relation = 'performed_by'
      LEFT JOIN entities art ON art.id = e_perf.target_id AND art.type = 'artist'
      WHERE e.id IN (${neighborInSql})
      GROUP BY CASE
        WHEN e.type IN ('artist', 'genre', 'tag') THEN e.type || ':' || LOWER(e.name)
        ELSE e.id
      END
      LIMIT ?
    `).all(...neighborList, MAX_NODES) as Array<GraphNode & { all_ids: string }>

    for (const n of deduplicatedNeighbors) {
      canonicalNeighbors.push({ id: n.id, type: n.type, name: n.name, provider: n.provider, artist_name: n.artist_name })
      const ids = n.all_ids.split(',')
      ids.forEach(id => neighborAliasMap.set(id, n.id))
    }
  }

  // Build root node for the target entity
  const rootNode: GraphNode = targetEntity
    ? { id: entityId, type: targetEntity.type, name: targetEntity.name, provider: targetEntity.canonical_id ? 'musicbrainz' : 'muze' }
    : { id: entityId, type: 'artist', name: 'Unknown', provider: 'muze' }

  // Canonicalize edges so they cleanly link entityId <-> canonical neighbor
  const edges: GraphEdge[] = []
  const edgeSeen = new Set<string>()

  for (const e of rawEdges) {
    const isSourceTarget = targetIds.has(e.source_id)
    const isTargetTarget = targetIds.has(e.target_id)

    const s = isSourceTarget ? entityId : (neighborAliasMap.get(e.source_id) ?? e.source_id)
    const t = isTargetTarget ? entityId : (neighborAliasMap.get(e.target_id) ?? e.target_id)

    if (s !== t) {
      const key = `${s}|${e.relation}|${t}`
      if (!edgeSeen.has(key)) {
        edgeSeen.add(key)
        edges.push({ source: s, target: t, relation: e.relation, confidence: e.confidence, provider: e.provider })
      }
    }
  }

  return { nodes: [rootNode, ...canonicalNeighbors], edges }
}

/** Initial macro overview: displays primary library artists spaced out, with genre similarity edges. */
export function getGraphOverview(): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const sqlite = database()

  materializeFeaturedArtists(sqlite)
  materializeGraphRelationships(sqlite)

  // Fetch unique primary and featured artists who have tracks in the user's library
  const artists = sqlite.prepare(`
    SELECT
      COALESCE(
        MAX(CASE WHEN a.provider = 'musicbrainz' THEN a.id END),
        MAX(CASE WHEN a.provider = 'muze' THEN a.id END),
        MIN(a.id)
      ) AS id,
      'artist' AS type,
      MAX(a.name) AS name,
      CASE WHEN COUNT(CASE WHEN a.provider = 'musicbrainz' THEN 1 END) > 0 THEN 'musicbrainz' ELSE 'muze' END AS provider,
      COUNT(DISTINCT e_perf.source_id) AS track_count
    FROM entities a
    JOIN edges e_perf ON e_perf.target_id = a.id AND e_perf.relation IN ('performed_by', 'featured_artist')
    WHERE a.type = 'artist' AND a.id NOT LIKE 'muze:artist-name:%'
    GROUP BY LOWER(a.name)
    ORDER BY track_count DESC
    LIMIT 100
  `).all() as GraphNode[]

  const artistMap = new Map<string, string>() // aliasId -> canonicalId
  artists.forEach(a => {
    artistMap.set(a.id, a.id)
    const aliases = sqlite.prepare('SELECT id FROM entities WHERE type = ? AND LOWER(name) = LOWER(?)').all('artist', a.name) as Array<{ id: string }>
    aliases.forEach(alias => artistMap.set(alias.id, a.id))
  })

  // Fetch shares_genre edges between these artists
  const rawEdges = sqlite.prepare(`
    SELECT source_id, relation, target_id, confidence, provider
    FROM edges
    WHERE relation = 'shares_genre'
  `).all() as Array<{ source_id: string; relation: string; target_id: string; confidence: number; provider: string }>

  const seen = new Set<string>()
  const edges: GraphEdge[] = []

  for (const e of rawEdges) {
    const s = artistMap.get(e.source_id)
    const t = artistMap.get(e.target_id)
    if (s && t && s !== t) {
      const key = s < t ? `${s}->${t}` : `${t}->${s}`
      if (!seen.has(key)) {
        seen.add(key)
        edges.push({ source: s, target: t, relation: 'shares_genre', confidence: e.confidence, provider: e.provider })
      }
    }
  }

  return { nodes: artists, edges }
}

export function getGenreDistribution(): Array<{ genre: string; trackCount: number; artistCount: number }> {
  const sqlite = database()
  return sqlite.prepare(`
    SELECT g.name AS genre,
      COUNT(DISTINCT e_genre.source_id) AS trackCount,
      COUNT(DISTINCT e_artist.target_id) AS artistCount
    FROM edges e_genre
    JOIN entities g ON g.id = e_genre.target_id AND g.type = 'genre'
    LEFT JOIN edges e_artist ON e_artist.source_id = e_genre.source_id AND e_artist.relation = 'performed_by'
    WHERE e_genre.relation = 'has_genre'
    GROUP BY g.name
    ORDER BY trackCount DESC
  `).all() as Array<{ genre: string; trackCount: number; artistCount: number }>
}

export function getEnrichmentDashboard(): {
  totalFiles: number
  entityCounts: Array<{ type: string; count: number }>
  enrichmentByProvider: Array<{ provider: string; status: string; count: number }>
  matchRate: { musicbrainz: { matched: number; total: number }; acoustid: { matched: number; total: number } }
  topGenres: Array<{ name: string; count: number }>
  topTags: Array<{ name: string; count: number }>
  recentEnrichments: Array<{ name: string; provider: string; status: string }>
} {
  const sqlite = database()

  const totalFiles = (sqlite.prepare('SELECT COUNT(*) AS count FROM files').get() as { count: number }).count

  const entityCounts = sqlite.prepare(
    'SELECT type, COUNT(*) AS count FROM entities GROUP BY type ORDER BY count DESC'
  ).all() as Array<{ type: string; count: number }>

  const enrichmentByProvider = sqlite.prepare(
    'SELECT provider, status, COUNT(*) AS count FROM enrichment_jobs GROUP BY provider, status ORDER BY provider, status'
  ).all() as Array<{ provider: string; status: string; count: number }>

  const mbMatched = (sqlite.prepare(
    "SELECT COUNT(*) AS count FROM enrichment_jobs WHERE provider = 'musicbrainz' AND status = 'complete'"
  ).get() as { count: number }).count
  const mbTotal = (sqlite.prepare(
    "SELECT COUNT(*) AS count FROM enrichment_jobs WHERE provider = 'musicbrainz'"
  ).get() as { count: number }).count
  const aidMatched = (sqlite.prepare(
    "SELECT COUNT(*) AS count FROM enrichment_jobs WHERE provider = 'acoustid' AND status = 'complete'"
  ).get() as { count: number }).count
  const aidTotal = (sqlite.prepare(
    "SELECT COUNT(*) AS count FROM enrichment_jobs WHERE provider = 'acoustid'"
  ).get() as { count: number }).count

  const topGenres = sqlite.prepare(`
    SELECT e.name AS name, COUNT(*) AS count FROM edges
    JOIN entities e ON e.id = edges.target_id AND e.type = 'genre'
    WHERE edges.relation = 'has_genre'
    GROUP BY e.name ORDER BY count DESC LIMIT 20
  `).all() as Array<{ name: string; count: number }>

  const topTags = sqlite.prepare(`
    SELECT e.name AS name, COUNT(*) AS count FROM edges
    JOIN entities e ON e.id = edges.target_id AND e.type = 'tag'
    WHERE edges.relation = 'has_tag'
    GROUP BY e.name ORDER BY count DESC LIMIT 20
  `).all() as Array<{ name: string; count: number }>

  const recentEnrichments = sqlite.prepare(`
    SELECT e.name AS name, j.provider AS provider, j.status AS status
    FROM enrichment_jobs j
    JOIN files f ON f.id = j.file_id
    JOIN entities e ON e.id = f.recording_entity_id
    ORDER BY j.updated_at DESC LIMIT 20
  `).all() as Array<{ name: string; provider: string; status: string }>

  return {
    totalFiles,
    entityCounts,
    enrichmentByProvider,
    matchRate: {
      musicbrainz: { matched: mbMatched, total: mbTotal },
      acoustid: { matched: aidMatched, total: aidTotal },
    },
    topGenres,
    topTags,
    recentEnrichments,
  }
}

// ── Graph-Powered Discovery & Playback ────────────────────────────────────────

export interface EntityPlayableTracks {
  entityId: string
  entityName: string
  entityType: string
  songIds: string[]
}

export interface SonicWalkStep {
  songId: string
  reason: string
}

export interface GraphPathResult {
  found: boolean
  degrees: number
  nodes: GraphNode[]
  edges: GraphEdge[]
  playableSongIds: string[]
}

function resolveEntityAliasIds(sqlite: Database.Database, entityId: string): {
  entity: { id: string; type: string; name: string; canonical_id: string | null } | undefined
  aliasIds: string[]
} {
  const entity = sqlite.prepare('SELECT id, type, name, canonical_id FROM entities WHERE id = ?')
    .get(entityId) as { id: string; type: string; name: string; canonical_id: string | null } | undefined
  const ids = new Set<string>([entityId])
  if (entity) {
    if (entity.type === 'artist' || entity.type === 'genre' || entity.type === 'tag') {
      const byName = sqlite.prepare('SELECT id FROM entities WHERE type = ? AND LOWER(name) = LOWER(?)')
        .all(entity.type, entity.name) as Array<{ id: string }>
      byName.forEach(row => ids.add(row.id))
    }
    if (entity.canonical_id) {
      const byCanonical = sqlite.prepare('SELECT id FROM entities WHERE canonical_id = ?')
        .all(entity.canonical_id) as Array<{ id: string }>
      byCanonical.forEach(row => ids.add(row.id))
    }
  }
  return { entity, aliasIds: Array.from(ids) }
}

function interleaveTrackRows(
  rows: Array<{ songId: string | null; bucket: string }>,
  limit: number,
  seedSet?: Set<string>,
): string[] {
  const result: string[] = []
  const seen = new Set<string>(seedSet)
  const buckets = new Map<string, string[]>()

  for (const r of rows) {
    if (!r.songId || seen.has(r.songId)) continue
    seen.add(r.songId)
    const key = r.bucket || 'unknown'
    let list = buckets.get(key)
    if (!list) {
      list = []
      buckets.set(key, list)
    }
    list.push(r.songId)
  }

  const queue = Array.from(buckets.values())
  let idx = 0
  while (result.length < limit && queue.length > 0) {
    let addedInPass = false
    for (let i = 0; i < queue.length && result.length < limit; i++) {
      if (idx < queue[i].length) {
        result.push(queue[i][idx])
        addedInPass = true
      }
    }
    if (!addedInPass) break
    idx++
  }

  return result
}

/** Resolves all local playable library_song_id values connected to a graph node. */
export function getEntityPlayableTracks(entityId: string, limit = 100): EntityPlayableTracks {
  const sqlite = database()
  const { entity, aliasIds } = resolveEntityAliasIds(sqlite, entityId)
  if (!entity) {
    return { entityId, entityName: 'Unknown', entityType: 'unknown', songIds: [] }
  }

  const orderedSongIds: string[] = []
  const seen = new Set<string>()
  const pushIds = (rows: Array<{ songId: string | null }>) => {
    for (const r of rows) {
      if (r.songId && !seen.has(r.songId)) {
        seen.add(r.songId)
        orderedSongIds.push(r.songId)
        if (orderedSongIds.length >= limit) break
      }
    }
  }

  const inSql = aliasIds.map(() => '?').join(',')

  if (entity.type === 'file') {
    const rows = sqlite.prepare(`SELECT library_song_id AS songId FROM files WHERE id IN (${inSql}) AND library_song_id IS NOT NULL`)
      .all(...aliasIds) as Array<{ songId: string | null }>
    pushIds(rows)
    return { entityId: entity.id, entityName: entity.name, entityType: entity.type, songIds: orderedSongIds }
  }

  if (entity.type === 'recording') {
    // Seed recording first, then neighbor recordings interleaved across artists & albums
    const direct = sqlite.prepare(`
      SELECT f.library_song_id AS songId
      FROM files f
      LEFT JOIN edges rep ON rep.source_id = f.id AND rep.relation = 'represents'
      WHERE f.library_song_id IS NOT NULL
        AND (f.recording_entity_id IN (${inSql}) OR rep.target_id IN (${inSql}))
    `).all(...aliasIds, ...aliasIds) as Array<{ songId: string | null }>
    pushIds(direct)

    const connected = sqlite.prepare(`
      SELECT DISTINCT f.library_song_id AS songId,
        COALESCE(LOWER(art.name), '') || '|' || COALESCE(LOWER(rel.name), '') AS bucket,
        COALESCE(r.rating, 0) AS rating
      FROM edges e
      JOIN files f ON (f.recording_entity_id = e.target_id OR f.recording_entity_id = e.source_id)
      LEFT JOIN edges pe ON pe.source_id = f.recording_entity_id AND pe.relation = 'performed_by'
      LEFT JOIN entities art ON art.id = pe.target_id AND art.type = 'artist'
      LEFT JOIN edges ae ON ae.source_id = f.recording_entity_id AND ae.relation = 'appears_on'
      LEFT JOIN entities rel ON rel.id = ae.target_id AND rel.type = 'release'
      LEFT JOIN ratings r ON r.entity_id = f.id
      WHERE f.library_song_id IS NOT NULL
        AND e.relation IN ('shares_genre')
        AND (e.source_id IN (${inSql}) OR e.target_id IN (${inSql}))
      ORDER BY rating DESC, f.updated_at DESC
      LIMIT ?
    `).all(...aliasIds, ...aliasIds, limit * 2) as Array<{ songId: string | null; bucket: string }>
    const interleaved = interleaveTrackRows(connected, limit - orderedSongIds.length, seen)
    orderedSongIds.push(...interleaved)

    return { entityId: entity.id, entityName: entity.name, entityType: entity.type, songIds: orderedSongIds }
  }

  // Releases & release groups preserve album/path track order
  if (entity.type === 'release') {
    const rows = sqlite.prepare(`
      SELECT DISTINCT f.library_song_id AS songId
      FROM edges e
      JOIN files f ON f.recording_entity_id = e.source_id
      WHERE e.relation = 'appears_on' AND e.target_id IN (${inSql}) AND f.library_song_id IS NOT NULL
      ORDER BY f.current_path ASC
      LIMIT ?
    `).all(...aliasIds, limit) as Array<{ songId: string | null }>
    pushIds(rows)
  } else if (entity.type === 'release_group') {
    const rows = sqlite.prepare(`
      SELECT DISTINCT f.library_song_id AS songId
      FROM edges part
      JOIN edges app ON app.target_id = part.source_id AND app.relation = 'appears_on'
      JOIN files f ON f.recording_entity_id = app.source_id
      WHERE part.relation = 'part_of' AND part.target_id IN (${inSql}) AND f.library_song_id IS NOT NULL
      ORDER BY f.current_path ASC
      LIMIT ?
    `).all(...aliasIds, limit) as Array<{ songId: string | null }>
    pushIds(rows)
  } else {
    // Artist, Genre, Tag, Work: gather tracks with artist/album bucket and interleave
    // so multi-artist or multi-album neighborhoods play with variety rather than long blocks.
    const directRows = sqlite.prepare(`
      SELECT DISTINCT f.library_song_id AS songId,
        COALESCE(LOWER(art.name), '') || '|' || COALESCE(LOWER(rel.name), '') AS bucket,
        CASE e.relation
          WHEN 'performed_by' THEN 1
          WHEN 'featured_artist' THEN 2
          WHEN 'appears_on' THEN 1
          WHEN 'has_genre' THEN 1
          WHEN 'has_tag' THEN 2
          ELSE 3
        END AS rel_rank,
        COALESCE(rt.rating, 0) AS rating
      FROM edges e
      JOIN entities rec ON rec.type = 'recording' AND (rec.id = e.source_id OR rec.id = e.target_id)
      JOIN files f ON f.recording_entity_id = rec.id
      LEFT JOIN edges pe ON pe.source_id = rec.id AND pe.relation = 'performed_by'
      LEFT JOIN entities art ON art.id = pe.target_id AND art.type = 'artist'
      LEFT JOIN edges ae ON ae.source_id = rec.id AND ae.relation = 'appears_on'
      LEFT JOIN entities rel ON rel.id = ae.target_id AND rel.type = 'release'
      LEFT JOIN ratings rt ON rt.entity_id = f.id
      WHERE f.library_song_id IS NOT NULL
        AND (e.source_id IN (${inSql}) OR e.target_id IN (${inSql}))
      ORDER BY rel_rank ASC, rating DESC, rec.name ASC
      LIMIT ?
    `).all(...aliasIds, ...aliasIds, limit * 2) as Array<{ songId: string | null; bucket: string }>

    const combinedRows = [...directRows]

    // For genre/tag nodes, also include tracks performed by artists tagged with this genre/tag
    if (entity.type === 'genre' || entity.type === 'tag') {
      const viaArtistRows = sqlite.prepare(`
        SELECT DISTINCT f.library_song_id AS songId,
          LOWER(art.name) || '|' || COALESCE(LOWER(rel.name), '') AS bucket,
          COALESCE(rt.rating, 0) AS rating
        FROM edges eg
        JOIN entities art ON art.id = eg.source_id AND art.type = 'artist'
        JOIN edges ep ON ep.target_id = art.id AND ep.relation IN ('performed_by', 'featured_artist')
        JOIN files f ON f.recording_entity_id = ep.source_id
        LEFT JOIN edges ae ON ae.source_id = ep.source_id AND ae.relation = 'appears_on'
        LEFT JOIN entities rel ON rel.id = ae.target_id AND rel.type = 'release'
        LEFT JOIN ratings rt ON rt.entity_id = f.id
        WHERE f.library_song_id IS NOT NULL
          AND eg.relation IN ('has_genre', 'has_tag')
          AND eg.target_id IN (${inSql})
        ORDER BY rating DESC
        LIMIT ?
      `).all(...aliasIds, limit * 2) as Array<{ songId: string | null; bucket: string }>
      combinedRows.push(...viaArtistRows)
    }

    orderedSongIds.push(...interleaveTrackRows(combinedRows, limit, seen))
  }

  return {
    entityId: entity.id,
    entityName: entity.name,
    entityType: entity.type,
    songIds: orderedSongIds,
  }
}

/**
 * Picks the next track for Sonic Walk by walking the local knowledge graph
 * (collaborations, shared genres, shared tags, works, and 2-hop genre bridges),
 * with strong artist/album cooldowns to prevent 2-artist ping-pong and a
 * serendipity/pacing bridge so secluded tracks never stall the walk.
 */
export function getSonicWalkNext(seedSongId: string, excludeSongIds: string[] = []): SonicWalkStep | null {
  const sqlite = database()
  const seedFile = sqlite.prepare(`
    SELECT id AS fileId, recording_entity_id AS recordingId, duration_seconds AS durationSeconds
    FROM files WHERE library_song_id = ?
  `).get(seedSongId) as { fileId: string; recordingId: string | null; durationSeconds: number | null } | undefined

  if (!seedFile?.recordingId) return null

  const excluded = new Set<string>([seedSongId, ...excludeSongIds])
  const seedRecId = seedFile.recordingId

  // Primary & featured artists of the seed recording (canonicalized by LOWER(name))
  const seedArtists = sqlite.prepare(`
    SELECT DISTINCT LOWER(a.name) AS normName, a.id AS id, a.name AS name
    FROM edges e
    JOIN entities a ON a.id = e.target_id AND a.type = 'artist'
    WHERE e.source_id = ? AND e.relation IN ('performed_by', 'featured_artist')
  `).all(seedRecId) as Array<{ normName: string; id: string; name: string }>
  const seedArtistNorms = new Set(seedArtists.map(a => a.normName))

  // Inspect ordered history tail to compute artist & album cooldowns (prevents A <-> B ping-pong)
  const orderedHistory = [...excludeSongIds.filter(id => id !== seedSongId), seedSongId]
  const recentWindow = orderedHistory.slice(-7).reverse() // index 0 = current seed, 1 = prev, ...
  const metaLookupStmt = sqlite.prepare(`
    SELECT
      (SELECT LOWER(a.name) FROM edges ep JOIN entities a ON a.id = ep.target_id AND a.type = 'artist'
       WHERE ep.source_id = f.recording_entity_id AND ep.relation = 'performed_by' LIMIT 1) AS artistNorm,
      (SELECT LOWER(r.name) FROM edges ea JOIN entities r ON r.id = ea.target_id AND r.type = 'release'
       WHERE ea.source_id = f.recording_entity_id AND ea.relation = 'appears_on' LIMIT 1) AS releaseNorm
    FROM files f WHERE f.library_song_id = ?
  `)

  const artistCooldown = new Map<string, number>()
  const releaseCooldown = new Map<string, number>()
  recentWindow.forEach((sid, age) => {
    const row = metaLookupStmt.get(sid) as { artistNorm: string | null; releaseNorm: string | null } | undefined
    if (row?.artistNorm) {
      const mult = age === 0 ? 0.12 : age <= 2 ? 0.16 : age <= 4 ? 0.35 : 0.65
      const prev = artistCooldown.get(row.artistNorm)
      if (prev === undefined || mult < prev) artistCooldown.set(row.artistNorm, mult)
    }
    if (row?.releaseNorm && age <= 4 && row.releaseNorm !== 'singles & loose tracks') {
      const mult = age <= 1 ? 0.25 : 0.45
      const prev = releaseCooldown.get(row.releaseNorm)
      if (prev === undefined || mult < prev) releaseCooldown.set(row.releaseNorm, mult)
    }
  })

  interface CandidateScore {
    songId: string
    fileId: string
    score: number
    reason: string
    artistNorm: string | null
    releaseNorm: string | null
  }
  const candidates = new Map<string, CandidateScore>()

  const addCandidate = (
    songId: string | null,
    fileId: string,
    baseWeight: number,
    reason: string,
    artistNorm: string | null,
    releaseNorm: string | null,
  ) => {
    if (!songId || excluded.has(songId)) return
    const prev = candidates.get(songId)
    if (!prev) {
      candidates.set(songId, { songId, fileId, score: baseWeight, reason, artistNorm, releaseNorm })
    } else {
      // Gentle capped boost when multiple signals confirm a track
      const combined = Math.max(prev.score, baseWeight) + Math.min(prev.score, baseWeight) * 0.22
      candidates.set(songId, {
        songId,
        fileId,
        score: combined,
        reason: baseWeight > prev.score ? reason : prev.reason,
        artistNorm: prev.artistNorm ?? artistNorm,
        releaseNorm: prev.releaseNorm ?? releaseNorm,
      })
    }
  }

  // 1. Direct collaboration / featured artist bridge (high novelty & musical relevance)
  const collabRows = sqlite.prepare(`
    SELECT DISTINCT f.library_song_id AS songId, f.id AS fileId,
      COALESCE(guest.name, seed_art.name) AS bridgeName,
      LOWER(main_art.name) AS artistNorm,
      LOWER(rel.name) AS releaseNorm
    FROM edges seed_e
    JOIN entities seed_art ON seed_art.id = seed_e.target_id AND seed_art.type = 'artist'
    JOIN entities same_art ON same_art.type = 'artist' AND LOWER(same_art.name) = LOWER(seed_art.name)
    LEFT JOIN edges cw ON (cw.source_id = same_art.id OR cw.target_id = same_art.id) AND cw.relation = 'collaborated_with'
    LEFT JOIN entities guest ON guest.id = CASE WHEN cw.source_id = same_art.id THEN cw.target_id ELSE cw.source_id END
    JOIN edges target_e ON target_e.target_id = COALESCE(guest.id, same_art.id) AND target_e.relation IN ('performed_by', 'featured_artist')
    JOIN files f ON f.recording_entity_id = target_e.source_id
    LEFT JOIN edges main_pe ON main_pe.source_id = target_e.source_id AND main_pe.relation = 'performed_by'
    LEFT JOIN entities main_art ON main_art.id = main_pe.target_id
    LEFT JOIN edges ae ON ae.source_id = target_e.source_id AND ae.relation = 'appears_on'
    LEFT JOIN entities rel ON rel.id = ae.target_id AND rel.type = 'release'
    WHERE seed_e.source_id = ? AND seed_e.relation IN ('performed_by', 'featured_artist')
      AND target_e.source_id != ? AND f.library_song_id IS NOT NULL
    LIMIT 80
  `).all(seedRecId, seedRecId) as Array<{ songId: string; fileId: string; bridgeName: string; artistNorm: string | null; releaseNorm: string | null }>

  for (const r of collabRows) {
    const isSameArtist = r.artistNorm && seedArtistNorms.has(r.artistNorm)
    addCandidate(
      r.songId,
      r.fileId,
      isSameArtist ? 0.45 : 0.95,
      isSameArtist ? `more from ${r.bridgeName}` : `collab via ${r.bridgeName}`,
      r.artistNorm,
      r.releaseNorm,
    )
  }

  // 2. Shared genres (broad limit ordered with variety so a single artist doesn't dominate the slice)
  const genreRows = sqlite.prepare(`
    SELECT f.library_song_id AS songId, f.id AS fileId,
      COUNT(DISTINCT LOWER(g.name)) AS sharedCount,
      MIN(g.name) AS sampleGenre,
      LOWER(main_art.name) AS artistNorm,
      LOWER(rel.name) AS releaseNorm
    FROM edges sg
    JOIN entities g ON g.id = sg.target_id AND g.type = 'genre'
    JOIN entities g_all ON g_all.type = 'genre' AND LOWER(g_all.name) = LOWER(g.name)
    JOIN edges tg ON tg.target_id = g_all.id AND tg.relation = 'has_genre'
    JOIN files f ON f.recording_entity_id = tg.source_id
    LEFT JOIN edges main_pe ON main_pe.source_id = tg.source_id AND main_pe.relation = 'performed_by'
    LEFT JOIN entities main_art ON main_art.id = main_pe.target_id
    LEFT JOIN edges ae ON ae.source_id = tg.source_id AND ae.relation = 'appears_on'
    LEFT JOIN entities rel ON rel.id = ae.target_id AND rel.type = 'release'
    WHERE sg.source_id = ? AND sg.relation = 'has_genre'
      AND tg.source_id != ? AND f.library_song_id IS NOT NULL
    GROUP BY f.library_song_id
    ORDER BY RANDOM()
    LIMIT 180
  `).all(seedRecId, seedRecId) as Array<{ songId: string; fileId: string; sharedCount: number; sampleGenre: string; artistNorm: string | null; releaseNorm: string | null }>

  for (const r of genreRows) {
    const isSameArtist = r.artistNorm && seedArtistNorms.has(r.artistNorm)
    const weight = (isSameArtist ? 0.28 : 0.65) + Math.min(0.28, r.sharedCount * 0.08)
    addCandidate(r.songId, r.fileId, weight, `shared genre · ${r.sampleGenre}`, r.artistNorm, r.releaseNorm)
  }

  // 3. Shared tags
  const tagRows = sqlite.prepare(`
    SELECT f.library_song_id AS songId, f.id AS fileId,
      COUNT(DISTINCT LOWER(t.name)) AS sharedCount,
      MIN(t.name) AS sampleTag,
      LOWER(main_art.name) AS artistNorm,
      LOWER(rel.name) AS releaseNorm
    FROM edges st
    JOIN entities t ON t.id = st.target_id AND t.type = 'tag'
    JOIN entities t_all ON t_all.type = 'tag' AND LOWER(t_all.name) = LOWER(t.name)
    JOIN edges tt ON tt.target_id = t_all.id AND tt.relation = 'has_tag'
    JOIN files f ON f.recording_entity_id = tt.source_id
    LEFT JOIN edges main_pe ON main_pe.source_id = tt.source_id AND main_pe.relation = 'performed_by'
    LEFT JOIN entities main_art ON main_art.id = main_pe.target_id
    LEFT JOIN edges ae ON ae.source_id = tt.source_id AND ae.relation = 'appears_on'
    LEFT JOIN entities rel ON rel.id = ae.target_id AND rel.type = 'release'
    WHERE st.source_id = ? AND st.relation = 'has_tag'
      AND tt.source_id != ? AND f.library_song_id IS NOT NULL
    GROUP BY f.library_song_id
    ORDER BY RANDOM()
    LIMIT 120
  `).all(seedRecId, seedRecId) as Array<{ songId: string; fileId: string; sharedCount: number; sampleTag: string; artistNorm: string | null; releaseNorm: string | null }>

  for (const r of tagRows) {
    const isSameArtist = r.artistNorm && seedArtistNorms.has(r.artistNorm)
    const weight = (isSameArtist ? 0.25 : 0.6) + Math.min(0.25, r.sharedCount * 0.08)
    addCandidate(r.songId, r.fileId, weight, `shared tag · ${r.sampleTag}`, r.artistNorm, r.releaseNorm)
  }

  // 4. Artist shares_genre 2-hop bridge (finds peer artists across the genre web)
  if (seedArtists.length > 0) {
    const artistBridgeRows = sqlite.prepare(`
      SELECT DISTINCT f.library_song_id AS songId, f.id AS fileId,
        other_art.name AS otherArtistName,
        LOWER(other_art.name) AS artistNorm,
        LOWER(rel.name) AS releaseNorm,
        bridge.confidence AS bridgeConf
      FROM edges seed_pe
      JOIN entities sa ON sa.id = seed_pe.target_id AND sa.type = 'artist'
      JOIN entities sa_alias ON sa_alias.type = 'artist' AND LOWER(sa_alias.name) = LOWER(sa.name)
      JOIN edges bridge ON (bridge.source_id = sa_alias.id OR bridge.target_id = sa_alias.id) AND bridge.relation = 'shares_genre'
      JOIN entities other_art ON other_art.id = CASE WHEN bridge.source_id = sa_alias.id THEN bridge.target_id ELSE bridge.source_id END
      JOIN edges other_pe ON other_pe.target_id = other_art.id AND other_pe.relation = 'performed_by'
      JOIN files f ON f.recording_entity_id = other_pe.source_id
      LEFT JOIN edges ae ON ae.source_id = other_pe.source_id AND ae.relation = 'appears_on'
      LEFT JOIN entities rel ON rel.id = ae.target_id AND rel.type = 'release'
      WHERE seed_pe.source_id = ? AND seed_pe.relation IN ('performed_by', 'featured_artist')
        AND f.library_song_id IS NOT NULL
      ORDER BY RANDOM()
      LIMIT 120
    `).all(seedRecId) as Array<{ songId: string; fileId: string; otherArtistName: string; artistNorm: string | null; releaseNorm: string | null; bridgeConf: number }>

    for (const r of artistBridgeRows) {
      addCandidate(r.songId, r.fileId, 0.48 + (r.bridgeConf || 0.2) * 0.28, `sonic neighbor · ${r.otherArtistName}`, r.artistNorm, r.releaseNorm)
    }
  }

  // 5. Same release fallback
  if (candidates.size < 5) {
    const releaseRows = sqlite.prepare(`
      SELECT DISTINCT f.library_song_id AS songId, f.id AS fileId, rel.name AS releaseName,
        LOWER(main_art.name) AS artistNorm, LOWER(rel.name) AS releaseNorm
      FROM edges sr
      JOIN entities rel ON rel.id = sr.target_id AND rel.type = 'release'
      JOIN edges tr ON tr.target_id = rel.id AND tr.relation = 'appears_on'
      JOIN files f ON f.recording_entity_id = tr.source_id
      LEFT JOIN edges main_pe ON main_pe.source_id = tr.source_id AND main_pe.relation = 'performed_by'
      LEFT JOIN entities main_art ON main_art.id = main_pe.target_id
      WHERE sr.source_id = ? AND sr.relation = 'appears_on'
        AND tr.source_id != ? AND f.library_song_id IS NOT NULL
      LIMIT 25
    `).all(seedRecId, seedRecId) as Array<{ songId: string; fileId: string; releaseName: string; artistNorm: string | null; releaseNorm: string | null }>

    for (const r of releaseRows) {
      addCandidate(r.songId, r.fileId, 0.4, `same release · ${r.releaseName}`, r.artistNorm, r.releaseNorm)
    }
  }

  // 6. Serendipity / Pacing Escape Bridge for secluded tracks (0 graph edges) or 2-artist islands
  const hasFreshGraphArtist = Array.from(candidates.values()).some(
    c => !c.artistNorm || !artistCooldown.has(c.artistNorm),
  )
  if (!hasFreshGraphArtist || candidates.size < 3) {
    const seedDur = seedFile.durationSeconds ?? 210
    const bridgeRows = sqlite.prepare(`
      SELECT f.library_song_id AS songId, f.id AS fileId,
        COALESCE(art.name, 'Library') AS artistName,
        LOWER(art.name) AS artistNorm,
        LOWER(rel.name) AS releaseNorm,
        ABS(COALESCE(f.duration_seconds, ?) - ?) AS durDiff
      FROM files f
      LEFT JOIN edges pe ON pe.source_id = f.recording_entity_id AND pe.relation = 'performed_by'
      LEFT JOIN entities art ON art.id = pe.target_id AND art.type = 'artist'
      LEFT JOIN edges ae ON ae.source_id = f.recording_entity_id AND ae.relation = 'appears_on'
      LEFT JOIN entities rel ON rel.id = ae.target_id AND rel.type = 'release'
      WHERE f.library_song_id IS NOT NULL
      ORDER BY durDiff ASC, RANDOM()
      LIMIT 60
    `).all(seedDur, seedDur) as Array<{ songId: string; fileId: string; artistName: string; artistNorm: string | null; releaseNorm: string | null; durDiff: number }>

    for (const r of bridgeRows) {
      if (excluded.has(r.songId)) continue
      if (r.artistNorm && artistCooldown.has(r.artistNorm)) continue
      const durWeight = r.durDiff <= 35 ? 0.36 : 0.24
      const reason = r.durDiff <= 35 ? `pacing bridge · ${r.artistName}` : `serendipity · ${r.artistName}`
      addCandidate(r.songId, r.fileId, durWeight, reason, r.artistNorm, r.releaseNorm)
    }
  }

  if (candidates.size === 0) return null

  // Apply rating boosts, play recency penalties, and artist/album cooldown multipliers
  const recentCutoff4h = new Date(Date.now() - 4 * 3600_000).toISOString()
  const recentCutoff24h = new Date(Date.now() - 24 * 3600_000).toISOString()
  const ratingStmt = sqlite.prepare('SELECT rating FROM ratings WHERE entity_id IN (?, ?)')
  const lastPlayStmt = sqlite.prepare('SELECT MAX(played_at) AS lastPlayed FROM play_events WHERE file_id = ? OR file_hint = ?')

  const scored: CandidateScore[] = []
  for (const c of candidates.values()) {
    let score = c.score
    const ratingRow = ratingStmt.get(c.fileId, c.songId) as { rating: number } | undefined
    if (ratingRow) {
      if (ratingRow.rating >= 4) score += 0.3
      else if (ratingRow.rating <= 2) score *= 0.35
    }
    const playRow = lastPlayStmt.get(c.fileId, c.songId) as { lastPlayed: string | null } | undefined
    if (playRow?.lastPlayed) {
      if (playRow.lastPlayed >= recentCutoff4h) score *= 0.25
      else if (playRow.lastPlayed >= recentCutoff24h) score *= 0.65
    }
    if (c.artistNorm) {
      const aMult = artistCooldown.get(c.artistNorm)
      if (aMult !== undefined) score *= aMult
    }
    if (c.releaseNorm) {
      const rMult = releaseCooldown.get(c.releaseNorm)
      if (rMult !== undefined) score *= rMult
    }
    scored.push({ ...c, score: Math.max(0.01, score) })
  }

  scored.sort((a, b) => b.score - a.score)

  // Diversify the sampling pool: take at most 1 top track per distinct artist (up to 8 artists)
  // so weighted sampling selects across distinct artists instead of overloading 1 artist!
  const pool: CandidateScore[] = []
  const seenArtists = new Set<string>()
  for (const item of scored) {
    const artistKey = item.artistNorm ?? item.songId
    if (!seenArtists.has(artistKey)) {
      seenArtists.add(artistKey)
      pool.push(item)
      if (pool.length >= 8) break
    }
  }
  if (pool.length < 4) {
    for (const item of scored) {
      if (!pool.some(p => p.songId === item.songId)) {
        pool.push(item)
        if (pool.length >= 6) break
      }
    }
  }

  const totalWeight = pool.reduce((sum, item) => sum + item.score, 0)
  let r = Math.random() * totalWeight
  for (const item of pool) {
    r -= item.score
    if (r <= 0) return { songId: item.songId, reason: item.reason }
  }
  return { songId: pool[0].songId, reason: pool[0].reason }
}

/**
 * Finds the shortest musical path ("Six Degrees of Music") between two entities
 * in the local SQLite knowledge graph, returning the path nodes, edges, and a
 * playable transition playlist.
 */
export function findGraphPath(sourceId: string, targetId: string): GraphPathResult {
  const sqlite = database()

  const allEntities = sqlite.prepare(`
    SELECT e.id, e.type, e.name, e.provider, e.canonical_id AS canonicalId,
      (SELECT art.name FROM edges ep JOIN entities art ON art.id = ep.target_id AND art.type = 'artist'
       WHERE ep.source_id = e.id AND ep.relation = 'performed_by' LIMIT 1) AS artist_name
    FROM entities e
    WHERE e.type IN ('artist', 'recording', 'release', 'release_group', 'genre', 'tag', 'work')
      AND e.id NOT LIKE 'muze:artist-name:%'
  `).all() as Array<{
    id: string; type: string; name: string; provider: string; canonicalId: string | null; artist_name?: string | null
  }>

  // Build canonical node consolidation map so duplicate provider nodes share one vertex
  const keyToCanonical = new Map<string, string>()
  const aliasToCanonical = new Map<string, string>()
  const canonicalNodes = new Map<string, GraphNode>()

  const providerRank = (p: string) => (p === 'musicbrainz' ? 3 : p === 'muze' ? 2 : 1)
  const canonicalKey = (e: { id: string; type: string; name: string; canonicalId: string | null }): string => {
    if (e.type === 'artist' || e.type === 'genre' || e.type === 'tag') {
      return `${e.type}:name:${e.name.trim().toLowerCase()}`
    }
    if (e.canonicalId) return `${e.type}:cid:${e.canonicalId}`
    return `id:${e.id}`
  }

  for (const e of allEntities) {
    const k = canonicalKey(e)
    const existingId = keyToCanonical.get(k)
    if (!existingId) {
      keyToCanonical.set(k, e.id)
      canonicalNodes.set(e.id, {
        id: e.id,
        type: e.type,
        name: e.name,
        provider: e.provider,
        artist_name: e.artist_name ?? undefined,
      })
    } else {
      const existing = canonicalNodes.get(existingId)!
      if (providerRank(e.provider) > providerRank(existing.provider)) {
        // Promote better provider ID as canonical key winner
        keyToCanonical.set(k, e.id)
        canonicalNodes.delete(existingId)
        canonicalNodes.set(e.id, {
          id: e.id,
          type: e.type,
          name: e.name,
          provider: e.provider,
          artist_name: e.artist_name ?? existing.artist_name,
        })
      }
    }
  }

  for (const e of allEntities) {
    aliasToCanonical.set(e.id, keyToCanonical.get(canonicalKey(e)) ?? e.id)
  }

  const start = aliasToCanonical.get(sourceId)
  const goal = aliasToCanonical.get(targetId)
  if (!start || !goal || !canonicalNodes.has(start) || !canonicalNodes.has(goal)) {
    return { found: false, degrees: 0, nodes: [], edges: [], playableSongIds: [] }
  }

  if (start === goal) {
    const node = canonicalNodes.get(start)!
    const playable = getEntityPlayableTracks(start, 5)
    return { found: true, degrees: 0, nodes: [node], edges: [], playableSongIds: playable.songIds }
  }

  // Relation weights: prioritize concrete human/track connections over broad genre hops
  const relationWeight = (rel: string): number => {
    switch (rel) {
      case 'performed_by':
      case 'featured_artist':
      case 'collaborated_with':
      case 'released':
      case 'appears_on':
      case 'recording_of':
      case 'part_of':
        return 1.0
      case 'has_tag':
        return 1.25
      case 'has_genre':
        return 1.45
      case 'shares_genre':
        return 1.75
      default:
        return 1.3
    }
  }

  const allEdges = sqlite.prepare(`
    SELECT source_id, relation, target_id, confidence, provider
    FROM edges
    WHERE relation NOT IN ('represents', 'played', 'rated')
  `).all() as Array<{ source_id: string; relation: string; target_id: string; confidence: number; provider: string }>

  interface AdjEdge {
    neighbor: string
    edge: GraphEdge
    weight: number
  }
  const adj = new Map<string, AdjEdge[]>()
  const seenUndirected = new Set<string>()

  for (const raw of allEdges) {
    const u = aliasToCanonical.get(raw.source_id)
    const v = aliasToCanonical.get(raw.target_id)
    if (!u || !v || u === v) continue

    const edge: GraphEdge = {
      source: u,
      target: v,
      relation: raw.relation,
      confidence: raw.confidence,
      provider: raw.provider,
    }
    const dedupKey = `${u < v ? u : v}|${raw.relation}|${u < v ? v : u}`
    if (seenUndirected.has(dedupKey)) continue
    seenUndirected.add(dedupKey)

    const w = relationWeight(raw.relation)
    if (!adj.has(u)) adj.set(u, [])
    if (!adj.has(v)) adj.set(v, [])
    adj.get(u)!.push({ neighbor: v, edge, weight: w })
    adj.get(v)!.push({ neighbor: u, edge, weight: w })
  }

  // Dijkstra shortest-path search
  const dist = new Map<string, number>([[start, 0]])
  const prevNode = new Map<string, string>()
  const prevEdge = new Map<string, GraphEdge>()
  const visited = new Set<string>()
  const queue: Array<{ id: string; cost: number }> = [{ id: start, cost: 0 }]

  while (queue.length > 0) {
    // Pop lowest-cost node (graph has a few thousand nodes max)
    let bestIdx = 0
    for (let i = 1; i < queue.length; i++) {
      if (queue[i].cost < queue[bestIdx].cost) bestIdx = i
    }
    const current = queue.splice(bestIdx, 1)[0]
    if (visited.has(current.id)) continue
    visited.add(current.id)

    if (current.id === goal) break

    const neighbors = adj.get(current.id)
    if (!neighbors) continue

    for (const item of neighbors) {
      if (visited.has(item.neighbor)) continue
      const nextCost = current.cost + item.weight
      if (nextCost < (dist.get(item.neighbor) ?? Infinity)) {
        dist.set(item.neighbor, nextCost)
        prevNode.set(item.neighbor, current.id)
        prevEdge.set(item.neighbor, item.edge)
        queue.push({ id: item.neighbor, cost: nextCost })
      }
    }
  }

  if (!prevNode.has(goal)) {
    return { found: false, degrees: 0, nodes: [], edges: [], playableSongIds: [] }
  }

  // Reconstruct path from start -> goal
  const pathNodes: GraphNode[] = []
  const pathEdges: GraphEdge[] = []
  let curr: string | undefined = goal
  while (curr) {
    pathNodes.push(canonicalNodes.get(curr)!)
    const e = prevEdge.get(curr)
    if (e) pathEdges.push(e)
    curr = prevNode.get(curr)
  }
  pathNodes.reverse()
  pathEdges.reverse()

  // Assemble a playable bridge playlist covering every step along the path
  const playableSongIds: string[] = []
  const seenSongs = new Set<string>()
  for (const node of pathNodes) {
    const limitForStep = node.type === 'recording' ? 1 : 2
    const tracks = getEntityPlayableTracks(node.id, limitForStep)
    for (const sid of tracks.songIds) {
      if (!seenSongs.has(sid)) {
        seenSongs.add(sid)
        playableSongIds.push(sid)
        break // 1 representative track per step makes a smooth, clean bridge playlist
      }
    }
  }

  return {
    found: true,
    degrees: pathEdges.length,
    nodes: pathNodes,
    edges: pathEdges,
    playableSongIds,
  }
}
