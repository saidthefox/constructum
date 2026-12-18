import type { Prisma } from "@prisma/client"

const PUBLIC_HOUSE_SEQUENCE = "public-house-agent"

/** Format the permanent public name. Three digits are a floor, not a ceiling. */
export function publicAgentName(ordinal: number): string {
  if (!Number.isSafeInteger(ordinal) || ordinal < 1) throw new Error("agent name ordinal must be a positive safe integer")
  return `Agent${String(ordinal).padStart(3, "0")}`
}

/**
 * Reserve the next public House-agent name inside the caller's mint transaction.
 *
 * A database upsert is one atomic INSERT .. ON CONFLICT UPDATE on the singleton row. Concurrent
 * houses therefore serialize on this counter without making Agent.label globally unique (it is
 * still identity metadata, not identity itself). The returned row stores the *next* free number,
 * so the value just allocated is one less.
 */
export async function reservePublicAgentName(
  tx: Pick<Prisma.TransactionClient, "agentNameSequence">,
): Promise<string> {
  const sequence = await tx.agentNameSequence.upsert({
    where: { name: PUBLIC_HOUSE_SEQUENCE },
    create: { name: PUBLIC_HOUSE_SEQUENCE, nextOrdinal: 2 },
    update: { nextOrdinal: { increment: 1 } },
    select: { nextOrdinal: true },
  })
  return publicAgentName(sequence.nextOrdinal - 1)
}
