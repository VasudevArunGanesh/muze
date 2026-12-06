import { useState, useEffect } from 'react'
import { GraphExplorer } from './GraphExplorer'
import { GenreGalaxy } from './GenreGalaxy'
import { EnrichmentDashboardView } from './EnrichmentDashboardView'

type TabType = 'explorer' | 'galaxy' | 'enrichment'

export function KnowledgeGraphView() {
  const [activeTab, setActiveTab] = useState<TabType>('explorer')
  const [summary, setSummary] = useState<{ entities: number; edges: number; pendingJobs: number } | null>(null)

  useEffect(() => {
    let active = true
    window.muze.getKnowledgeGraphSummary()
      .then(res => {
        if (active) setSummary(res)
      })
      .catch(console.error)
    return () => { active = false }
  }, [])

  return (
    <div style={{
      width: '100%',
      height: '100%',
      display: 'flex',
      flexDirection: 'column',
      overflow: 'hidden',
      background: 'var(--bg-base)'
    }}>
      {/* Top Navigation & Header Bar */}
      <div style={{
        height: 56,
        padding: '0 170px 0 24px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderBottom: '1px solid var(--border)',
        background: 'var(--bg-surface)',
        flexShrink: 0,
        zIndex: 15
      }}>
        {/* Title and summary */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <span style={{ fontSize: 18, color: 'var(--accent)' }}>◈</span>
          <div>
            <h1 style={{
              fontSize: 16,
              fontWeight: 700,
              margin: 0,
              color: 'var(--text-primary)',
              letterSpacing: '-0.01em',
              display: 'inline-block'
            }}>
              Knowledge Graph
            </h1>
            {summary && (
              <span style={{
                marginLeft: 10,
                fontSize: 11,
                color: 'var(--text-tertiary)',
                fontFamily: 'var(--font-mono)'
              }}>
                {summary.entities.toLocaleString()} nodes · {summary.edges.toLocaleString()} edges
              </span>
            )}
          </div>
        </div>

        {/* Tab segmented buttons */}
        <div style={{
          display: 'flex',
          background: 'var(--bg-elevated)',
          padding: 3,
          borderRadius: 'var(--radius-md)',
          border: '1px solid var(--border)'
        }}>
          <TabButton
            label="Graph Explorer"
            icon="🕸"
            active={activeTab === 'explorer'}
            onClick={() => setActiveTab('explorer')}
          />
          <TabButton
            label="Genre Galaxy"
            icon="🌌"
            active={activeTab === 'galaxy'}
            onClick={() => setActiveTab('galaxy')}
          />
          <TabButton
            label="Enrichment"
            icon="📊"
            active={activeTab === 'enrichment'}
            onClick={() => setActiveTab('enrichment')}
          />
        </div>
      </div>

      {/* Main Tab Content */}
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {activeTab === 'explorer' && <GraphExplorer />}
        {activeTab === 'galaxy' && <GenreGalaxy />}
        {activeTab === 'enrichment' && <EnrichmentDashboardView />}
      </div>
    </div>
  )
}

function TabButton({ label, icon, active, onClick }: { label: string; icon: string; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '5px 14px',
        fontSize: 12,
        fontWeight: active ? 600 : 500,
        borderRadius: 'var(--radius-sm)',
        color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
        background: active ? 'var(--bg-surface)' : 'transparent',
        boxShadow: active ? '0 2px 8px rgba(0,0,0,0.3)' : 'none',
        transition: 'all var(--transition)',
        cursor: 'pointer',
        border: 'none'
      }}
    >
      <span style={{ fontSize: 13 }}>{icon}</span>
      {label}
    </button>
  )
}
