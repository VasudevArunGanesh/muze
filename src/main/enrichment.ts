import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import {
  completeEnrichment, deferEnrichment, getEnrichmentQueueStatus, linkCanonicalRecording, markEnrichmentUnmatched, nextEnrichmentJob,
  deferMusicBrainzMetadata, markMusicBrainzMetadataFailure, nextMusicBrainzMetadataCandidate, nextMusicBrainzMetadataRetryAt, persistMusicBrainzRecordingMetadata,
  resumeConfiguredAcoustIdJobs, retryTransientMusicBrainzMetadataFailures, setEntityClaim, setFileFingerprint, upgradeAcoustIdTrackIdLookup, upgradeMusicBrainzMetadataHydration,
  type MusicBrainzMetadataCandidate, type PendingEnrichment,
} from './database'

const MUSICBRAINZ_USER_AGENT = 'Muze/1.1.0 (https://github.com/muze-desktop/muze)'
let running = false
let nextBatchScheduled = false
let lastMusicBrainzRequestAt = 0

interface MusicBrainzRecording {
  id: string; title: string; score?: number; length?: number
  'artist-credit'?: Array<{ name?: string; joinphrase?: string; artist?: { id?: string; name: string } }>
}
function artistFrom(recording: MusicBrainzRecording): string {
  if (!recording['artist-credit'] || recording['artist-credit'].length === 0) return 'Unknown Artist'
  return recording['artist-credit'].map(part => {
    const name = part.name || part.artist?.name || ''
    const joinphrase = part.joinphrase ?? ''
    return name + joinphrase
  }).join('').trim() || 'Unknown Artist'
}
async function waitForMusicBrainzSlot(): Promise<void> {
  const delay = Math.max(0, 1100 - (Date.now() - lastMusicBrainzRequestAt))
  if (delay) await new Promise(resolve => setTimeout(resolve, delay))
  lastMusicBrainzRequestAt = Date.now()
}
async function lookupMusicBrainz(job: PendingEnrichment): Promise<void> {
  console.info(`[KnowledgeGraph][MusicBrainz] Looking up "${job.title}" — ${job.artist} (${job.fileId})`)
  await waitForMusicBrainzSlot()
  const query = `recording:"${job.title.replace(/"/g, '')}" AND artist:"${job.artist.replace(/"/g, '')}"`
  const response = await fetch(`https://musicbrainz.org/ws/2/recording/?fmt=json&limit=5&query=${encodeURIComponent(query)}`, {
    headers: { Accept: 'application/json', 'User-Agent': MUSICBRAINZ_USER_AGENT },
  })
  if (!response.ok) throw new Error(`MusicBrainz returned ${response.status}`)
  const body = await response.json() as { recordings?: MusicBrainzRecording[] }
  const candidate = (body.recordings ?? []).find(recording => {
    const durationDelta = job.duration && recording.length ? Math.abs(job.duration * 1000 - recording.length) : 0
    return (recording.score ?? 0) >= 90 && durationDelta <= 3000
  })
  if (!candidate) {
    console.info(`[KnowledgeGraph][MusicBrainz] No high-confidence match for ${job.fileId}.`)
    markEnrichmentUnmatched(job.fileId, 'musicbrainz', 'No high-confidence MusicBrainz recording match')
    return
  }
  console.info(`[KnowledgeGraph][MusicBrainz] Matched ${candidate.id} at ${candidate.score ?? 90}% confidence`)
  const primaryCredit = candidate['artist-credit']?.[0]
  const primaryArtist = primaryCredit?.artist?.name || primaryCredit?.name || job.artist
  const primaryMbid = primaryCredit?.artist?.id || null
  const featuredArtists = candidate['artist-credit']?.slice(1).map(part => ({
    name: part.artist?.name || part.name || '',
    mbid: part.artist?.id || null
  })).filter(f => f.name.trim().length > 0) ?? []

  linkCanonicalRecording(job.fileId, candidate.id, candidate.title, primaryArtist, (candidate.score ?? 90) / 100, 'musicbrainz', primaryMbid, featuredArtists)
  completeEnrichment(job.fileId, 'musicbrainz')
  console.info(`[KnowledgeGraph][MusicBrainz] Completed ${job.fileId}`)
}

