export const EPOCH_MODEL = "lineage-steps-v1"
export const STRUCTURAL_DEPTH_MODEL = "accepted-rests-on-longest-path-v1"

const STRUCTURAL_RELATIONS = new Set(["DERIVED_FROM", "DEPENDS_ON", "INSTANCE_OF"])

export interface EpochNodeInput {
  id: string
  /** Only an accepted entry stands at either end of a lineage line. Absent reads as accepted. */
  status?: string | null
}

export interface EpochEdgeInput {
  fromEntryId: string
  toEntryId: string
  edgeType: string
  status?: string | null
}

export interface EpochRange {
  /** Where the lines beneath it put the entry: its steps over the longest chain on the map. */
  min: number
  /** The newest it could sit and still leave room for everything derived from it. */
  max: number
  /** False means the entry sits in a DERIVED_FROM cycle: the lines contradict each other. */
  consistent: boolean
}

export interface EpochBasis {
  method: typeof EPOCH_MODEL
  /** The longest chain of accepted DERIVED_FROM steps beneath the entry. Null when unplaced. */
  steps: number | null
  /** The longest such chain anywhere on the map, the scale epoch is read against. */
  longest: number
  /** The longest chain of entries derived, step by step, from this one. Null when unplaced. */
  above: number | null
  /** Accepted DERIVED_FROM lines touching the entry, at either end. */
  derivedFromEdges: number
  cycle: boolean
}

export interface GraphEpochMetric {
  /** Where the entry falls in the drawn lineage, 0 to 1. Null means no lineage line touches it. */
  epoch: number | null
  epochRange: EpochRange | null
  epochConfidence: "lineage" | "unknown"
  epochBasis: EpochBasis
  /** The former mixed-edge epoch, retained under its honest name. */
  structuralDepth: number | null
  structuralCycle: boolean
}

export interface GraphEpochResult {
  byId: Map<string, GraphEpochMetric>
  epochCycles: string[][]
  structuralCycles: string[][]
}

interface Condensation {
  components: string[][]
  componentOf: Map<string, number>
  out: Array<Set<number>>
  incoming: Array<Set<number>>
  topo: number[]
  cyclic: boolean[]
}

const round2 = (n: number) => Math.round(n * 100) / 100

function accepted(edge: EpochEdgeInput) {
  return edge.status == null || edge.status === "ACCEPTED"
}

function condensation(nodeIds: readonly string[], edges: readonly EpochEdgeInput[]): Condensation {
  const ids = new Set(nodeIds)
  const adjacency = new Map<string, string[]>(nodeIds.map(id => [id, []]))
  for (const edge of edges) {
    if (!ids.has(edge.fromEntryId) || !ids.has(edge.toEntryId)) continue
    adjacency.get(edge.fromEntryId)!.push(edge.toEntryId)
  }

  let nextIndex = 0
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const components: string[][] = []

  const visit = (id: string) => {
    index.set(id, nextIndex)
    low.set(id, nextIndex++)
    stack.push(id)
    onStack.add(id)
    for (const to of adjacency.get(id) ?? []) {
      if (!index.has(to)) {
        visit(to)
        low.set(id, Math.min(low.get(id)!, low.get(to)!))
      } else if (onStack.has(to)) {
        low.set(id, Math.min(low.get(id)!, index.get(to)!))
      }
    }
    if (low.get(id) !== index.get(id)) return
    const component: string[] = []
    let member: string
    do {
      member = stack.pop()!
      onStack.delete(member)
      component.push(member)
    } while (member !== id)
    components.push(component)
  }

  for (const id of nodeIds) if (!index.has(id)) visit(id)

  const componentOf = new Map<string, number>()
  components.forEach((members, i) => members.forEach(id => componentOf.set(id, i)))
  const out = components.map(() => new Set<number>())
  const incoming = components.map(() => new Set<number>())
  const cyclic = components.map(members => members.length > 1)
  for (const edge of edges) {
    const from = componentOf.get(edge.fromEntryId), to = componentOf.get(edge.toEntryId)
    if (from == null || to == null) continue
    if (from === to) {
      if (edge.fromEntryId === edge.toEntryId) cyclic[from] = true
      continue
    }
    out[from].add(to)
    incoming[to].add(from)
  }

  const indegree = incoming.map(parents => parents.size)
  const queue = indegree.map((n, i) => n === 0 ? i : -1).filter(i => i >= 0)
  const topo: number[] = []
  for (let i = 0; i < queue.length; i++) {
    const component = queue[i]
    topo.push(component)
    for (const to of out[component]) {
      indegree[to]--
      if (indegree[to] === 0) queue.push(to)
    }
  }

  return { components, componentOf, out, incoming, topo, cyclic }
}

