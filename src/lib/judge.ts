import { foldState } from "../command/door"
import { dialNum } from "../core/dials"
import { prisma } from "./prisma"

/** Bootstrap values consumed while a genesis ruleset is assembled. Runtime policy is folded. */
export const MIN_JUDGE_STAKE = 1
export const CONCURRENCE_BONUS = 1
export const SOFT_FORFEIT = 0.25

/**
 * Whether a housed human's screen vote is the weightless voice defined by Law 31b-i.
 *
 * There is intentionally no environment fallback. Losing canonical fold state closes the
 * special door rather than reconstructing constitutional policy from deployment configuration.
 */
export const humanVoiceOpen = () => {
  try {
    const state = foldState()
    return !!state && dialNum(state.dials, "SCREEN_HUMAN_STAKE_MIN_MILLI") === 0
  } catch {
    return false
  }
}

/** Return exactly the users who hold a housed, non-office human seat. */
export async function seatedHumans(userIds: (string | null)[]): Promise<Set<string>> {
  const ids = [...new Set(userIds.filter((id): id is string => !!id))]
  if (!ids.length) return new Set()
  const rows = await prisma.user.findMany({
    where: { id: { in: ids }, houseId: { not: null }, role: "USER" },
    select: { id: true },
  })
  return new Set(rows.map(row => row.id))
}
