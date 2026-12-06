import { useEffect, useMemo, useState } from 'react'
import type { GraphNode, GraphEdge, Song } from '../../types'
import { ENTITY_COLORS } from './GraphFilters'
import { useLibraryStore } from '../../store/libraryStore'
import { usePlayerStore } from '../../store/playerStore'

interface Props {
  node: GraphNode | null
  onClose: () => void
  onNavigate: (node: GraphNode) => void
  onStartPathFrom?: (node: GraphNode) => void
}

export function GraphSidebar({ node, onClose, onNavigate, onStartPathFrom }: Props) {
  const [loading, setLoading] = useState(false)
  const [connections, setConnections] = useState<{ nodes: GraphNode[]; edges: GraphEdge[] } | null>(null)
  const [playableIds, setPlayableIds] = useState<string[]>([])
  const [queuedNotice, setQueuedNotice] = useState(false)
  const { library, getAllSongs } = useLibraryStore()
  const { playSong, addToQueue, startSonicWalk } = usePlayerStore()

  useEffect(() => {
    if (!node) {
      setConnections(null)
      setPlayableIds([])
      return
    }

    let active = true
    setLoading(true)
    setQueuedNotice(false)

    Promise.all([
      window.muze.getGraphNeighborhood(node.id, 1),
      window.muze.getEntityPlayableTracks(node.id, 100),
    ])
      .then(([res, tracks]) => {
        if (active) {
          setConnections(res)
          setPlayableIds(tracks?.songIds ?? [])
          setLoading(false)
        }
      })
      .catch(() => {
        if (active) {
          setConnections(null)
          setPlayableIds([])
          setLoading(false)
        }
      })

    return () => { active = false }
  }, [node])

  const playableSongs = useMemo(() => {
    if (playableIds.length === 0) return []
    const allSongs = getAllSongs()
    const byId = new Map(allSongs.map(s => [s.id, s]))
    return playableIds.map(id => byId.get(id)).filter((s): s is Song => Boolean(s))
  }, [playableIds, getAllSongs, library])

  if (!node) return null

  const color = ENTITY_COLORS[node.type] || 'var(--accent)'

  // Check if this recording or file matches a song in the library
  let matchingSong: Song | null = null
  if (library && (node.type === 'recording' || node.type === 'file')) {
    if (playableSongs.length > 0) {
      matchingSong = playableSongs[0]
    } else {
      const allSongs = getAllSongs()
      const relatedArtist = connections?.nodes.find(n => n.type === 'artist')?.name?.toLowerCase()
      matchingSong = allSongs.find(s => {
        if (s.musicBrainzRecordingId && node.id.includes(s.musicBrainzRecordingId)) return true
        if (s.title.toLowerCase() === node.name.toLowerCase()) {
          if (!relatedArtist) return true
          const artist = library.artists.find(a => a.id === s.artistId)
          return artist && artist.name.toLowerCase() === relatedArtist
        }
        return false
      }) ?? null
    }
  }

  // Group connected nodes by relation
  const neighborNodesMap = new Map<string, GraphNode>()
  connections?.nodes.forEach(n => {
    if (n.id !== node.id) neighborNodesMap.set(n.id, n)
  })

  const relationsGrouped: Record<string, GraphNode[]> = {}
  connections?.edges.forEach(e => {
    const targetId = e.source === node.id ? e.target : e.source
    const neighbor = neighborNodesMap.get(targetId)
    if (neighbor) {
      const rel = e.relation.replace(/_/g, ' ')
      if (!relationsGrouped[rel]) relationsGrouped[rel] = []
      if (!relationsGrouped[rel].some(n => n.id === neighbor.id)) {
        relationsGrouped[rel].push(neighbor)
      }
    }
  })

  return (
    <aside style={{
      width: 320,
      minWidth: 320,
      height: '100%',
      background: 'rgba(20, 20, 20, 0.95)',
      backdropFilter: 'blur(16px)',
      borderLeft: '1px solid var(--border-mid)',
      display: 'flex',
      flexDirection: 'column',
      overflow: 'hidden',
      zIndex: 20,
      boxShadow: '-8px 0 32px rgba(0,0,0,0.5)',
      animation: 'fadeIn 180ms ease'
    }}>
      {/* Header */}
      <div style={{
        padding: '18px 20px',
        borderBottom: '1px solid var(--border)',
        display: 'flex',
        alignItems: 'flex-start',
        gap: 12
      }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <span style={{
              display: 'inline-block',
              width: 8,
              height: 8,
              borderRadius: '50%',
              backgroundColor: color,
              boxShadow: `0 0 8px ${color}`
            }} />
            <span style={{
              fontSize: 11,
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.1em',
              color
            }}>
              {node.type}
            </span>
            <span style={{
              fontSize: 10,
              color: 'var(--text-tertiary)',
              padding: '2px 6px',
              borderRadius: 4,
              background: 'var(--bg-elevated)',
              textTransform: 'uppercase'
            }}>
              {node.provider}
            </span>
          </div>

          <h3 style={{
            margin: 0,
            fontSize: 18,
            fontWeight: 700,
            color: 'var(--text-primary)',
            lineHeight: 1.3,
            wordBreak: 'break-word'
          }}>
            {node.name}
          </h3>

          <div style={{
            fontSize: 10,
            fontFamily: 'var(--font-mono)',
            color: 'var(--text-tertiary)',
            marginTop: 4,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap'
          }}>
            {node.id}
          </div>
        </div>

        <button
          onClick={onClose}
          style={{
            color: 'var(--text-tertiary)',
            fontSize: 20,
            padding: '2px 6px',
            lineHeight: 1,
            cursor: 'pointer'
          }}
          title="Close detail panel"
        >
          ×
        </button>
      </div>

      {/* Action buttons: Play, Play Neighborhood, Sonic Walk, Six Degrees */}
      {(matchingSong || playableSongs.length > 0 || onStartPathFrom) && (
        <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {matchingSong && (
            <button
              onClick={() => {
                if (matchingSong) playSong(matchingSong, [matchingSong])
              }}
              className="btn-primary"
              style={{ width: '100%', justifyContent: 'center' }}
            >
              ▶ Play in Muze
            </button>
          )}

          {playableSongs.length > 0 && !(matchingSong && playableSongs.length === 1) && (
            <button
              onClick={() => playSong(playableSongs[0], playableSongs)}
              className={matchingSong ? 'btn-ghost' : 'btn-primary'}
              style={{
                width: '100%',
                justifyContent: 'center',
                border: matchingSong ? '1px solid var(--border-mid)' : undefined,
                fontSize: 12,
              }}
            >
              ▶ Play Neighborhood ({playableSongs.length} {playableSongs.length === 1 ? 'track' : 'tracks'})
            </button>
          )}

          {(playableSongs.length > 0 || onStartPathFrom) && (
            <div style={{ display: 'flex', gap: 6 }}>
              {playableSongs.length > 0 && (
                <button
                  onClick={() => {
                    const seed = matchingSong ?? playableSongs[0]
                    void startSonicWalk(seed, `from ${node.name}`)
                  }}
                  className="btn-ghost"
                  style={{
                    flex: 1,
                    justifyContent: 'center',
                    border: '1px solid var(--border-mid)',
                    fontSize: 11,
                    padding: '6px 8px',
                    color: 'var(--accent)',
                  }}
                  title="Start endless graph radio from this node"
                >
                  ◈ Sonic Walk
                </button>
              )}

              {playableSongs.length > 0 && (
                <button
                  onClick={() => {
                    playableSongs.forEach(s => addToQueue(s))
                    setQueuedNotice(true)
                    setTimeout(() => setQueuedNotice(false), 1800)
                  }}
                  className="btn-ghost"
                  style={{
                    justifyContent: 'center',
                    border: '1px solid var(--border-mid)',
                    fontSize: 11,
                    padding: '6px 10px',
                    color: queuedNotice ? 'var(--accent)' : 'var(--text-secondary)',
                  }}
                  title="Append neighborhood tracks to playback queue"
                >
                  {queuedNotice ? '✓ Queued' : '+ Queue'}
                </button>
              )}

              {onStartPathFrom && (
                <button
                  onClick={() => onStartPathFrom(node)}
                  className="btn-ghost"
                  style={{
                    justifyContent: 'center',
                    border: '1px solid var(--border-mid)',
                    fontSize: 11,
                    padding: '6px 10px',
                    color: 'var(--text-secondary)',
                  }}
                  title="Find Six Degrees connection starting from this node"
                >
                  🔀 Path
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Content body */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px' }}>
        {loading && (
          <div style={{ color: 'var(--text-secondary)', fontSize: 13, padding: '16px 0' }}>
            Loading graph relations…
          </div>
        )}

        {!loading && Object.keys(relationsGrouped).length === 0 && (
          <div style={{ color: 'var(--text-secondary)', fontSize: 13, padding: '16px 0' }}>
            No connected entities found for this node.
          </div>
        )}

        {!loading && Object.entries(relationsGrouped).map(([relation, relatedNodes]) => (
          <div key={relation} style={{ marginBottom: 20 }}>
            <h4 style={{
              margin: '0 0 10px',
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.08em',
              color: 'var(--text-tertiary)',
              textTransform: 'uppercase'
            }}>
              {relation} ({relatedNodes.length})
            </h4>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {relatedNodes.map(related => {
                const relColor = ENTITY_COLORS[related.type] || '#888'
                return (
                  <button
                    key={related.id}
                    onClick={() => onNavigate(related)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-elevated)',
                      border: '1px solid var(--border)',
                      textAlign: 'left',
                      cursor: 'pointer',
                      transition: 'background var(--transition)'
                    }}
                    onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
                    onMouseLeave={e => (e.currentTarget.style.background = 'var(--bg-elevated)')}
                  >
                    <span style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      backgroundColor: relColor,
                      flexShrink: 0
                    }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{
                        fontSize: 13,
                        color: 'var(--text-primary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap'
                      }}>
                        {related.name}
                      </div>
                      <div style={{ fontSize: 10, color: 'var(--text-tertiary)', textTransform: 'capitalize' }}>
                        {related.type}
                      </div>
                    </div>
                    <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>→</span>
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </aside>
  )
}
