import { useEffect, useMemo, useState } from 'react'
import type { GraphNode, GraphPathResult, Song } from '../../types'
import { ENTITY_COLORS } from './GraphFilters'
import { useLibraryStore } from '../../store/libraryStore'
import { usePlayerStore } from '../../store/playerStore'

interface EntityPickerProps {
  label: string
  placeholder: string
  value: GraphNode | null
  onSelect: (node: GraphNode | null) => void
}

function EntityPicker({ label, placeholder, value, onSelect }: EntityPickerProps) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<GraphNode[]>([])
  const [searching, setSearching] = useState(false)

  useEffect(() => {
    if (!query.trim()) {
      setResults([])
      setSearching(false)
      return
    }
    let active = true
    setSearching(true)
    const timer = setTimeout(() => {
      window.muze.searchGraphEntities(query.trim(), 8)
        .then(res => {
          if (active) {
            setResults(res)
            setSearching(false)
          }
        })
        .catch(() => {
          if (active) {
            setResults([])
            setSearching(false)
          }
        })
    }, 180)

    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [query])

  if (value) {
    const color = ENTITY_COLORS[value.type] || 'var(--accent)'
    return (
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 10, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>
          {label}
        </div>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '6px 10px',
          borderRadius: 'var(--radius-sm)',
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border-mid)',
        }}>
          <span style={{ width: 7, height: 7, borderRadius: '50%', backgroundColor: color, flexShrink: 0 }} />
          <span style={{
            flex: 1,
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--text-primary)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}>
            {value.name}
          </span>
          <span style={{ fontSize: 10, color: 'var(--text-tertiary)', textTransform: 'capitalize' }}>
            {value.type}
          </span>
          <button
            onClick={() => {
              onSelect(null)
              setQuery('')
            }}
            style={{ color: 'var(--text-tertiary)', fontSize: 14, lineHeight: 1, cursor: 'pointer', padding: '0 2px' }}
            title={`Clear ${label}`}
          >
            ×
          </button>
        </div>
      </div>
    )
  }

  return (
    <div style={{ flex: 1, minWidth: 0, position: 'relative' }}>
      <div style={{ fontSize: 10, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>
        {label}
      </div>
      <input
        type="text"
        placeholder={placeholder}
        value={query}
        onChange={e => setQuery(e.target.value)}
        style={{
          width: '100%',
          padding: '6px 10px',
          fontSize: 12,
          borderRadius: 'var(--radius-sm)',
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border)',
          color: 'var(--text-primary)',
        }}
      />
      {(results.length > 0 || searching) && (
        <div style={{
          position: 'absolute',
          top: '100%',
          left: 0,
          right: 0,
          marginTop: 4,
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-mid)',
          borderRadius: 'var(--radius-sm)',
          boxShadow: '0 8px 24px rgba(0,0,0,0.75)',
          zIndex: 60,
          maxHeight: 210,
          overflowY: 'auto',
        }}>
          {searching && results.length === 0 && (
            <div style={{ padding: '8px 10px', fontSize: 11, color: 'var(--text-tertiary)' }}>
              Searching…
            </div>
          )}
          {results.map(item => (
            <button
              key={item.id}
              onClick={() => {
                onSelect(item)
                setQuery('')
                setResults([])
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                width: '100%',
                padding: '7px 10px',
                textAlign: 'left',
                borderBottom: '1px solid var(--border)',
                cursor: 'pointer',
              }}
              onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-elevated)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
            >
              <span style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                backgroundColor: ENTITY_COLORS[item.type] || '#888',
                flexShrink: 0,
              }} />
              <span style={{
                flex: 1,
                fontSize: 12,
                color: 'var(--text-primary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}>
                {item.name}
                {item.artist_name && (
                  <span style={{ fontSize: 10, color: 'var(--text-tertiary)', marginLeft: 5 }}>
                    — {item.artist_name}
                  </span>
                )}
              </span>
              <span style={{ fontSize: 10, color: 'var(--text-tertiary)', textTransform: 'capitalize' }}>
                {item.type}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

interface Props {
  sourceNode: GraphNode | null
  targetNode: GraphNode | null
  onChangeSource: (node: GraphNode | null) => void
  onChangeTarget: (node: GraphNode | null) => void
  onSwap: () => void
  pathResult: GraphPathResult | null
  searchingPath: boolean
  onFindPath: () => void
  onClearPath: () => void
  onSelectStepNode: (node: GraphNode) => void
  onClosePanel: () => void
}

export function SixDegreesPanel({
  sourceNode,
  targetNode,
  onChangeSource,
  onChangeTarget,
  onSwap,
  pathResult,
  searchingPath,
  onFindPath,
  onClearPath,
  onSelectStepNode,
  onClosePanel,
}: Props) {
  const { library, getAllSongs } = useLibraryStore()
  const { playSong } = usePlayerStore()

  const bridgeSongs = useMemo(() => {
    if (!pathResult?.found || pathResult.playableSongIds.length === 0) return []
    const allSongs = getAllSongs()
    const byId = new Map(allSongs.map(s => [s.id, s]))
    return pathResult.playableSongIds.map(id => byId.get(id)).filter((s): s is Song => Boolean(s))
  }, [pathResult, getAllSongs, library])

  return (
    <div style={{
      position: 'relative',
      zIndex: 25,
      width: 560,
      maxWidth: 'calc(100vw - 380px)',
      padding: '12px 14px',
      background: 'rgba(18, 18, 18, 0.94)',
      backdropFilter: 'blur(14px)',
      border: '1px solid var(--border-mid)',
      borderRadius: 'var(--radius-md)',
      boxShadow: '0 10px 30px rgba(0,0,0,0.65)',
      display: 'flex',
      flexDirection: 'column',
      gap: 10,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ color: 'var(--accent)', fontSize: 13 }}>🔀</span>
          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)', letterSpacing: '0.02em' }}>
            Six Degrees of Music
          </span>
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
            Shortest path between any two entities
          </span>
        </div>
        <button
          onClick={onClosePanel}
          style={{ color: 'var(--text-tertiary)', fontSize: 16, lineHeight: 1, cursor: 'pointer', padding: '2px 4px' }}
          title="Close Six Degrees"
        >
          ×
        </button>
      </div>

      {/* Source & Target Pickers */}
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
        <EntityPicker
          label="From"
          placeholder="Artist, track, genre…"
          value={sourceNode}
          onSelect={onChangeSource}
        />

        <button
          onClick={onSwap}
          className="btn-ghost"
          style={{
            padding: '6px 8px',
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-sm)',
            fontSize: 12,
            color: 'var(--text-secondary)',
            height: 30,
          }}
          title="Swap From & To"
        >
          ⇄
        </button>

        <EntityPicker
          label="To"
          placeholder="Target artist, track, genre…"
          value={targetNode}
          onSelect={onChangeTarget}
        />

        <button
          onClick={onFindPath}
          disabled={!sourceNode || !targetNode || searchingPath}
          className="btn-primary"
          style={{
            height: 30,
            padding: '0 14px',
            fontSize: 12,
            opacity: !sourceNode || !targetNode ? 0.45 : 1,
            cursor: !sourceNode || !targetNode ? 'not-allowed' : 'pointer',
          }}
        >
          {searchingPath ? 'Tracing…' : 'Connect'}
        </button>
      </div>

      {/* Path Results */}
      {pathResult && (
        <div style={{
          paddingTop: 10,
          borderTop: '1px solid var(--border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}>
          {pathResult.found ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--accent)' }}>
                  Connected in {pathResult.degrees} {pathResult.degrees === 1 ? 'degree' : 'degrees'}
                </span>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {bridgeSongs.length > 0 && (
                    <button
                      onClick={() => playSong(bridgeSongs[0], bridgeSongs)}
                      className="btn-primary"
                      style={{ padding: '4px 12px', fontSize: 11 }}
                    >
                      ▶ Play This Bridge ({bridgeSongs.length})
                    </button>
                  )}
                  <button
                    onClick={onClearPath}
                    className="btn-ghost"
                    style={{
                      padding: '4px 10px',
                      fontSize: 11,
                      border: '1px solid var(--border-mid)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    ✕ Reset View
                  </button>
                </div>
              </div>

              {/* Breadcrumb path visualization */}
              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 5 }}>
                {pathResult.nodes.map((step, idx) => {
                  const color = ENTITY_COLORS[step.type] || '#888'
                  const edge = idx > 0 ? pathResult.edges[idx - 1] : null
                  return (
                    <div key={`${step.id}-${idx}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      {edge && (
                        <span style={{
                          fontSize: 10,
                          color: 'var(--text-tertiary)',
                          fontFamily: 'var(--font-mono)',
                          padding: '0 2px',
                        }}>
                          —{edge.relation.replace(/_/g, ' ')}→
                        </span>
                      )}
                      <button
                        onClick={() => onSelectStepNode(step)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '3px 8px',
                          borderRadius: 999,
                          background: 'var(--bg-elevated)',
                          border: `1px solid ${color}66`,
                          fontSize: 11,
                          fontWeight: 600,
                          color: 'var(--text-primary)',
                          cursor: 'pointer',
                        }}
                        title={`${step.name} (${step.type}) — click to inspect`}
                      >
                        <span style={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: color }} />
                        <span>{step.name}</span>
                      </button>
                    </div>
                  )
                })}
              </div>
            </>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                No connection found between these nodes in the local graph.
              </span>
              <button
                onClick={onClearPath}
                className="btn-ghost"
                style={{ padding: '3px 8px', fontSize: 11, border: '1px solid var(--border)' }}
              >
                Reset
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
