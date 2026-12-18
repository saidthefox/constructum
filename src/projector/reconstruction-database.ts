import type { PrismaClient } from "@prisma/client"

export interface ReconstructionDatabaseAudit {
  clean: boolean
  code: "BASELINE_DB_READY" | "BASELINE_DB_CONTAMINATED"
  genesisTs: string
  contamination: Record<string, number>
}

const canonicalTimestamp = (value: string): boolean => {
  const millis = Date.parse(value)
  return Number.isFinite(millis) && new Date(millis).toISOString() === value
}

/**
 * Prove that the projection target still has the shape of an exact pre-event baseline.
 *
 * A final-state clone used as both reference and target was the original replay false-green:
 * anything the projector forgot already existed on both sides. This audit is deliberately inside
 * the replay process as well as its shell harness, so bypassing a wrapper cannot reintroduce that
 * failure mode. Independent reviewer signatures still establish the pre-genesis rows themselves.
 */
export async function auditReconstructionBaselineDatabase(
  prisma: PrismaClient,
  genesisTs: string,
): Promise<ReconstructionDatabaseAudit> {
  if (!canonicalTimestamp(genesisTs)) throw new Error("reconstruction genesis timestamp is not canonical")
  const eventEra = { createdAt: { gte: new Date(genesisTs) } }
  const named = (name: string, count: Promise<number>) => count.then(value => [name, value] as const)
  const counts = await Promise.all([
    named("User", prisma.user.count({ where: eventEra })),
    named("Agent", prisma.agent.count({ where: eventEra })),
    named("ChainKey", prisma.chainKey.count({ where: eventEra })),
    named("Entry", prisma.entry.count({ where: eventEra })),
    named("Definition", prisma.definition.count({ where: eventEra })),
    named("Edge", prisma.edge.count({ where: eventEra })),
    named("Challenge", prisma.challenge.count({ where: eventEra })),
    named("Label", prisma.label.count({ where: eventEra })),
    named("GalleryVote", prisma.galleryVote.count({ where: eventEra })),
    named("Nudge", prisma.nudge.count({ where: eventEra })),
    named("CoherenceFlag", prisma.coherenceFlag.count({ where: eventEra })),
    named("JudgeVoteRevision", prisma.judgeVoteRevision.count({ where: eventEra })),
    named("Contribution", prisma.contribution.count({ where: eventEra })),
    named("JudgeVote", prisma.judgeVote.count({ where: eventEra })),
    named("Stake", prisma.stake.count({ where: eventEra })),
    named("Holdback", prisma.holdback.count({ where: eventEra })),
    named("Raid", prisma.raid.count({ where: eventEra })),
    named("House", prisma.house.count({ where: eventEra })),
    named("HouseCredential", prisma.houseCredential.count({ where: eventEra })),
    named("Lineage", prisma.lineage.count({ where: eventEra })),
    named("Ingot", prisma.ingot.count({ where: eventEra })),
    named("JudgeVoteRevision.eventSeq", prisma.judgeVoteRevision.count({ where: { eventSeq: { not: null } } })),
    named("ProjectionCursor", prisma.projectionCursor.count()),
  ])
  const contamination = Object.fromEntries(counts.filter(([, count]) => count > 0))
  const clean = Object.keys(contamination).length === 0
  return {
    clean,
    code: clean ? "BASELINE_DB_READY" : "BASELINE_DB_CONTAMINATED",
    genesisTs,
    contamination,
  }
}
