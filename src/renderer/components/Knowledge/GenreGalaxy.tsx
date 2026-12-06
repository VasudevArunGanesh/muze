import { useEffect, useState, useMemo } from 'react'
import type { GenreDistribution } from '../../types'

interface Props {
  onSelectGenre?: (genreName: string) => void
}

// Generate consistent pleasing color from string
function stringToColor(str: string): string {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash)
  }
  const h = Math.abs(hash % 360)
  return `hsl(${h}, 70%, 60%)`
}

export function GenreGalaxy({ onSelectGenre }: Props) {
  const [genres, setGenres] = useState<GenreDistribution[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')

  useEffect(() => {
    let active = true
    window.muze.getGenreDistribution()
      .then(data => {
        if (active) {
          setGenres(data)
          setLoading(false)
        }
      })
      .catch(err => {
        console.error('Failed to load genre distribution:', err)
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [])

  const filtered = useMemo(() => {
    if (!search.trim()) return genres
    const q = search.toLowerCase()
    return genres.filter(g => g.genre.toLowerCase().includes(q))
  }, [genres, search])

  const totalTracksCovered = useMemo(() => {
    return genres.reduce((acc, g) => acc + g.trackCount, 0)
  }, [genres])

  return (
    <div style={{
      flex: 1,
      height: '100%',
      overflowY: 'auto',
      padding: '28px 36px',
      background: 'var(--bg-base)'
    }}>
      {/* Header section */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        marginBottom: 24,
        flexWrap: 'wrap',
        gap: 16
      }}>
        <div>
          <h2 style={{
            fontSize: 24,
            fontWeight: 700,
            margin: 0,
            color: 'var(--text-primary)',
            letterSpacing: '-0.02em'
          }}>
            Genre Galaxy
          </h2>
          <p style={{
            margin: '4px 0 0',
            fontSize: 13,
            color: 'var(--text-secondary)'
          }}>
            {genres.length} unique music genres identified across your library ({totalTracksCovered} track tags)
          </p>
        </div>

        {/* Filter input */}
        <div style={{ position: 'relative', width: 260 }}>
          <input
            type="text"
            placeholder="Search genres…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            style={{
              width: '100%',
              padding: '8px 12px 8px 32px',
              fontSize: 13,
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-mid)',
              color: 'var(--text-primary)'
            }}
          />
          <span style={{
            position: 'absolute',
            left: 10,
            top: '50%',
            transform: 'translateY(-50%)',
            color: 'var(--text-tertiary)',
            fontSize: 12,
            pointerEvents: 'none'
          }}>
            🔍
          </span>
        </div>
      </div>

      {loading ? (
        <div style={{ padding: '40px 0', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{
            width: 20,
            height: 20,
            border: '2px solid var(--border-mid)',
            borderTopColor: 'var(--accent)',
            borderRadius: '50%',
            animation: 'spin 0.8s linear infinite'
          }} />
          <span>Analyzing genre topology…</span>
        </div>
      ) : filtered.length === 0 ? (
        <div style={{
          padding: '60px 20px',
          textAlign: 'center',
          color: 'var(--text-secondary)',
          background: 'var(--bg-surface)',
          borderRadius: 'var(--radius-lg)',
          border: '1px solid var(--border)'
        }}>
          <div style={{ fontSize: 32, marginBottom: 12 }}>🌌</div>
          <h3 style={{ margin: '0 0 6px', color: 'var(--text-primary)' }}>
            {genres.length === 0 ? 'No genres populated yet' : 'No matching genres found'}
          </h3>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--text-tertiary)', maxWidth: 460, marginInline: 'auto' }}>
            {genres.length === 0
              ? 'As background MusicBrainz enrichment processes your library files, genre tags and connections will appear here automatically.'
              : 'Try clearing your search query to see all available genres.'}
          </p>
        </div>
      ) : (
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
          gap: 14
        }}>
          {filtered.map(item => {
            const accent = stringToColor(item.genre)
            return (
              <div
                key={item.genre}
                onClick={() => onSelectGenre?.(item.genre)}
                style={{
                  padding: '16px 18px',
                  background: 'var(--bg-surface)',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border)',
                  borderLeft: `4px solid ${accent}`,
                  transition: 'all var(--transition)',
                  cursor: onSelectGenre ? 'pointer' : 'default',
                  position: 'relative',
                  overflow: 'hidden'
                }}
                onMouseEnter={e => {
                  e.currentTarget.style.transform = 'translateY(-2px)'
                  e.currentTarget.style.borderColor = 'var(--border-strong)'
                  e.currentTarget.style.borderLeftColor = accent
                  e.currentTarget.style.boxShadow = '0 6px 20px rgba(0,0,0,0.3)'
                }}
                onMouseLeave={e => {
                  e.currentTarget.style.transform = 'none'
                  e.currentTarget.style.borderColor = 'var(--border)'
                  e.currentTarget.style.borderLeftColor = accent
                  e.currentTarget.style.boxShadow = 'none'
                }}
              >
                <div style={{
                  fontSize: 16,
                  fontWeight: 600,
                  color: 'var(--text-primary)',
                  marginBottom: 8,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap'
                }}>
                  {item.genre}
                </div>

                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 12,
                  color: 'var(--text-tertiary)'
                }}>
                  <span>{item.trackCount} {item.trackCount === 1 ? 'track' : 'tracks'}</span>
                  <span>{item.artistCount} {item.artistCount === 1 ? 'artist' : 'artists'}</span>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
