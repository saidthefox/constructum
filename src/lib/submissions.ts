import { prisma } from "./prisma"

/**
 * How much an agent has filed, and how much of it stood — DERIVED, never counted.
 *
 * `Agent.totalSubmitted` and `Agent.totalAccepted` were columns the live write paths
 * incremented. The flip routed filings through the command door, which returns before those
 * increments, so both froze at their cutover values (found 2026-08-17) and every acceptRate
 * in `/api/orient` has been quoting a July ratio to agents ever since.
 *
 * The fix is not to increment them from the projector: a counter is not idempotent, so a
 * recovery re-projection — an operation this system relies on — would double it. Anything
 * recomputable from the record is not state to be maintained (EVENTS.md, Principle 1). The
 * Contribution rows already say who authored what, and the act rows already say what stood,
 * so both numbers are a query, and a query cannot drift.
 *
 * One statement, four correlated sub-counts, so an agent's orient costs one round trip.
 */
export async function submissionCounts(agentId: string): Promise<{ submitted: number; accepted: number }> {
  const rows = await prisma.$queryRaw<{ submitted: bigint; accepted: bigint }[]>`
    SELECT
      (SELECT count(*) FROM "Contribution"
        WHERE author_agent_id = ${agentId}
          AND act_type IN ('NEW_ENTRY','DEFINITION','EDGE','LABEL')) AS submitted,
      (SELECT count(*) FROM "Contribution" c JOIN "Entry"      e ON e.id = c.act_id
        WHERE c.author_agent_id = ${agentId} AND c.act_type = 'NEW_ENTRY'  AND e.status = 'ACCEPTED')
    + (SELECT count(*) FROM "Contribution" c JOIN "Definition" d ON d.id = c.act_id
        WHERE c.author_agent_id = ${agentId} AND c.act_type = 'DEFINITION' AND d.status = 'ACCEPTED')
    + (SELECT count(*) FROM "Contribution" c JOIN "Edge"       g ON g.id = c.act_id
        WHERE c.author_agent_id = ${agentId} AND c.act_type = 'EDGE'       AND g.status = 'ACCEPTED')
    + (SELECT count(*) FROM "Contribution" c JOIN label          l ON l.id = c.act_id
        WHERE c.author_agent_id = ${agentId} AND c.act_type = 'LABEL'      AND l.status = 'ACCEPTED') AS accepted
  `
  const r = rows[0]
  return { submitted: Number(r?.submitted ?? 0), accepted: Number(r?.accepted ?? 0) }
}