interface MusicBrainzRelease {
  id: string; title: string; date?: string; country?: string; status?: string
  'release-group'?: { id: string; title: string; 'primary-type'?: string | null }
}
interface MusicBrainzMetadataResponse {
  genres?: Array<{ name: string }>; tags?: Array<{ name: string }>; isrcs?: string[]
  releases?: MusicBrainzRelease[]
  relations?: Array<{ type: string; 'target-type': string; work?: { id: string; title: string }; artist?: { id: string; name: string } }>
  'artist-credit'?: Array<{ name?: string; joinphrase?: string; artist?: { id?: string; name: string } }>
}
function normalized(value: string | null | undefined): string { return (value ?? '').toLocaleLowerCase().replace(/[^a-z0-9]+/g, '') }
function names(values: Array<{ name: string }> | undefined): string[] {
  const unique = new Map<string, string>()
  for (const value of values ?? []) {
    const name = value.name.trim()
    if (name) unique.set(name.toLocaleLowerCase(), name)
  }
  return [...unique.values()]
}
function chooseRelease(releases: MusicBrainzRelease[], localAlbum: string | null): MusicBrainzRelease | undefined {
  const album = normalized(localAlbum)
  return [...releases].sort((a, b) => {
    const aRank = normalized(a.title) === album ? 0 : a.status === 'Official' ? 1 : 2
    const bRank = normalized(b.title) === album ? 0 : b.status === 'Official' ? 1 : 2
    return aRank - bRank || (a.date ?? '').localeCompare(b.date ?? '')
  })[0]
}
async function fetchMusicBrainzJson<T>(url: string): Promise<T> {
  await waitForMusicBrainzSlot()
  const response = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': MUSICBRAINZ_USER_AGENT } })
  if (!response.ok) throw new Error(`MusicBrainz metadata returned ${response.status}`)
  return await response.json() as T
}
async function hydrateMusicBrainzMetadata(candidate: MusicBrainzMetadataCandidate): Promise<void> {
  console.info(`[KnowledgeGraph][MusicBrainz] Hydrating metadata for recording ${candidate.recordingMbid}`)
  const includes = 'artists+releases+release-groups+tags+genres+isrcs+work-rels+artist-rels'
  const body = await fetchMusicBrainzJson<MusicBrainzMetadataResponse>(`https://musicbrainz.org/ws/2/recording/${candidate.recordingMbid}?fmt=json&inc=${includes}`)
  const works = (body.relations ?? []).filter(relation => relation['target-type'] === 'work' && relation.work)
    .map(relation => ({ id: relation.work!.id, title: relation.work!.title }))
  const artistRelations = (body.relations ?? []).filter(relation => relation['target-type'] === 'artist' && relation.artist)
    .map(relation => ({ id: relation.artist!.id, name: relation.artist!.name, relation: relation.type }))
  // The recording endpoint can return only a capped subset of releases. The
  // recording browse endpoint is more complete and lets us match the user's
  // local album name before falling back to an official release.
  let releases = body.releases ?? []
  let release = chooseRelease(releases, candidate.localAlbum)
  const localAlbum = normalized(candidate.localAlbum)
  if (localAlbum && normalized(release?.title) !== localAlbum) {
    const releasePage = await fetchMusicBrainzJson<{ releases?: MusicBrainzRelease[] }>(
      `https://musicbrainz.org/ws/2/release?recording=${candidate.recordingMbid}&fmt=json&limit=100&inc=release-groups`,
    )
    releases = releasePage.releases ?? releases
    release = chooseRelease(releases, candidate.localAlbum)
  }
  let genres = names(body.genres)
  let tags = names(body.tags)
  // MusicBrainz community tags tend to live on the release group, not the
  // individual recording. Merge them here so the graph exposes useful genre
  // and tag edges even when a recording itself has none.
  if (release?.['release-group']?.id) {
    const group = await fetchMusicBrainzJson<{ genres?: Array<{ name: string }>; tags?: Array<{ name: string }> }>(
      `https://musicbrainz.org/ws/2/release-group/${release['release-group'].id}?fmt=json&inc=genres+tags`,
    )
    genres = [...new Set([...genres, ...names(group.genres)])]
    tags = [...new Set([...tags, ...names(group.tags)])]
  }
  const featuredArtists = (body['artist-credit'] ?? []).slice(1).map(part => ({
    id: part.artist?.id,
    name: part.artist?.name || part.name || '',
  })).filter(f => f.name.trim().length > 0)

  persistMusicBrainzRecordingMetadata(candidate, {
    genres, tags, isrcs: body.isrcs ?? [], works, artistRelations, featuredArtists,
    release: release ? { id: release.id, title: release.title, date: release.date, country: release.country, status: release.status,
      releaseGroup: release['release-group'] ? { id: release['release-group'].id, title: release['release-group'].title, primaryType: release['release-group']['primary-type'] } : undefined } : null,
  })
  console.info(`[KnowledgeGraph][MusicBrainz] Hydrated ${candidate.recordingMbid}: ${genres.length} genres, ${tags.length} tags, ${release ? `release selected (${release.title})` : 'no release returned'}.`)
}
function fpcalc(filePath: string): Promise<{ fingerprint: string; duration: number }> {
  const filename = process.platform === 'win32' ? 'fpcalc.exe' : 'fpcalc'
  // Packaged apps receive resources/ as an extra resource; in electron-vite
  // development it remains in the repository root.
  const packagedExecutable = join(process.resourcesPath, 'resources', 'bin', filename)
  const developmentExecutable = join(process.cwd(), 'resources', 'bin', filename)
  const executable = existsSync(packagedExecutable) ? packagedExecutable : developmentExecutable
  if (!existsSync(executable)) return Promise.reject(new Error('Chromaprint fpcalc is not bundled yet'))
  console.info(`[KnowledgeGraph][AcoustID] Using fpcalc at ${executable}`)
  return new Promise((resolve, reject) => execFile(executable, ['-json', filePath], { windowsHide: true, maxBuffer: 2_000_000 }, (error, stdout) => {
    if (error) return reject(error)
    try { resolve(JSON.parse(stdout) as { fingerprint: string; duration: number }) }
    catch { reject(new Error('Chromaprint returned invalid JSON')) }
  }))
}
async function lookupAcoustId(job: PendingEnrichment): Promise<void> {
  const apiKey = process.env.MUZE_ACOUSTID_CLIENT_KEY
  if (!apiKey) throw new Error('AcoustID client key is not configured')
  console.info(`[KnowledgeGraph][AcoustID] Looking up "${job.title}" — ${job.artist} (${job.fileId})`)
  let fingerprint = job.fingerprint
  let duration = job.duration
  if (!fingerprint) {
    console.info(`[KnowledgeGraph][AcoustID] Creating Chromaprint fingerprint for ${job.path}`)
    const result = await fpcalc(job.path)
    fingerprint = result.fingerprint
    duration = Math.round(result.duration)
    setFileFingerprint(job.fileId, fingerprint, duration)
    console.info(`[KnowledgeGraph][AcoustID] Fingerprint created (${duration}s)`)
  }
  const metadata = 'recordings recordingids releases releaseids releasegroups releasegroupids'
  const params = new URLSearchParams({ client: apiKey, duration: String(duration), fingerprint, meta: metadata })
  const response = await fetch(`https://api.acoustid.org/v2/lookup?${params}`, { headers: { Accept: 'application/json' } })
  if (!response.ok) throw new Error(`AcoustID returned ${response.status}`)
  type Recording = { id: string; title?: string; artists?: Array<{ name: string }> }
  type AcoustIdResult = { id: string; score: number; recordings?: Recording[] }
  const body = await response.json() as { results?: AcoustIdResult[] }
  const match = body.results?.find(result => result.score >= 0.8)
  if (!match) {
    const highestScore = Math.max(0, ...(body.results ?? []).map(result => result.score))
    console.info(`[KnowledgeGraph][AcoustID] No usable public fingerprint match for ${job.fileId} (highest score: ${(highestScore * 100).toFixed(1)}%).`)
    markEnrichmentUnmatched(job.fileId, 'acoustid', 'No high-confidence AcoustID match')
    return
  }
  setEntityClaim(job.fileId, 'acoustid_track_id', match.id, 'acoustid', match.score)
  console.info(`[KnowledgeGraph][AcoustID] Fingerprint matched AcoustID track ${match.id} at ${(match.score * 100).toFixed(1)}% confidence`)

  let recording = match.recordings?.[0]
  if (!recording) {
    try {
      const trackParams = new URLSearchParams({ client: apiKey, trackid: match.id, meta: metadata })
      const trackResponse = await fetch(`https://api.acoustid.org/v2/lookup?${trackParams}`, { headers: { Accept: 'application/json' } })
      if (trackResponse.ok) {
        const trackBody = await trackResponse.json() as { results?: AcoustIdResult[] }
        recording = trackBody.results?.flatMap(result => result.recordings ?? [])[0]
      }
    } catch {
      /* ignore optional metadata lookup error */
    }
  }

  if (recording?.id) {
    console.info(`[KnowledgeGraph][AcoustID] Matched MusicBrainz recording ${recording.id}`)
    const primaryArtist = recording.artists?.[0]?.name ?? job.artist
    const featured = recording.artists?.slice(1).map(a => ({ name: a.name })) ?? []
    linkCanonicalRecording(job.fileId, recording.id, recording.title ?? job.title, primaryArtist, match.score, 'acoustid', null, featured)
  }

  completeEnrichment(job.fileId, 'acoustid')
  console.info(`[KnowledgeGraph][AcoustID] Completed ${job.fileId}`)
}

