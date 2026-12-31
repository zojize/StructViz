import type { ArrowStyle, FieldDirection, ValueDisplayHint } from '~/language-support/contract/display'
import type { Loc, ValuesLens } from '~/language-support/contract/values'
import { computed } from 'vue'

export interface PointerEdge {
  /** Owner root's loc (the card the arrow leaves from). */
  from: Loc
  /** The pointer leaf's own loc (field-aligned arrow stem, hover identity). */
  fromField: Loc
  fieldName: string
  /** Target ROOT loc for connected edges; the raw target loc when dangling. */
  to: Loc
  /** Precise destination row inside an array card. */
  toField?: Loc
  direction: FieldDirection
  color?: string
  style?: ArrowStyle
  fallbackStyle?: ArrowStyle
}

type DanglingEdge = PointerEdge

interface GraphNode {
  loc: Loc
  displayHint?: ValueDisplayHint
  inEdges: PointerEdge[]
  outEdges: PointerEdge[]
}

export interface TreeInfo {
  root: Loc
  nodes: Set<string> // loc keys
  edges: PointerEdge[] // tree edges (non-cycle)
  cycleEdges: PointerEdge[] // back-edges (loops)
}

interface PointerGraph {
  /** Struct-typed root nodes by `loc.key` (design §3: identity = Loc.key). */
  nodes: Map<string, GraphNode>
  trees: TreeInfo[]
  standalone: Set<string>
  danglingEdges: DanglingEdge[]
  /**
   * Non-tree pointer edges: primitive pointer variables and struct fields
   *  whose target isn't itself a struct. These are rendered as additional
   *  arrows but don't participate in tree placement.
   */
  extraEdges: PointerEdge[]
  /** Dangling variants of extraEdges — rendered with the dangling stub. */
  extraDanglingEdges: DanglingEdge[]
}

/**
 * Analyze the values lens's live pointer edges to build a pointer graph,
 * detect tree structures, and identify parent-child relationships.
 *
 * Works with any producer: identity is `Loc.key` end to end, so byte
 * producers (keys = hex addresses) and addressless object producers
 * participate identically.
 */
