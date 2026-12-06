import React from 'react'

export const ENTITY_COLORS: Record<string, string> = {
  artist: '#c8a96e', // Gold
  genre: '#4ec9b0',  // Teal
  release: '#9d7fe3',// Violet
  recording: '#5aabde', // Sky
  work: '#7ab87a',   // Sage
  tag: '#888888',    // Gray
  user: '#e07b72',   // Coral
  file: '#aaaaaa',   // Light gray
}

export const ENTITY_TYPES = ['artist', 'genre', 'release', 'recording', 'work', 'tag', 'user']

interface Props {
  visibleTypes: Set<string>
  onToggleType: (type: string) => void
  onReset: () => void
  nodeCounts?: Record<string, number>
}

export function GraphFilters({ visibleTypes, onToggleType, onReset, nodeCounts = {} }: Props) {
  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: 8,
      padding: '8px 14px',
      background: 'rgba(20, 20, 20, 0.85)',
      backdropFilter: 'blur(12px)',
      border: '1px solid var(--border-mid)',
      borderRadius: 'var(--radius-md)',
      boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
      flexWrap: 'wrap',
    }}>
      <span style={{
        fontSize: 11,
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '0.08em',
        color: 'var(--text-tertiary)',
        marginRight: 4
      }}>
        Filter Types:
      </span>

      {ENTITY_TYPES.map(type => {
        const active = visibleTypes.has(type)
        const color = ENTITY_COLORS[type] || '#888'
        const count = nodeCounts[type]

        return (
          <button
            key={type}
            onClick={() => onToggleType(type)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 10px',
              borderRadius: 999,
              fontSize: 12,
              fontWeight: 500,
              textTransform: 'capitalize',
              color: active ? '#fff' : 'var(--text-secondary)',
              background: active ? `${color}28` : 'transparent',
              border: `1px solid ${active ? color : 'var(--border)'}`,
              transition: 'all var(--transition)',
              cursor: 'pointer'
            }}
          >
            <span style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              backgroundColor: color,
              boxShadow: active ? `0 0 6px ${color}` : 'none'
            }} />
            {type}
            {count !== undefined && count > 0 && (
              <span style={{ fontSize: 10, opacity: 0.7 }}>({count})</span>
            )}
          </button>
        )
      })}

      <button
        onClick={onReset}
        style={{
          marginLeft: 'auto',
          padding: '4px 8px',
          fontSize: 11,
          color: 'var(--accent)',
          background: 'none',
          border: 'none',
          cursor: 'pointer',
          textDecoration: 'underline'
        }}
      >
        Reset Filters
      </button>
    </div>
  )
}
