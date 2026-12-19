import { useEffect, useRef, useState, useMemo, useCallback } from 'react'
import ForceGraph2D from 'react-force-graph-2d'
import { forceCollide, forceManyBody, forceX, forceY } from 'd3-force'
import type { GraphNode, GraphEdge, GraphData, GraphPathResult } from '../../types'
import { GraphFilters, ENTITY_COLORS, ENTITY_TYPES } from './GraphFilters'
import { GraphSidebar } from './GraphSidebar'
import { SixDegreesPanel } from './SixDegreesPanel'

interface ForceNode extends GraphNode {
  x?: number
  y?: number
  vx?: number
  vy?: number
  fx?: number
  fy?: number
}

interface ForceLink {
  source: string | ForceNode
  target: string | ForceNode
  relation: string
  confidence: number
}

const RELATION_COLORS: Record<string, string> = {
  performed_by: 'rgba(90, 171, 222, 0.55)', // Sky
  featured_artist: 'rgba(235, 120, 180, 0.65)', // Rose/Pink
  collaborated_with: 'rgba(255, 179, 71, 0.65)', // Coral/Amber
  released: 'rgba(157, 127, 227, 0.55)',    // Violet
  has_genre: 'rgba(78, 201, 176, 0.65)',    // Teal
  shares_genre: 'rgba(200, 169, 110, 0.35)', // Gold
  appears_on: 'rgba(157, 127, 227, 0.55)',  // Violet
  has_tag: 'rgba(136, 136, 136, 0.35)',     // Gray
  recording_of: 'rgba(122, 184, 122, 0.55)' // Sage
}

const RELATION_PRIORITY: Record<string, number> = {
  collaborated_with: 1,
  featured_artist: 1,
  performed_by: 1,
  released: 2,
  appears_on: 2,
  recording_of: 3,
  has_genre: 4,
  has_tag: 5,
  shares_genre: 8,
}

/**
 * Selects up to 25 neighbors for canvas display using hierarchical drill-down priority:
 * artist -> releases (albums) & performers -> songs -> genres
 * release -> songs -> performers -> genres
 * recording -> performers -> release -> genres/tags
 */
function selectPrioritizedNeighbors(
  parentNode: GraphNode,
  nodes: GraphNode[],
  edges: GraphEdge[],
): GraphNode[] {
  const bestRelRank = new Map<string, number>()
  for (const e of edges) {
    const neighborId = e.source === parentNode.id ? e.target : e.source
    const rank = RELATION_PRIORITY[e.relation] ?? 6
    const prev = bestRelRank.get(neighborId)
    if (prev === undefined || rank < prev) bestRelRank.set(neighborId, rank)
  }

  const others = nodes
    .filter(n => n.id !== parentNode.id)
    .sort((a, b) => (bestRelRank.get(a.id) ?? 9) - (bestRelRank.get(b.id) ?? 9))

  const releases = others
    .filter(n => n.type === 'release')
    .sort((a, b) => {
      const aLoose = a.name === 'Singles & Loose Tracks' ? 1 : 0
      const bLoose = b.name === 'Singles & Loose Tracks' ? 1 : 0
      return aLoose - bLoose
    })
  const artists = others.filter(n => n.type === 'artist')
  const tracks = others.filter(n => n.type === 'recording' || n.type === 'file')
  const genres = others.filter(n => n.type === 'genre')
  const tags = others.filter(n => n.type === 'tag')
  const misc = others.filter(n => !['release', 'artist', 'recording', 'file', 'genre', 'tag'].includes(n.type))

  let picked: GraphNode[]
  if (parentNode.type === 'artist') {
    const hasAlbums = releases.length > 0
    picked = [
      ...releases.slice(0, 10),
      ...artists.slice(0, 8),
      ...tracks.slice(0, hasAlbums ? 4 : 12),
      ...genres.slice(0, 4),
      ...tags.slice(0, 2),
      ...misc.slice(0, 2),
    ]
  } else if (parentNode.type === 'release') {
    picked = [
      ...tracks.slice(0, 16),
      ...artists.slice(0, 6),
      ...genres.slice(0, 4),
      ...misc.slice(0, 2),
    ]
  } else if (parentNode.type === 'recording') {
    const directTracks = tracks.filter(t => (bestRelRank.get(t.id) ?? 9) < 8)
    const genreTracks = tracks.filter(t => (bestRelRank.get(t.id) ?? 9) >= 8)
    picked = [
      ...artists.slice(0, 8),
      ...releases.slice(0, 3),
      ...genres.slice(0, 6),
      ...tags.slice(0, 4),
      ...misc.slice(0, 3),
      ...directTracks.slice(0, 4),
      ...genreTracks.slice(0, 4),
    ]
  } else if (parentNode.type === 'genre' || parentNode.type === 'tag') {
    picked = [
      ...artists.slice(0, 12),
      ...tracks.slice(0, 10),
      ...releases.slice(0, 3),
      ...misc.slice(0, 2),
    ]
  } else {
    picked = [
      ...artists.slice(0, 8),
      ...releases.slice(0, 6),
      ...tracks.slice(0, 8),
      ...genres.slice(0, 4),
      ...misc.slice(0, 3),
    ]
  }

  return picked.slice(0, 25)
}

