import { useEffect, useState, useCallback } from 'react'
import type { EnrichmentDashboard } from '../../types'

export function EnrichmentDashboardView() {
  const [data, setData] = useState<EnrichmentDashboard | null>(null)
  const [summary, setSummary] = useState<{ entities: number; edges: number; pendingJobs: number } | null>(null)
  const [loading, setLoading] = useState(true)

  const loadData = useCallback(async () => {
    try {
      const [dash, sum] = await Promise.all([
        window.muze.getEnrichmentDashboard(),
        window.muze.getKnowledgeGraphSummary()
      ])
      setData(dash)
      setSummary(sum)
      setLoading(false)
    } catch (err) {
      console.error('Failed to load enrichment dashboard:', err)
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadData()
  }, [loadData])

  const mbPct = data && data.matchRate.musicbrainz.total > 0
    ? Math.round((data.matchRate.musicbrainz.matched / data.matchRate.musicbrainz.total) * 100)
    : 0

  const aidPct = data && data.matchRate.acoustid.total > 0
    ? Math.round((data.matchRate.acoustid.matched / data.matchRate.acoustid.total) * 100)
    : 0

  return (
    <div style={{
      flex: 1,
      height: '100%',
      overflowY: 'auto',
      padding: '28px 36px',
      background: 'var(--bg-base)'
    }}>
      {/* Header */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: 24
      }}>
        <div>
          <h2 style={{
            fontSize: 24,
            fontWeight: 700,
            margin: 0,
            color: 'var(--text-primary)',
            letterSpacing: '-0.02em'
          }}>
            Enrichment Intelligence
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
            Real-time status of metadata resolution, acoustic fingerprinting, and canonical identity linkage
          </p>
        </div>

        <button
          onClick={() => {
            setLoading(true)
            loadData()
          }}
          className="btn-ghost"
          style={{
            border: '1px solid var(--border-mid)',
            padding: '7px 16px',
            fontSize: 12
          }}
        >
          ↻ Refresh Status
        </button>
      </div>

      {loading && !data ? (
        <div style={{ padding: '40px 0', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{
            width: 20,
            height: 20,
            border: '2px solid var(--border-mid)',
            borderTopColor: 'var(--accent)',
            borderRadius: '50%',
            animation: 'spin 0.8s linear infinite'
          }} />
          <span>Polling enrichment metrics…</span>
        </div>
      ) : data ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
          {/* Top KPI Cards */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 14
          }}>
            <StatCard label="Local Files" value={data.totalFiles.toLocaleString()} icon="📁" />
            <StatCard label="Graph Entities" value={(summary?.entities ?? 0).toLocaleString()} icon="◈" />
            <StatCard label="Relationship Edges" value={(summary?.edges ?? 0).toLocaleString()} icon="☍" />
            <StatCard label="Queue Pending" value={(summary?.pendingJobs ?? 0).toLocaleString()} icon="⏳" highlight={summary?.pendingJobs ? summary.pendingJobs > 0 : false} />
          </div>

          {/* Match Rate Progress Bars */}
          <div style={{
            background: 'var(--bg-surface)',
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--border)',
            padding: '20px 24px'
          }}>
            <h3 style={{ margin: '0 0 16px', fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
              Resolution Match Rates
            </h3>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24 }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, fontSize: 13 }}>
                  <span style={{ fontWeight: 500, color: 'var(--text-primary)' }}>MusicBrainz Identity</span>
                  <span style={{ color: 'var(--accent)', fontWeight: 700 }}>
                    {mbPct}% ({data.matchRate.musicbrainz.matched} / {data.matchRate.musicbrainz.total})
                  </span>
                </div>
                <div style={{ height: 8, background: 'var(--bg-elevated)', borderRadius: 999, overflow: 'hidden' }}>
                  <div style={{
                    width: `${mbPct}%`,
                    height: '100%',
                    background: 'var(--accent)',
                    transition: 'width 0.4s ease'
                  }} />
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, fontSize: 13 }}>
                  <span style={{ fontWeight: 500, color: 'var(--text-primary)' }}>AcoustID Chromaprint</span>
                  <span style={{ color: '#4ec9b0', fontWeight: 700 }}>
                    {aidPct}% ({data.matchRate.acoustid.matched} / {data.matchRate.acoustid.total})
                  </span>
                </div>
                <div style={{ height: 8, background: 'var(--bg-elevated)', borderRadius: 999, overflow: 'hidden' }}>
                  <div style={{
                    width: `${aidPct}%`,
                    height: '100%',
                    background: '#4ec9b0',
                    transition: 'width 0.4s ease'
                  }} />
                </div>
              </div>
            </div>
          </div>

          {/* Grid layout for providers and top genres */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>
            {/* Provider Queue Breakdown */}
            <div style={{
              background: 'var(--bg-surface)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border)',
              padding: '20px 24px'
            }}>
              <h3 style={{ margin: '0 0 14px', fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
                Provider Job Breakdown
              </h3>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {data.enrichmentByProvider.map((job, idx) => (
                  <div
                    key={`${job.provider}-${job.status}-${idx}`}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '8px 12px',
                      background: 'var(--bg-elevated)',
                      borderRadius: 'var(--radius-sm)',
                      fontSize: 13
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{
                        textTransform: 'capitalize',
                        fontWeight: 600,
                        color: 'var(--text-primary)'
                      }}>
                        {job.provider}
                      </span>
                      <span style={{
                        fontSize: 11,
                        padding: '2px 6px',
                        borderRadius: 4,
                        background: job.status === 'complete' ? 'rgba(78, 201, 176, 0.15)' : 'rgba(255,255,255,0.08)',
                        color: job.status === 'complete' ? '#4ec9b0' : 'var(--text-secondary)',
                        textTransform: 'uppercase'
                      }}>
                        {job.status}
                      </span>
                    </div>
                    <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                      {job.count.toLocaleString()}
                    </span>
                  </div>
                ))}

                {data.enrichmentByProvider.length === 0 && (
                  <span style={{ color: 'var(--text-tertiary)', fontSize: 13 }}>No enrichment jobs recorded yet.</span>
                )}
              </div>
            </div>

            {/* Entity Distribution */}
            <div style={{
              background: 'var(--bg-surface)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border)',
              padding: '20px 24px'
            }}>
              <h3 style={{ margin: '0 0 14px', fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
                Entities by Type
              </h3>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {data.entityCounts.map(ec => (
                  <div
                    key={ec.type}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '8px 12px',
                      background: 'var(--bg-elevated)',
                      borderRadius: 'var(--radius-sm)',
                      fontSize: 13
                    }}
                  >
                    <span style={{ textTransform: 'capitalize', color: 'var(--text-primary)' }}>
                      {ec.type}
                    </span>
                    <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>
                      {ec.count.toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Top Genres and Tags */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>
            {/* Top Genres */}
            <div style={{
              background: 'var(--bg-surface)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border)',
              padding: '20px 24px'
            }}>
              <h3 style={{ margin: '0 0 14px', fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
                Top MusicBrainz Genres
              </h3>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {data.topGenres.slice(0, 7).map(g => {
                  const maxCount = data.topGenres[0]?.count || 1
                  const widthPct = Math.round((g.count / maxCount) * 100)
                  return (
                    <div key={g.name}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
                        <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{g.name}</span>
                        <span style={{ color: 'var(--text-tertiary)' }}>{g.count} tracks</span>
                      </div>
                      <div style={{ height: 6, background: 'var(--bg-elevated)', borderRadius: 999, overflow: 'hidden' }}>
                        <div style={{ width: `${widthPct}%`, height: '100%', background: '#4ec9b0' }} />
                      </div>
                    </div>
                  )
                })}

                {data.topGenres.length === 0 && (
                  <span style={{ color: 'var(--text-tertiary)', fontSize: 13 }}>No genre tags linked yet.</span>
                )}
              </div>
            </div>

            {/* Top Tags */}
            <div style={{
              background: 'var(--bg-surface)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border)',
              padding: '20px 24px'
            }}>
              <h3 style={{ margin: '0 0 14px', fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
                Top Community Tags
              </h3>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {data.topTags.map(tag => (
                  <span
                    key={tag.name}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '4px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-elevated)',
                      border: '1px solid var(--border)',
                      fontSize: 12,
                      color: 'var(--text-secondary)'
                    }}
                  >
                    <span>{tag.name}</span>
                    <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>{tag.count}</span>
                  </span>
                ))}

                {data.topTags.length === 0 && (
                  <span style={{ color: 'var(--text-tertiary)', fontSize: 13 }}>No community tags linked yet.</span>
                )}
              </div>
            </div>
          </div>

          {/* Recent Enrichments activity */}
          <div style={{
            background: 'var(--bg-surface)',
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--border)',
            padding: '20px 24px'
          }}>
            <h3 style={{ margin: '0 0 14px', fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
              Recent Enrichment Activity
            </h3>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {data.recentEnrichments.map((entry, idx) => (
                <div
                  key={`${entry.name}-${idx}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-elevated)',
                    fontSize: 13
                  }}
                >
                  <span style={{ color: 'var(--text-primary)', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {entry.name}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)', textTransform: 'uppercase' }}>
                      {entry.provider}
                    </span>
                    <span style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: entry.status === 'complete' ? '#4ec9b0' : entry.status === 'unmatched' ? '#e6b86a' : 'var(--text-secondary)'
                    }}>
                      {entry.status}
                    </span>
                  </div>
                </div>
              ))}

              {data.recentEnrichments.length === 0 && (
                <span style={{ color: 'var(--text-tertiary)', fontSize: 13 }}>No recent activity.</span>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function StatCard({ label, value, icon, highlight = false }: { label: string; value: string; icon: string; highlight?: boolean }) {
  return (
    <div style={{
      padding: '16px 20px',
      background: 'var(--bg-surface)',
      borderRadius: 'var(--radius-md)',
      border: `1px solid ${highlight ? 'var(--accent)' : 'var(--border)'}`,
      display: 'flex',
      alignItems: 'center',
      gap: 14
    }}>
      <div style={{
        fontSize: 22,
        width: 42,
        height: 42,
        borderRadius: 'var(--radius-sm)',
        background: 'var(--bg-elevated)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center'
      }}>
        {icon}
      </div>
      <div>
        <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-tertiary)', fontWeight: 600 }}>
          {label}
        </div>
        <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--text-primary)', marginTop: 2 }}>
          {value}
        </div>
      </div>
    </div>
  )
}