export function usePointerGraph(getLens: () => ValuesLens | null) {
  return computed((): PointerGraph => {
    const lens = getLens()

    const nodes = new Map<string, GraphNode>()
    const danglingEdges: DanglingEdge[] = []
    const extraEdges: PointerEdge[] = []
    const extraDanglingEdges: DanglingEdge[] = []

    // MIPS (or any producer without a values lens) has no graph.
    if (!lens)
      return { nodes, trees: [], standalone: new Set(), danglingEdges, extraEdges, extraDanglingEdges }

    // Step 1: struct-typed roots become graph nodes. roots() self-taps the
    // adapter version, so the computed re-runs each step.
    for (const root of lens.roots()) {
      if (root.kind === 'struct') {
        nodes.set(root.loc.key, {
          loc: root.loc,
          displayHint: root.displayHint,
          inEdges: [],
          outEdges: [],
        })
      }
    }

    // Step 2: classify every live pointer edge (pointers() self-taps version).
    // Struct→struct edges drive the tree layout and carry the field's arrow
    // hint; a pointer whose OWNER is a struct node but whose target is freed
    // becomes a (styled) dangling edge; everything else — primitive pointer
    // variables, pointers to non-struct allocations — is an "extra" dynamic
    // edge. NULL pointers never reach here (pointers() excludes them). This
    // replaces the old struct-field scan + the whole-arena extra-pointer walk.
    for (const e of lens.pointers()) {
      const from = e.from
      const ownerLoc = from.root.loc
      const fromField = from.loc
      const fieldName = from.label
      const hint = from.hint
      const ownerIsStruct = from.root.kind === 'struct' && nodes.has(ownerLoc.key)
      const targetRoot = from.pointer?.targetRoot ?? null

      if (e.dangling || !targetRoot) {
        // Freed / absent target (raw is non-null; NULL is excluded above).
        if (ownerIsStruct) {
          danglingEdges.push({
            from: ownerLoc,
            fromField,
            fieldName,
            to: e.to,
            direction: hint?.direction ?? 'right',
            color: hint?.color,
            style: hint?.style,
            fallbackStyle: hint?.fallbackStyle,
          })
        }
        else {
          extraDanglingEdges.push({ from: ownerLoc, fromField, fieldName, to: e.to, direction: 'dynamic' })
        }
        continue
      }

      const targetLoc = targetRoot.loc
      const targetIsStruct = targetRoot.kind === 'struct' && nodes.has(targetLoc.key)

      if (ownerIsStruct && targetIsStruct) {
        const edge: PointerEdge = {
          from: ownerLoc,
          fromField,
          fieldName,
          to: targetLoc,
          direction: hint?.direction ?? 'right',
          color: hint?.color,
          style: hint?.style,
          fallbackStyle: hint?.fallbackStyle,
        }
        nodes.get(ownerLoc.key)!.outEdges.push(edge)
        nodes.get(targetLoc.key)!.inEdges.push(edge)
        continue
      }

      // Self-pointer (a scalar whose pointer holds its own address) — no loop
      // arrow, matching the old whole-arena walk.
      if (targetLoc.key === ownerLoc.key && from.loc.key === ownerLoc.key)
        continue

      const toField = targetRoot.kind === 'array' && !targetRoot.layout && e.to.address !== null ? e.to : undefined
      extraEdges.push({ from: ownerLoc, fromField, fieldName, to: targetLoc, toField, direction: 'dynamic' })
    }

    // Step 3: Detect trees via in-degree analysis + DFS
    const trees: TreeInfo[] = []
    const claimed = new Set<string>() // loc keys claimed by a tree

    // Find roots: nodes with in-degree 0 from forward edges (right/dynamic).
    // Left-direction edges are back-links (e.g. prev pointers in doubly linked lists)
    // and don't count toward tree structure — they're just rendered as arrows.
    const roots: string[] = []
    for (const [key, node] of nodes) {
      const forwardInDegree = node.inEdges.filter(e => e.direction !== 'left').length
      if (forwardInDegree === 0)
        roots.push(key)
    }

    // If no natural roots found (fully cyclic structures), pick the node with the
    // lowest forward in-degree from each connected component as an arbitrary root.
    if (roots.length === 0 && nodes.size > 0) {
      const visited = new Set<string>()
      for (const [key] of nodes) {
        if (visited.has(key))
          continue
        // BFS to find connected component
        const component: string[] = []
        const queue = [key]
        for (let qi = 0; qi < queue.length; qi++) {
          const cur = queue[qi]
          if (visited.has(cur))
            continue
          visited.add(cur)
          component.push(cur)
          const node = nodes.get(cur)
          if (node) {
            for (const e of node.outEdges) {
              if (!visited.has(e.to.key))
                queue.push(e.to.key)
            }
            for (const e of node.inEdges) {
              if (!visited.has(e.from.key))
                queue.push(e.from.key)
            }
          }
        }
        // Pick the node with lowest forward in-degree as root
        let bestKey = component[0]
        let bestDeg = Infinity
        for (const k of component) {
          const deg = nodes.get(k)!.inEdges.filter(e => e.direction !== 'left').length
          if (deg < bestDeg) {
            bestDeg = deg
            bestKey = k
          }
        }
        roots.push(bestKey)
      }
    }

    // Sort roots by tree size (descending) for stable ordering
    // Estimate size by counting reachable nodes
    const reachableCounts = new Map<string, number>()
    for (const root of roots) {
      let count = 0
      const visited = new Set<string>()
      const stack = [root]
      while (stack.length > 0) {
        const key = stack.pop()!
        if (visited.has(key))
          continue
        visited.add(key)
        count++
        const node = nodes.get(key)
        if (node) {
          for (const edge of node.outEdges) {
            if (!visited.has(edge.to.key))
              stack.push(edge.to.key)
          }
        }
      }
      reachableCounts.set(root, count)
    }
    roots.sort((a, b) => (reachableCounts.get(b) ?? 0) - (reachableCounts.get(a) ?? 0))

    for (const root of roots) {
      if (claimed.has(root))
        continue

      const treeNodes = new Set<string>()
      const treeEdges: PointerEdge[] = []
      const cycleEdges: PointerEdge[] = []
      let isValidTree = true

      // DFS with path tracking for cycle detection
      const dfsPath = new Set<string>()
      const visited = new Set<string>()

      function dfs(key: string) {
        if (dfsPath.has(key))
          return // cycle — handled at the edge level
        if (visited.has(key))
          return
        if (claimed.has(key)) {
          // Already claimed by another tree — this is a shared node
          isValidTree = false
          return
        }

        visited.add(key)
        dfsPath.add(key)
        treeNodes.add(key)

        const node = nodes.get(key)
        if (node) {
          for (const edge of node.outEdges) {
            // Left-direction edges are back-links (e.g. prev pointers) — skip
            // during DFS traversal but include as regular tree edges for rendering.
            if (edge.direction === 'left') {
              treeEdges.push(edge)
              continue
            }

            if (dfsPath.has(edge.to.key)) {
              cycleEdges.push(edge)
            }
            else if (claimed.has(edge.to.key)) {
              // Shared node: skip but don't mark invalid
            }
            else if (visited.has(edge.to.key)) {
              isValidTree = false
            }
            else {
              treeEdges.push(edge)
              dfs(edge.to.key)
            }
          }
        }

        dfsPath.delete(key)
      }

      dfs(root)

      // Validate: every non-root in this tree should have exactly 1 tree in-edge
      // (cycle back-edges don't count — they're already separated into cycleEdges)
      const cycleTargets = new Set(cycleEdges.map(e => `${e.from.key}->${e.to.key}`))
      if (isValidTree && treeNodes.size > 1) {
        for (const key of treeNodes) {
          if (key === root)
            continue
          const node = nodes.get(key)
          if (!node)
            continue
          const forwardInEdgesFromTree = node.inEdges.filter(
            e => treeNodes.has(e.from.key) && e.direction !== 'left' && !cycleTargets.has(`${e.from.key}->${e.to.key}`),
          )
          if (forwardInEdgesFromTree.length !== 1) {
            isValidTree = false
            break
          }
        }
      }

      if (isValidTree && treeNodes.size >= 1) {
        trees.push({
          root: nodes.get(root)!.loc,
          nodes: treeNodes,
          edges: treeEdges,
          cycleEdges,
        })
        for (const key of treeNodes)
          claimed.add(key)
      }
    }

    // Step 4: Standalone nodes — not part of any tree
    const standalone = new Set<string>()
    for (const key of nodes.keys()) {
      if (!claimed.has(key))
        standalone.add(key)
    }

    // Tree layout is only an optimization. Shared targets, disconnected cycles,
    // and rejected trees must retain every reference in the rendered graph.
    const rendered = new Set(trees.flatMap(tree => [...tree.edges, ...tree.cycleEdges].map(edge => edge.fromField.key)))
    for (const node of nodes.values()) {
      for (const edge of node.outEdges) {
        if (!rendered.has(edge.fromField.key))
          extraEdges.push({ ...edge, direction: 'dynamic' })
      }
    }

    return { nodes, trees, standalone, danglingEdges, extraEdges, extraDanglingEdges }
  })
}