function getCanvasNodeKey(node: GraphNode): string {
  if (node.type === 'genre' || node.type === 'tag') {
    return `${node.type}:${node.name.trim().toLowerCase()}`
  }
  if (node.type === 'artist') {
    return `artist:${node.name.trim().toLowerCase()}`
  }
  // Distinct songs by different artists never merge on canvas
  if (node.type === 'recording' && node.artist_name) {
    return `recording:${node.name.trim().toLowerCase()}|${node.artist_name.trim().toLowerCase()}`
  }
  return `${node.type}:${node.id}`
}

export function GraphExplorer() {
  const containerRef = useRef<HTMLDivElement>(null)
  const fgRef = useRef<any>(null)
  const [dimensions, setDimensions] = useState({ width: 800, height: 600 })

  // Core graph state
  const [rawNodes, setRawNodes] = useState<Map<string, ForceNode>>(new Map())
  const [rawEdges, setRawEdges] = useState<Map<string, GraphEdge>>(new Map())
  const [loading, setLoading] = useState(true)

  // Interactive expansion & focus state
  const [expandedNodeIds, setExpandedNodeIds] = useState<Set<string>>(new Set())
  const rootNodeIds = useRef<Set<string>>(new Set())
  const nodeParentMap = useRef<Map<string, Set<string>>>(new Map()) // childId -> Set of parentIds that expanded it

  const [selectedNode, setSelectedNode] = useState<ForceNode | null>(null)
  const [hoveredNode, setHoveredNode] = useState<GraphNode | null>(null)
  const [focusNode, setFocusNode] = useState<GraphNode | null>(null) // When set, hides all other nodes

  // Search & Filter state
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<GraphNode[]>([])
  const [isSearching, setIsSearching] = useState(false)
  const [visibleTypes, setVisibleTypes] = useState<Set<string>>(new Set(ENTITY_TYPES))

  // Six Degrees Path Finder state
  const [showPathFinder, setShowPathFinder] = useState(false)
  const [pathSource, setPathSource] = useState<GraphNode | null>(null)
  const [pathTarget, setPathTarget] = useState<GraphNode | null>(null)
  const [pathResult, setPathResult] = useState<GraphPathResult | null>(null)
  const [searchingPath, setSearchingPath] = useState(false)

  // Measure container dimensions
  useEffect(() => {
    if (!containerRef.current) return
    const updateSize = () => {
      if (containerRef.current) {
        setDimensions({
          width: containerRef.current.clientWidth,
          height: containerRef.current.clientHeight
        })
      }
    }
    updateSize()
    const observer = new ResizeObserver(updateSize)
    observer.observe(containerRef.current)
    return () => observer.disconnect()
  }, [])

  // Load initial macro view: ONLY primary artist names
  const loadOverview = useCallback(async () => {
    setLoading(true)
    setFocusNode(null)
    setSelectedNode(null)
    setPathResult(null)
    setExpandedNodeIds(new Set())
    nodeParentMap.current.clear()

    try {
      const data: GraphData = await window.muze.getGraphOverview()
      const nodeMap = new Map<string, ForceNode>()
      const edgeMap = new Map<string, GraphEdge>()
      const roots = new Set<string>()

      data.nodes.forEach(n => {
        nodeMap.set(n.id, n)
        roots.add(n.id)
      })

      data.edges.forEach(e => {
        const key = `${e.source}->${e.relation}->${e.target}`
        edgeMap.set(key, e)
      })

      rootNodeIds.current = roots
      setRawNodes(nodeMap)
      setRawEdges(edgeMap)
      setLoading(false)

      // Fit view after layout settles
      setTimeout(() => {
        if (fgRef.current) fgRef.current.zoomToFit(600, 60)
      }, 500)
    } catch (err) {
      console.error('Failed to load graph overview:', err)
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadOverview()
  }, [loadOverview])

  // Global search across entities in the library (deduplicated results)
  useEffect(() => {
    if (!searchQuery.trim()) {
      setSearchResults([])
      setIsSearching(false)
      return
    }

    let active = true
    setIsSearching(true)

    const timer = setTimeout(() => {
      window.muze.searchGraphEntities(searchQuery.trim(), 10)
        .then(results => {
          if (active) {
            setSearchResults(results)
            setIsSearching(false)
          }
        })
        .catch(() => {
          if (active) {
            setSearchResults([])
            setIsSearching(false)
          }
        })
    }, 200)

    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [searchQuery])

  // Lookup sets for active Six Degrees path highlighting
  const pathHighlight = useMemo(() => {
    const nodeIds = new Set<string>()
    const edgeKeys = new Set<string>()
    if (pathResult?.found) {
      pathResult.nodes.forEach(n => nodeIds.add(n.id))
      pathResult.edges.forEach(e => {
        edgeKeys.add(`${e.source}|${e.relation}|${e.target}`)
        edgeKeys.add(`${e.target}|${e.relation}|${e.source}`)
      })
    }
    return { nodeIds, edgeKeys }
  }, [pathResult])

  const isHighlightedLink = useCallback((link: any) => {
    if (pathHighlight.edgeKeys.size === 0) return false
    const s = typeof link.source === 'string' ? link.source : link.source?.id
    const t = typeof link.target === 'string' ? link.target : link.target?.id
    return pathHighlight.edgeKeys.has(`${s}|${link.relation}|${t}`)
  }, [pathHighlight.edgeKeys])

  // Filter nodes & links based on visibleTypes (always preserve active Six Degrees path nodes)
  const graphData = useMemo(() => {
    const filteredNodes: ForceNode[] = []
    const allowedNodeIds = new Set<string>()

    rawNodes.forEach(node => {
      if (visibleTypes.has(node.type) || pathHighlight.nodeIds.has(node.id)) {
        // Keep the existing ForceNode reference so d3-force retains positions & velocities smoothly
        filteredNodes.push(node)
        allowedNodeIds.add(node.id)
      }
    })

    const filteredLinks: ForceLink[] = []
    rawEdges.forEach(edge => {
      if (allowedNodeIds.has(edge.source) && allowedNodeIds.has(edge.target)) {
        filteredLinks.push({
          source: edge.source,
          target: edge.target,
          relation: edge.relation,
          confidence: edge.confidence
        })
      }
    })

    return { nodes: filteredNodes, links: filteredLinks }
  }, [rawNodes, rawEdges, visibleTypes, pathHighlight.nodeIds])

  // Configure gentle, damped force fields once the ForceGraph2D instance mounts
  // (never call d3ReheatSimulation at full alpha on every click to avoid erratic jumps)
  useEffect(() => {
    if (loading || !fgRef.current) return

    // 1. Soft repulsive charge with bounded distanceMax so clusters don't blast apart
    fgRef.current.d3Force(
      'charge',
      forceManyBody()
        .strength((node: any) => {
          if (node.type === 'artist') return -240
          if (node.type === 'genre') return -170
          if (node.type === 'release') return -150
          return -110
        })
        .distanceMax(420)
    )

    // 2. Smooth collision bubble around node labels
    fgRef.current.d3Force(
      'collide',
      forceCollide()
        .radius((node: any) => {
          const nameLen = (node.name || '').length
          if (node.type === 'artist') return Math.max(34, Math.min(62, nameLen * 3.0))
          if (node.type === 'genre' || node.type === 'release') return Math.max(26, Math.min(50, nameLen * 2.5))
          return Math.max(20, Math.min(40, nameLen * 2.2))
        })
        .strength(0.65)
        .iterations(2)
    )

    // 3. Gentle centering pull so secluded/unconnected nodes stay neatly in orbit
    fgRef.current.d3Force('x', forceX(0).strength(0.025))
    fgRef.current.d3Force('y', forceY(0).strength(0.025))

    // 4. Balanced link distances & soft link strengths
    const linkForce = fgRef.current.d3Force('link')
    if (linkForce) {
      linkForce
        .distance((link: any) => {
          if (link.relation === 'shares_genre') return 145
          if (link.relation === 'released' || link.relation === 'performed_by' || link.relation === 'featured_artist') return 105
          if (link.relation === 'has_genre' || link.relation === 'appears_on') return 90
          return 80
        })
        .strength((link: any) => (link.relation === 'shares_genre' ? 0.14 : 0.45))
    }
  }, [loading])

  // Count nodes by type currently in view
  const nodeCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    rawNodes.forEach(n => {
      counts[n.type] = (counts[n.type] || 0) + 1
    })
    return counts
  }, [rawNodes])

  // Node Click: Toggle Expand / Contract with anchor stabilization & hierarchical priority
  const handleNodeClick = useCallback(async (node: ForceNode) => {
    setSelectedNode(node)

    // Temporarily anchor the clicked node so force updates never fling it out of view
    const anchorX = node.x
    const anchorY = node.y
    if (anchorX !== undefined && anchorY !== undefined) {
      node.fx = anchorX
      node.fy = anchorY
      setTimeout(() => {
        node.fx = undefined
        node.fy = undefined
      }, 900)
    }

    // CONTRACT if already expanded
    if (expandedNodeIds.has(node.id)) {
      const toRemoveNodeIds = new Set<string>()
      const queue = [node.id]

      while (queue.length > 0) {
        const currentParent = queue.pop()!
        nodeParentMap.current.forEach((parents, childId) => {
          if (parents.has(currentParent)) {
            parents.delete(currentParent)
            // If this child has no remaining parents and is not a root node, remove it
            if (parents.size === 0 && !rootNodeIds.current.has(childId)) {
              toRemoveNodeIds.add(childId)
              queue.push(childId)
            }
          }
        })
      }

      setExpandedNodeIds(prev => {
        const next = new Set(prev)
        next.delete(node.id)
        toRemoveNodeIds.forEach(id => next.delete(id))
        return next
      })

      setRawNodes(prev => {
        const next = new Map(prev)
        toRemoveNodeIds.forEach(id => next.delete(id))
        return next
      })

      setRawEdges(prev => {
        const next = new Map(prev)
        prev.forEach((edge, key) => {
          if (toRemoveNodeIds.has(edge.source) || toRemoveNodeIds.has(edge.target)) {
            next.delete(key)
          }
        })
        return next
      })

      return
    }

    // EXPAND if not expanded
    setExpandedNodeIds(prev => new Set(prev).add(node.id))

    try {
      const neighborData = await window.muze.getGraphNeighborhood(node.id, 1)
      if (neighborData && neighborData.nodes.length > 0) {
        const topCanvasNeighbors = selectPrioritizedNeighbors(node, neighborData.nodes, neighborData.edges)

        // Remapping map: if an incoming node already exists on canvas by (type, LOWER(name)),
        // we reuse that existing node's ID and connect an edge to it instead of creating a duplicate!
        const idRemap = new Map<string, string>()

        setRawNodes(prev => {
          const next = new Map(prev)

          // Index currently displayed nodes by canvas identity key
          const canvasByKey = new Map<string, ForceNode>()
          next.forEach(existing => {
            canvasByKey.set(getCanvasNodeKey(existing), existing)
          })

          const newNeighbors = topCanvasNeighbors.filter(incoming => !canvasByKey.has(getCanvasNodeKey(incoming)))
          let ringIdx = 0
          const ringTotal = Math.max(1, newNeighbors.length)

          topCanvasNeighbors.forEach(incoming => {
            const key = getCanvasNodeKey(incoming)
            const existing = canvasByKey.get(key)

            if (existing) {
              // Node ALREADY exists on canvas! Reuse existing ID & form edge to it
              idRemap.set(incoming.id, existing.id)

              let parents = nodeParentMap.current.get(existing.id)
              if (!parents) {
                parents = new Set()
                nodeParentMap.current.set(existing.id, parents)
              }
              parents.add(node.id)
            } else {
              // Spawn new nodes in an evenly-spaced radial ring around the anchored parent
              idRemap.set(incoming.id, incoming.id)
              const angle = (ringIdx / ringTotal) * 2 * Math.PI
              const dist = 95
              ringIdx++
              const newNode: ForceNode = {
                ...incoming,
                x: (anchorX || 0) + Math.cos(angle) * dist,
                y: (anchorY || 0) + Math.sin(angle) * dist,
                vx: 0,
                vy: 0
              }
              next.set(incoming.id, newNode)
              canvasByKey.set(key, newNode)

              let parents = nodeParentMap.current.get(incoming.id)
              if (!parents) {
                parents = new Set()
                nodeParentMap.current.set(incoming.id, parents)
              }
              parents.add(node.id)
            }
          })

          return next
        })

        // Add edges between node and top canvas neighbors (using remapped IDs)
        setRawEdges(prev => {
          const next = new Map(prev)
          neighborData.edges.forEach(e => {
            const isSourceParent = e.source === node.id
            const isTargetParent = e.target === node.id

            const s = isSourceParent ? node.id : (idRemap.get(e.source) ?? e.source)
            const t = isTargetParent ? node.id : (idRemap.get(e.target) ?? e.target)

            if (s !== t && (idRemap.has(e.source) || isSourceParent) && (idRemap.has(e.target) || isTargetParent)) {
              const edgeKey = `${s}->${e.relation}->${t}`
              next.set(edgeKey, {
                source: s,
                target: t,
                relation: e.relation,
                confidence: e.confidence,
                provider: e.provider
              })
            }
          })
          return next
        })

        // Smoothly pan to the anchored node after expansion settles slightly
        if (fgRef.current && anchorX !== undefined && anchorY !== undefined) {
          fgRef.current.centerAt(anchorX, anchorY, 450)
        }
      }
    } catch (err) {
      console.warn('Failed to expand neighborhood:', err)
    }
  }, [expandedNodeIds])

  // Search Selection: HIDE ALL OTHER NODES and focus strictly on this entity (top 25 on canvas)
  const handleSelectSearchItem = useCallback(async (item: GraphNode) => {
    setFocusNode(item)
    setSelectedNode(item)
    setPathResult(null)
    setSearchQuery('')
    setSearchResults([])

    try {
      const neighborData = await window.muze.getGraphNeighborhood(item.id, 1)
      const focusedNodes = new Map<string, ForceNode>()
      const focusedEdges = new Map<string, GraphEdge>()

      const rootForceNode: ForceNode = { ...item, x: 0, y: 0, fx: 0, fy: 0 }
      focusedNodes.set(item.id, rootForceNode)
      setTimeout(() => {
        rootForceNode.fx = undefined
        rootForceNode.fy = undefined
      }, 1000)
      nodeParentMap.current.clear()

      const topCanvasNodes = selectPrioritizedNeighbors(item, neighborData.nodes, neighborData.edges)

      const idRemap = new Map<string, string>()
      const canvasByKey = new Map<string, ForceNode>()
      canvasByKey.set(getCanvasNodeKey(item), focusedNodes.get(item.id)!)

      const ringTotal = Math.max(1, topCanvasNodes.length)
      topCanvasNodes.forEach((incoming, idx) => {
        const key = getCanvasNodeKey(incoming)
        if (canvasByKey.has(key)) {
          const existing = canvasByKey.get(key)!
          idRemap.set(incoming.id, existing.id)
          nodeParentMap.current.set(existing.id, new Set([item.id]))
        } else {
          idRemap.set(incoming.id, incoming.id)
          const angle = (idx / ringTotal) * 2 * Math.PI
          const dist = 105
          const newNode: ForceNode = {
            ...incoming,
            x: Math.cos(angle) * dist,
            y: Math.sin(angle) * dist
          }
          focusedNodes.set(incoming.id, newNode)
          canvasByKey.set(key, newNode)
          nodeParentMap.current.set(incoming.id, new Set([item.id]))
        }
      })

      neighborData.edges.forEach(e => {
        const isSourceItem = e.source === item.id
        const isTargetItem = e.target === item.id

        const s = isSourceItem ? item.id : (idRemap.get(e.source) ?? e.source)
        const t = isTargetItem ? item.id : (idRemap.get(e.target) ?? e.target)

        if (s !== t && (idRemap.has(e.source) || isSourceItem) && (idRemap.has(e.target) || isTargetItem)) {
          focusedEdges.set(`${s}->${e.relation}->${t}`, {
            source: s,
            target: t,
            relation: e.relation,
            confidence: e.confidence,
            provider: e.provider
          })
        }
      })

      setRawNodes(focusedNodes)
      setRawEdges(focusedEdges)
      setExpandedNodeIds(new Set([item.id]))

      setTimeout(() => {
        if (fgRef.current) {
          fgRef.current.zoomToFit(600, 80)
        }
      }, 350)
    } catch (err) {
      console.error('Failed to focus on searched entity:', err)
    }
  }, [])

  // Clear focus mode and restore initial artist galaxy
  const handleClearFocus = useCallback(() => {
    loadOverview()
  }, [loadOverview])

  // Six Degrees of Music: trace shortest path and display it cleanly on canvas
  const handleFindPath = useCallback(async (src?: GraphNode | null, tgt?: GraphNode | null) => {
    const from = src ?? pathSource
    const to = tgt ?? pathTarget
    if (!from || !to) return

    setSearchingPath(true)
    try {
      const result = await window.muze.findGraphPath(from.id, to.id)
      setPathResult(result)
      if (result.found && result.nodes.length > 0) {
        setFocusNode(null)
        setSelectedNode(null)
        setExpandedNodeIds(new Set())
        nodeParentMap.current.clear()

        const pathNodesMap = new Map<string, ForceNode>()
        const pathEdgesMap = new Map<string, GraphEdge>()
        const len = result.nodes.length

        result.nodes.forEach((n, idx) => {
          pathNodesMap.set(n.id, {
            ...n,
            x: (idx - (len - 1) / 2) * 150,
            y: (idx % 2 === 0 ? -1 : 1) * 35
          })
        })

        result.edges.forEach(e => {
          pathEdgesMap.set(`${e.source}->${e.relation}->${e.target}`, e)
        })

        setRawNodes(pathNodesMap)
        setRawEdges(pathEdgesMap)

        setTimeout(() => {
          if (fgRef.current) fgRef.current.zoomToFit(600, 90)
        }, 300)
      }
    } catch (err) {
      console.error('Failed to trace graph path:', err)
    } finally {
      setSearchingPath(false)
    }
  }, [pathSource, pathTarget])

  // Auto-run Six Degrees search once both endpoints are picked
  useEffect(() => {
    if (showPathFinder && pathSource && pathTarget) {
      void handleFindPath(pathSource, pathTarget)
    }
  }, [showPathFinder, pathSource, pathTarget, handleFindPath])

  // Custom node rendering canvas object
  const nodeCanvasObject = useCallback((node: any, ctx: CanvasRenderingContext2D, globalScale: number) => {
    const isSelected = selectedNode?.id === node.id
    const isHovered = hoveredNode?.id === node.id
    const isExpanded = expandedNodeIds.has(node.id)
    const isFocusRoot = focusNode?.id === node.id
    const isPathNode = pathHighlight.nodeIds.has(node.id)
    const color = ENTITY_COLORS[node.type] || '#888'

    let size = 4
    if (node.type === 'artist') size = 7.5
    else if (node.type === 'genre') size = 6
    else if (node.type === 'release') size = 5.2
    else if (node.type === 'recording') size = 4.5
    else if (node.type === 'user') size = 6

    if (isFocusRoot || isPathNode) size = Math.max(size, 8.5)
    if (isHovered) size += 1.5

    // Circle body
    ctx.beginPath()
    ctx.arc(node.x, node.y, size, 0, 2 * Math.PI, false)
    ctx.fillStyle = color
    ctx.fill()

    // Path highlight ring
    if (isPathNode && !isSelected && !isHovered) {
      ctx.beginPath()
      ctx.arc(node.x, node.y, size + 3.5, 0, 2 * Math.PI, false)
      ctx.strokeStyle = 'rgba(245, 185, 66, 0.9)'
      ctx.lineWidth = 2
      ctx.stroke()
    }

    // Outer glow on hover, selection, or focus
    if (isSelected || isFocusRoot || isHovered) {
      ctx.beginPath()
      ctx.arc(node.x, node.y, size + 4, 0, 2 * Math.PI, false)
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 1.8
      ctx.stroke()
    }

    // Expanded indicator (dashed ring indicating it can be clicked to contract)
    if (isExpanded) {
      ctx.beginPath()
      ctx.arc(node.x, node.y, size + 3, 0, 2 * Math.PI, false)
      ctx.strokeStyle = color
      ctx.lineWidth = 1.2
      ctx.setLineDash([2, 2])
      ctx.stroke()
      ctx.setLineDash([])
    }

    // Determine label visibility
    const isDense = graphData.nodes.length > 40
    const showLabel =
      isHovered ||
      isSelected ||
      isFocusRoot ||
      isExpanded ||
      isPathNode ||
      (!isDense && globalScale > 0.5) ||
      (isDense && globalScale > 0.85)

    if (showLabel) {
      const rawName = node.name || node.id
      const label = rawName.length > 22 && !isHovered && !isSelected ? rawName.slice(0, 20) + '…' : rawName
      const fontSize = isSelected || isFocusRoot || isPathNode ? 11 : 9.5

      ctx.font = `${node.type === 'artist' ? '600 ' : '500 '}${fontSize}px 'DM Sans', sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'top'

      // Soft readable background pill for text
      const textWidth = ctx.measureText(label).width
      const padX = 4
      const padY = 2
      ctx.fillStyle = isSelected || isFocusRoot ? 'rgba(0, 0, 0, 0.9)' : 'rgba(14, 14, 14, 0.82)'
      ctx.fillRect(node.x - textWidth / 2 - padX, node.y + size + 3, textWidth + padX * 2, fontSize + padY * 2)

      ctx.fillStyle = isSelected || isFocusRoot || isHovered || isPathNode ? '#ffffff' : 'rgba(235, 235, 235, 0.9)'
      ctx.fillText(label, node.x, node.y + size + 3 + padY)
    }
  }, [selectedNode, hoveredNode, expandedNodeIds, focusNode, pathHighlight.nodeIds, graphData.nodes.length])

  const toggleType = (type: string) => {
    setVisibleTypes(prev => {
      const next = new Set(prev)
      if (next.has(type)) {
        if (next.size > 1) next.delete(type)
      } else {
        next.add(type)
      }
      return next
    })
  }

  const resetFilters = () => setVisibleTypes(new Set(ENTITY_TYPES))

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        background: 'var(--bg-base)',
        display: 'flex'
      }}
    >
      {/* Top Controls: Search Bar & Filters */}
      <div style={{
        position: 'absolute',
        top: 16,
        left: 20,
        zIndex: 10,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        maxWidth: 620
      }}>
        {/* Search Bar + Six Degrees Toggle */}
        <div style={{ position: 'relative', zIndex: 35, display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ position: 'relative', width: 320 }}>
            <input
              type="text"
              placeholder="Search artists, tracks, genres…"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              style={{
                width: '100%',
                padding: '8px 12px 8px 32px',
                fontSize: 13,
                borderRadius: 'var(--radius-md)',
                background: 'rgba(20, 20, 20, 0.92)',
                backdropFilter: 'blur(12px)',
                border: '1px solid var(--border-mid)',
                color: 'var(--text-primary)',
                boxShadow: '0 4px 16px rgba(0,0,0,0.4)'
              }}
            />
            <span style={{
              position: 'absolute',
              left: 10,
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'var(--text-tertiary)',
              fontSize: 13,
              pointerEvents: 'none'
            }}>
              {isSearching ? '⏳' : '🔍'}
            </span>

            {/* Autocomplete Dropdown */}
            {searchResults.length > 0 && (
              <div style={{
                position: 'absolute',
                top: '100%',
                left: 0,
                right: 0,
                marginTop: 4,
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-mid)',
                borderRadius: 'var(--radius-md)',
                boxShadow: '0 8px 28px rgba(0,0,0,0.7)',
                overflow: 'hidden',
                zIndex: 35,
                maxHeight: 300,
                overflowY: 'auto'
              }}>
                <div style={{ padding: '6px 12px', fontSize: 10, textTransform: 'uppercase', color: 'var(--text-tertiary)', letterSpacing: '0.08em', borderBottom: '1px solid var(--border)' }}>
                  Select to isolate & explore:
                </div>
                {searchResults.map(result => (
                  <button
                    key={result.id}
                    onClick={() => handleSelectSearchItem(result)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      width: '100%',
                      padding: '8px 12px',
                      textAlign: 'left',
                      background: 'none',
                      border: 'none',
                      cursor: 'pointer',
                      borderBottom: '1px solid var(--border)'
                    }}
                    onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-elevated)')}
                    onMouseLeave={e => (e.currentTarget.style.background = 'none')}
                  >
                    <span style={{
                      width: 7,
                      height: 7,
                      borderRadius: '50%',
                      backgroundColor: ENTITY_COLORS[result.type] || '#888',
                      flexShrink: 0
                    }} />
                    <span style={{ flex: 1, fontSize: 13, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {result.name}
                      {result.artist_name && (
                        <span style={{ fontSize: 11, color: 'var(--text-tertiary)', marginLeft: 6 }}>
                          — {result.artist_name}
                        </span>
                      )}
                    </span>
                    <span style={{ fontSize: 10, color: 'var(--text-tertiary)', textTransform: 'capitalize' }}>
                      {result.type}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            onClick={() => {
              setShowPathFinder(prev => {
                const next = !prev
                if (next && !pathSource && (selectedNode || focusNode)) {
                  setPathSource(selectedNode ?? focusNode)
                }
                return next
              })
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '8px 12px',
              fontSize: 12,
              fontWeight: 600,
              borderRadius: 'var(--radius-md)',
              background: showPathFinder ? 'rgba(200, 169, 110, 0.2)' : 'rgba(20, 20, 20, 0.92)',
              backdropFilter: 'blur(12px)',
              border: showPathFinder ? '1px solid var(--accent)' : '1px solid var(--border-mid)',
              color: showPathFinder ? 'var(--accent)' : 'var(--text-primary)',
              boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
            title="Find shortest connection path between any two artists, tracks, or genres"
          >
            <span>🔀</span>
            <span>6 Degrees</span>
          </button>
        </div>

        {/* Six Degrees of Music Path Finder Panel */}
        {showPathFinder && (
          <SixDegreesPanel
            sourceNode={pathSource}
            targetNode={pathTarget}
            onChangeSource={(node) => {
              setPathSource(node)
              if (!node) setPathResult(null)
            }}
            onChangeTarget={(node) => {
              setPathTarget(node)
              if (!node) setPathResult(null)
            }}
            onSwap={() => {
              setPathSource(pathTarget)
              setPathTarget(pathSource)
            }}
            pathResult={pathResult}
            searchingPath={searchingPath}
            onFindPath={() => void handleFindPath()}
            onClearPath={() => {
              setPathSource(null)
              setPathTarget(null)
              setPathResult(null)
              void loadOverview()
            }}
            onSelectStepNode={(step) => {
              const canvasNode = rawNodes.get(step.id) ?? step
              setSelectedNode(canvasNode)
              if (fgRef.current && (canvasNode as ForceNode).x !== undefined && (canvasNode as ForceNode).y !== undefined) {
                fgRef.current.centerAt((canvasNode as ForceNode).x, (canvasNode as ForceNode).y, 500)
              }
            }}
            onClosePanel={() => {
              setShowPathFinder(false)
              if (pathResult?.found) void loadOverview()
            }}
          />
        )}

        {/* Focused Mode Banner when an item is selected via search */}
        <div style={{ position: 'relative', zIndex: 10 }}>
        {focusNode ? (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '8px 14px',
            background: 'rgba(200, 169, 110, 0.15)',
            backdropFilter: 'blur(12px)',
            border: '1px solid var(--accent)',
            borderRadius: 'var(--radius-md)',
            boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
            color: 'var(--text-primary)'
          }}>
            <span style={{ fontSize: 12, fontWeight: 600 }}>
              Focused on <span style={{ color: 'var(--accent)' }}>{focusNode.name}</span> ({focusNode.type})
            </span>
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>· Other nodes hidden</span>
            <button
              onClick={handleClearFocus}
              style={{
                marginLeft: 'auto',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '3px 8px',
                borderRadius: 999,
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-mid)',
                fontSize: 11,
                fontWeight: 600,
                color: 'var(--text-primary)',
                cursor: 'pointer'
              }}
            >
              ✕ Show All Artists
            </button>
          </div>
        ) : (
          /* Type filter chips */
          <GraphFilters
            visibleTypes={visibleTypes}
            onToggleType={toggleType}
            onReset={resetFilters}
            nodeCounts={nodeCounts}
          />
        )}
        </div>
      </div>

      {/* Floating Instructions & Zoom Controls */}
      <div style={{
        position: 'absolute',
        bottom: 20,
        left: 20,
        zIndex: 10,
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '6px 14px',
        background: 'rgba(20, 20, 20, 0.85)',
        backdropFilter: 'blur(8px)',
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-sm)',
        fontSize: 11,
        color: 'var(--text-tertiary)'
      }}>
        <span>💡 Drill down: Artist → Albums & Performers → Tracks → Genres · Click to expand / contract</span>
        <button
          onClick={() => {
            if (fgRef.current) fgRef.current.zoomToFit(600, 60)
          }}
          style={{
            color: 'var(--accent)',
            fontSize: 11,
            fontWeight: 600,
            cursor: 'pointer'
          }}
        >
          [Fit View]
        </button>
      </div>

      {/* Force Graph Canvas */}
      <div style={{ flex: 1, height: '100%', position: 'relative' }}>
        {loading ? (
          <div style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexDirection: 'column',
            gap: 12,
            color: 'var(--text-secondary)'
          }}>
            <div style={{
              width: 30,
              height: 30,
              border: '2px solid var(--border-mid)',
              borderTopColor: 'var(--accent)',
              borderRadius: '50%',
              animation: 'spin 0.8s linear infinite'
            }} />
            <span style={{ fontSize: 13 }}>Initializing artist galaxy…</span>
          </div>
        ) : graphData.nodes.length === 0 ? (
          <div style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexDirection: 'column',
            gap: 8,
            color: 'var(--text-secondary)',
            padding: 30,
            textAlign: 'center'
          }}>
            <p style={{ fontSize: 16, fontWeight: 600 }}>No artists found in the knowledge graph.</p>
            <p style={{ fontSize: 13, color: 'var(--text-tertiary)', maxWidth: 400 }}>
              Scan your music folder from settings to build the local knowledge graph.
            </p>
          </div>
        ) : (
          <ForceGraph2D
            ref={fgRef}
            width={dimensions.width - (selectedNode ? 320 : 0)}
            height={dimensions.height}
            graphData={graphData}
            nodeId="id"
            nodeLabel={(node: any) => {
              if (expandedNodeIds.has(node.id)) return `${node.name} (${node.type})`
              if (node.type === 'artist') return `${node.name}`
              if (node.type === 'release') return `${node.name} (album)`
              if (node.type === 'recording') return `${node.name} (track)`
              return `${node.name} (${node.type})`
            }}
            nodeCanvasObject={nodeCanvasObject}
            linkColor={(link: any) => isHighlightedLink(link) ? '#f5b942' : (RELATION_COLORS[link.relation] || 'rgba(255, 255, 255, 0.15)')}
            linkWidth={(link: any) => isHighlightedLink(link) ? 3 : (link.relation === 'shares_genre' ? 0.8 : 1.2)}
            linkLabel={(link: any) => link.relation.replace(/_/g, ' ')}
            linkDirectionalParticles={(link: any) => isHighlightedLink(link) ? 3 : (link.relation === 'shares_genre' ? 0 : 1)}
            linkDirectionalParticleWidth={1.5}
            linkDirectionalParticleSpeed={0.004}
            linkDirectionalParticleColor={() => 'var(--accent)'}
            onNodeClick={handleNodeClick}
            onNodeHover={(node: any) => setHoveredNode(node || null)}
            backgroundColor="#0a0a0a"
            cooldownTicks={75}
            d3AlphaDecay={0.05}
            d3VelocityDecay={0.6}
          />
        )}
      </div>

      {/* Node Detail Sidebar */}
      {selectedNode && (
        <GraphSidebar
          node={selectedNode}
          onClose={() => setSelectedNode(null)}
          onStartPathFrom={(source) => {
            setShowPathFinder(true)
            setPathSource(source)
            setPathResult(null)
          }}
          onNavigate={(targetNode) => {
            // Find existing node on canvas by ID or canvas identity key
            const targetKey = getCanvasNodeKey(targetNode)
            let existing: ForceNode | undefined = rawNodes.get(targetNode.id)
            if (!existing) {
              for (const n of rawNodes.values()) {
                if (getCanvasNodeKey(n) === targetKey) {
                  existing = n
                  break
                }
              }
            }

            if (existing) {
              setSelectedNode(existing)
              if (fgRef.current && existing.x !== undefined && existing.y !== undefined) {
                fgRef.current.centerAt(existing.x, existing.y, 600)
              }
            } else {
              // Bring this specific node onto the canvas near selectedNode
              const angle = Math.random() * 2 * Math.PI
              const dist = 70
              const newNode: ForceNode = {
                ...targetNode,
                x: (selectedNode.x || 0) + Math.cos(angle) * dist,
                y: (selectedNode.y || 0) + Math.sin(angle) * dist
              }

              setRawNodes(prev => new Map(prev).set(newNode.id, newNode))
              setRawEdges(prev => {
                const next = new Map(prev)
                const key = `${selectedNode.id}->related->${newNode.id}`
                next.set(key, {
                  source: selectedNode.id,
                  target: newNode.id,
                  relation: 'related',
                  confidence: 1,
                  provider: 'muze'
                })
                return next
              })

              setSelectedNode(newNode)
              setTimeout(() => {
                if (fgRef.current && newNode.x !== undefined && newNode.y !== undefined) {
                  fgRef.current.centerAt(newNode.x, newNode.y, 600)
                }
              }, 150)
            }
          }}
        />
      )}
    </div>
  )
}