/**
 * Calculate two deliberately separate coordinates:
 *
 * - epoch: where an entry falls in the lineage players have drawn. A line is an accepted
 *   DERIVED_FROM claim between two accepted entries (`X DERIVED_FROM Y`: Y came first, Law 7).
 *   An entry's steps are the longest chain of such lines beneath it, down to an entry derived
 *   from nothing on the map; its epoch is those steps over the longest chain on the whole map.
 *   An entry no line touches is unplaced (null). Cycles are collapsed, their members share one
 *   value, and they are returned explicitly as evidence defects.
 * - structuralDepth: the old longest-path coordinate over the three "rests-on" relations.
 *
 * 2026-10-14 (keeper): epoch is derived, never authored. The Law 6 trailer's `epoch: 0.NN` is no
 * longer read here: positions drift as lineage is drawn or contested, and an argument about where
 * an entry sits is an argument about its lines, not about a number. DEPENDS_ON is present tense
 * (the Law 8b removal test) and INSTANCE_OF, SERVES and CONTAINS are not about time, so none of
 * them places an entry in time.
 */
export function deriveGraphEpochs(
  nodes: readonly EpochNodeInput[],
  allEdges: readonly EpochEdgeInput[],
): GraphEpochResult {
  const nodeIds = nodes.map(node => node.id)
  const acceptedEdges = allEdges.filter(accepted)
  const structuralEdges = acceptedEdges.filter(edge => STRUCTURAL_RELATIONS.has(edge.edgeType))

  const acceptedIds = nodes.filter(node => node.status == null || node.status === "ACCEPTED").map(node => node.id)
  const acceptedIdSet = new Set(acceptedIds)
  const lines = acceptedEdges.filter(edge => edge.edgeType === "DERIVED_FROM"
    && acceptedIdSet.has(edge.fromEntryId) && acceptedIdSet.has(edge.toEntryId))
  const linesTouching = new Map<string, number>()
  for (const line of lines) {
    linesTouching.set(line.fromEntryId, (linesTouching.get(line.fromEntryId) ?? 0) + 1)
    if (line.toEntryId !== line.fromEntryId) linesTouching.set(line.toEntryId, (linesTouching.get(line.toEntryId) ?? 0) + 1)
  }

  // Lines run from the derived entry to its source, so the topological order runs newest first.
  // Older components first gives each component its longest chain beneath; newer first gives the
  // longest chain built on top of it.
  const lineage = condensation(acceptedIds, lines)
  const steps = lineage.components.map(() => 0)
  for (const component of [...lineage.topo].reverse()) {
    for (const older of lineage.out[component]) {
      steps[component] = Math.max(steps[component], 1 + steps[older])
    }
  }
  const above = lineage.components.map(() => 0)
  for (const component of lineage.topo) {
    for (const older of lineage.out[component]) {
      above[older] = Math.max(above[older], 1 + above[component])
    }
  }
  let longest = 0
  steps.forEach(n => { longest = Math.max(longest, n) })
  // A chain through any component is at most the longest, so steps + above <= longest and the
  // range never inverts. With no chain at all (only cycles), every placed entry sits at 0.
  const scale = (n: number) => longest ? round2(n / longest) : 0

  const structural = condensation(nodeIds, structuralEdges)
  const structuralTouched = new Set<string>()
  for (const edge of structuralEdges) {
    structuralTouched.add(edge.fromEntryId)
    structuralTouched.add(edge.toEntryId)
  }
  const structuralDepth = structural.components.map(() => 0)
  for (const component of [...structural.topo].reverse()) {
    for (const below of structural.out[component]) {
      structuralDepth[component] = Math.max(structuralDepth[component], 1 + structuralDepth[below])
    }
  }
  let maxStructuralDepth = 0
  structuralDepth.forEach(depth => { maxStructuralDepth = Math.max(maxStructuralDepth, depth) })

  const byId = new Map<string, GraphEpochMetric>()
  for (const node of nodes) {
    const component = linesTouching.has(node.id) ? lineage.componentOf.get(node.id)! : null
    const cycle = component != null && lineage.cyclic[component]
    const structuralComponent = structural.componentOf.get(node.id)!
    const structuralValue = structuralTouched.has(node.id)
      ? (maxStructuralDepth ? round2(structuralDepth[structuralComponent] / maxStructuralDepth) : 0)
      : null

    byId.set(node.id, {
      epoch: component == null ? null : scale(steps[component]),
      epochRange: component == null
        ? null
        : { min: scale(steps[component]), max: scale(longest - above[component]), consistent: !cycle },
      epochConfidence: component == null ? "unknown" : "lineage",
      epochBasis: {
        method: EPOCH_MODEL,
        steps: component == null ? null : steps[component],
        longest,
        above: component == null ? null : above[component],
        derivedFromEdges: linesTouching.get(node.id) ?? 0,
        cycle,
      },
      structuralDepth: structuralValue,
      structuralCycle: structural.cyclic[structuralComponent],
    })
  }

  return {
    byId,
    epochCycles: lineage.components.filter((_, i) => lineage.cyclic[i]),
    structuralCycles: structural.components.filter((_, i) => structural.cyclic[i]),
  }
}
