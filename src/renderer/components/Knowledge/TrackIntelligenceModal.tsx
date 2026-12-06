import { useEffect, useState } from 'react'
import type { Song, TrackIntelligence } from '../../types'
import { formatDuration } from '../../utils/format'
import { useNavStore } from '../../store/navStore'

interface Props { song: Song; onClose: () => void }

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 1024 * 1024 * 100 ? 0 : 1)} MB`
}

function statusLabel(status: string): string {
  if (status === 'complete') return 'Resolved'
  if (status === 'unmatched') return 'No canonical match'
  if (status === 'pending') return 'Queued'
  return status
}

function statusColor(status: string): string {
  if (status === 'complete') return '#77c48a'
  if (status === 'unmatched') return '#e6b86a'
  return 'var(--text-secondary)'
}

export function TrackIntelligenceModal({ song, onClose }: Props) {
  const [data, setData] = useState<TrackIntelligence | null | undefined>(undefined)

  useEffect(() => {
    let active = true
    window.muze.getTrackIntelligence(song.id).then(result => { if (active) setData(result) })
      .catch(() => { if (active) setData(null) })
    return () => { active = false }
  }, [song.id])

  return (
    <div onMouseDown={onClose} style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(0,0,0,.62)', display: 'flex', justifyContent: 'flex-end' }}>
      <aside onMouseDown={event => event.stopPropagation()} style={{ width: 'min(460px, 100vw)', height: '100%', background: 'var(--bg-surface)', borderLeft: '1px solid var(--border-mid)', boxShadow: '-18px 0 48px rgba(0,0,0,.35)', overflow: 'auto' }}>
        <header style={{ display: 'flex', gap: 14, alignItems: 'flex-start', padding: '24px 24px 20px', borderBottom: '1px solid var(--border)' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <p style={{ margin: 0, color: 'var(--accent)', fontSize: 11, fontWeight: 700, letterSpacing: '.1em', textTransform: 'uppercase' }}>Track Intelligence</p>
            <h2 style={{ margin: '6px 0 0', fontSize: 22, lineHeight: 1.2, overflowWrap: 'anywhere' }}>{song.title}</h2>
          </div>
          <button onClick={onClose} aria-label="Close track intelligence" style={{ fontSize: 22, color: 'var(--text-secondary)', padding: '0 4px', lineHeight: 1 }}>×</button>
        </header>

        <div style={{ padding: '12px 24px', borderBottom: '1px solid var(--border)' }}>
          <button
            onClick={() => {
              onClose()
              useNavStore.getState().setView('graph')
            }}
            className="btn-ghost"
            style={{
              width: '100%',
              justifyContent: 'center',
              border: '1px solid var(--border-mid)',
              fontSize: 12,
              padding: '6px 14px'
            }}
          >
            ◈ Open in Knowledge Graph
          </button>
        </div>

        {data === undefined && <p style={{ padding: 24, color: 'var(--text-secondary)' }}>Loading local graph data…</p>}
        {data === null && <p style={{ padding: 24, color: 'var(--text-secondary)' }}>This track has not been indexed into the knowledge graph yet.</p>}
        {data && <div style={{ padding: 24, display: 'grid', gap: 24 }}>
          <Section title="Canonical identity">
            <Fact label="Recording" value={data.recording?.title ?? 'Local file only'} />
            <Fact label="Artist" value={data.recording?.artists.join(', ') || 'Not resolved'} />
            {data.recording?.featuredArtists && data.recording.featuredArtists.length > 0 && (
              <Fact label="Featured" value={data.recording.featuredArtists.join(', ')} />
            )}
            <Fact label="Release" value={data.recording?.releases.join(', ') || 'Not resolved'} />
            <Fact label="MusicBrainz ID" value={data.recording?.musicBrainzId ?? 'Not resolved'} mono />
          </Section>

          <Section title="Enrichment">
            {data.enrichment.map(job => (
              <div key={job.provider} style={{ padding: '10px 0', borderTop: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 13 }}>
                  <strong style={{ textTransform: 'capitalize' }}>{job.provider}</strong>
                  <span style={{ color: statusColor(job.status), fontWeight: 600 }}>{statusLabel(job.status)}</span>
                </div>
                {job.lastError && <p style={{ margin: '6px 0 0', color: 'var(--text-secondary)', fontSize: 12, lineHeight: 1.4 }}>{job.lastError}</p>}
              </div>
            ))}
            {data.enrichment.length === 0 && <span style={{ color: 'var(--text-secondary)', fontSize: 13 }}>No enrichment jobs recorded.</span>}
          </Section>

          <Section title="MusicBrainz metadata">
            <Fact label="Genres" value={data.recording?.genres.join(', ') || 'Not tagged'} />
            <Fact label="Tags" value={data.recording?.tags.join(', ') || 'Not tagged'} />
            <Fact label="Work" value={data.recording?.works.join(', ') || 'Not linked'} />
          </Section>

          <Section title="Evidence">
            {data.matches.map(match => <Fact key={match.provider} label={`${match.provider} match`} value={`${Math.round(match.confidence * 100)}% confidence`} />)}
            <Fact label="AcoustID track ID" value={data.acoustIdTrackId ?? 'Not found'} mono />
            <Fact label="Audio fingerprint" value={data.file.fingerprintGenerated ? 'Generated locally' : 'Not generated'} />
            <Fact label="Content hash" value={data.file.contentHashPrefix} mono />
          </Section>

          <Section title="Local file">
            <Fact label="Format" value={data.file.format?.toUpperCase() ?? 'Unknown'} />
            <Fact label="Duration" value={formatDuration(data.file.durationSeconds ?? song.duration)} />
            <Fact label="Size" value={formatBytes(data.file.sizeBytes)} />
            <Fact label="Path" value={data.file.path} mono wrap />
          </Section>
        </div>}
      </aside>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section><h3 style={{ margin: '0 0 10px', fontSize: 12, letterSpacing: '.08em', color: 'var(--text-tertiary)', textTransform: 'uppercase' }}>{title}</h3>{children}</section>
}
function Fact({ label, value, mono = false, wrap = false }: { label: string; value: string; mono?: boolean; wrap?: boolean }) {
  return <div style={{ display: 'grid', gridTemplateColumns: '120px minmax(0, 1fr)', gap: 12, padding: '5px 0', fontSize: 13 }}>
    <span style={{ color: 'var(--text-tertiary)' }}>{label}</span>
    <span style={{ color: 'var(--text-primary)', fontFamily: mono ? 'var(--font-mono)' : undefined, fontSize: mono ? 11 : undefined, overflowWrap: wrap ? 'anywhere' : undefined }}>{value}</span>
  </div>
}
