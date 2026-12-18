/**
 * The projection retains historical rows, so an edge can still say ACCEPTED after one of its
 * endpoint entries has left the living record. Consumers that describe the current graph must
 * intersect edges with their own node set instead of treating edge status as sufficient liveness.
 *
 * The caller deliberately supplies the node set: `/api/graph` includes pending and provisional
 * nodes, while `/api/orient` describes the accepted graph only.
 */
export function restrictEdgesToNodes<T extends { fromEntryId: string; toEntryId: string }>(
  edges: readonly T[],
  nodeIds: ReadonlySet<string>,
): T[] {
  return edges.filter(edge => nodeIds.has(edge.fromEntryId) && nodeIds.has(edge.toEntryId))
}