/** Runs a small, throttled background batch after a library scan. */
export async function processEnrichmentQueue(maxJobs = 5): Promise<void> {
  if (running) {
    console.info('[KnowledgeGraph] Enrichment queue is already running; skipping duplicate request.')
    return
  }
  running = true
  const hasAcoustIdKey = Boolean(process.env.MUZE_ACOUSTID_CLIENT_KEY)
  const resumed = hasAcoustIdKey ? resumeConfiguredAcoustIdJobs() : 0
  const upgraded = hasAcoustIdKey ? upgradeAcoustIdTrackIdLookup() : 0
  const metadataUpgraded = upgradeMusicBrainzMetadataHydration()
  const retriedMetadataFailures = retryTransientMusicBrainzMetadataFailures()
  const status = getEnrichmentQueueStatus().map(job => `${job.provider}:${job.status}=${job.count}`).join(', ') || 'no jobs queued'
  console.info(`[KnowledgeGraph] Starting enrichment batch (up to ${maxJobs} jobs per provider; AcoustID key: ${hasAcoustIdKey ? 'configured' : 'missing'}; ${status}).`)
  if (resumed) console.info(`[KnowledgeGraph][AcoustID] Resumed ${resumed} job(s) that were waiting for local configuration.`)
  if (upgraded) console.info(`[KnowledgeGraph][AcoustID] Re-queued ${upgraded} earlier result(s) to resolve their AcoustID track IDs.`)
  if (metadataUpgraded) console.info(`[KnowledgeGraph][MusicBrainz] Re-queued ${metadataUpgraded} recording metadata item(s) for richer release-group hydration.`)
  if (retriedMetadataFailures) console.info(`[KnowledgeGraph][MusicBrainz] Re-queued ${retriedMetadataFailures} transient metadata failure(s).`)
  try {
    for (let processed = 0; processed < maxJobs; processed++) {
      const job = nextEnrichmentJob('musicbrainz')
      if (!job) break
      try { await lookupMusicBrainz(job) }
      catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.warn(`[KnowledgeGraph][MusicBrainz] Deferred ${job.fileId}: ${message}`)
        deferEnrichment(job.fileId, 'musicbrainz', message)
      }
    }
    for (let processed = 0; processed < maxJobs; processed++) {
      const job = nextEnrichmentJob('acoustid')
      if (!job) break
      try { await lookupAcoustId(job) }
      catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.warn(`[KnowledgeGraph][AcoustID] Deferred ${job.fileId}: ${message}`)
        deferEnrichment(job.fileId, 'acoustid', message, 7 * 86_400_000)
      }
    }
    for (let processed = 0; processed < maxJobs; processed++) {
      const candidate = nextMusicBrainzMetadataCandidate()
      if (!candidate) break
      try { await hydrateMusicBrainzMetadata(candidate) }
      catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.warn(`[KnowledgeGraph][MusicBrainz] Metadata hydration failed for ${candidate.recordingMbid}: ${message}`)
        if (/MusicBrainz metadata returned (429|5\d\d)/.test(message)) {
          const retryAfterMs = message.endsWith('503') ? 120_000 : 60_000
          deferMusicBrainzMetadata(candidate, message, retryAfterMs)
          console.info(`[KnowledgeGraph][MusicBrainz] Will retry ${candidate.recordingMbid} after ${Math.round(retryAfterMs / 1000)}s.`)
        } else markMusicBrainzMetadataFailure(candidate, message)
      }
    }
  } finally {
    running = false
    console.info('[KnowledgeGraph] Enrichment batch finished.')
    // A batch is deliberately small to stay polite to MusicBrainz and keep
    // local fingerprinting lightweight. Keep draining eligible work in later
    // batches rather than requiring the user to rescan or restart Muze.
    const moreWork = Boolean(nextEnrichmentJob('musicbrainz') || nextEnrichmentJob('acoustid') || nextMusicBrainzMetadataCandidate())
    const retryAt = nextMusicBrainzMetadataRetryAt()
    if ((moreWork || retryAt != null) && !nextBatchScheduled) {
      nextBatchScheduled = true
      const delay = moreWork ? 500 : Math.max(500, retryAt! - Date.now())
      console.info(moreWork
        ? '[KnowledgeGraph] Eligible jobs remain; scheduling the next enrichment batch.'
        : `[KnowledgeGraph] Metadata retry is waiting; scheduling the next batch in ${Math.ceil(delay / 1000)}s.`)
      setTimeout(() => {
        nextBatchScheduled = false
        void processEnrichmentQueue(maxJobs)
      }, delay)
    }
  }
}
