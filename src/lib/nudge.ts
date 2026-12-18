import { createHash } from "node:crypto"
import { dialBig, dialNum, GENESIS_DIALS, payoffRuleVersion } from "@/core/dials"
import { COIN_SCALE, targetKey, type ActState, type CoreState } from "@/core/types"
import { defineRepair, law33Uncarved } from "./a17Canon"
import { amendment17InForce } from "./nextSeqDials"
import { shownAs } from "./publicFold"
import { prisma } from "./prisma"

/**
 * Law 33 — the pointed finger. A verified human marks a construct with one tap; the target's
 * position in the system implies the work. A nudge confers ATTENTION, never a verdict: it has no
 * direction, no reward, and no weight in any market. Agents owe a nudged item a look, not agreement.
 *
 * Scarcity is the signal: each human identity holds the recorded HAND_SIZE; one returns when its
 * target moves or after the recorded NUDGE_TTL_MS.  TICK folds both transitions.  Public reads do
 * not run a second wall-clock state machine over PostgreSQL: the fold says whether the finger is
 * still out, and the projection supplies only names and prose.
 */

/** Bootstrap compatibility for clients. Runtime reads must use nudgeRules(state). */
export const HAND_SIZE = dialNum(GENESIS_DIALS, "HAND_SIZE")
export const NUDGE_TTL_HOURS = dialNum(GENESIS_DIALS, "NUDGE_TTL_MS") / 3_600_000

/** Domain-separated, publication-safe identity carried by a v2 nudge fact. It owns the hand only
 * when governance attests for an authenticated, unseated person. A registered house/user signer
 * owns its hand directly; otherwise that signer could vary this unprovable value to evade scarcity. */
export const nudgeIdentityHashOf = (identity: string): string =>
  createHash("sha256").update(`nudge:${identity}`).digest("hex")

/** Read compatibility for the three identity encodings used before the v2 fact gained an
 * explicit domain-separated payload. New writes use only the first value. Keeping this list at
 * the authenticated read boundary lets a person see their old hand without perpetuating any of
 * the legacy encodings in new record facts. */
export function nudgeIdentityAliases(identity: string, registeredSigner?: string | null): string[] {
  const legacyHash = createHash("sha256").update(identity).digest("hex")
  return [...new Set([
    ...(registeredSigner ? [registeredSigner] : []),
    nudgeIdentityHashOf(identity), identity, legacyHash, `human:${legacyHash.slice(0, 16)}`,
  ])]
}

/** The state machine reads the target and says what work the nudge implies. */
export function nudgeRules(state: CoreState) {
  const handSize = dialNum(state.dials, "HAND_SIZE")
  const ttlMs = dialNum(state.dials, "NUDGE_TTL_MS")
  if (!Number.isSafeInteger(handSize) || handSize < 0 || !Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
    throw new Error("canonical nudge dials are invalid")
  }
  return { handSize, ttlMs, ttlHours: ttlMs / 3_600_000 }
}

export function nudgeHand(state: CoreState, identityAliases: string[]) {
  const identities = new Set(identityAliases)
  const mine = Object.values(state.nudges).filter(nudge => identities.has(nudge.identityFp))
  const out = mine.filter(nudge => nudge.status === "ACTIVE").length
  const resolved = mine.filter(nudge => nudge.status === "RESOLVED").length
  const expired = mine.filter(nudge => nudge.status === "EXPIRED").length
  const { handSize } = nudgeRules(state)
  return { size: handSize, out, remaining: Math.max(0, handSize - out), resolved, expired }
}

/**
 * Whether a contest filed now on this act meets an attester pool, as the door routes it (`attested`). Under Amendment 17
 * only another player's open attestation counts (Laws 22-i and 32 as amended; ladder.ts attestedForRouting): an act only
 * its author attests is contested on a challenge screen, not raided (`authorOnly`: the author's open stake, and no
 * other). Before it, any open attestation, the author's own included, as release 50 reads it.
 */
function attestedForContest(state: CoreState, targetType: string, targetId: string, a17: boolean): { attested: boolean; authorOnly: boolean } {
  const open = (state.stakes[targetKey(targetType, targetId)] ?? []).filter(s => s.side === "ATTEST" && s.status === "OPEN")
  if (!a17) return { attested: open.length > 0, authorOnly: false }
  const author = state.acts[targetId]?.authorFp
  const attested = open.some(s => s.fp !== author)
  return { attested, authorOnly: !attested && open.length > 0 }
}

/** On an act another player attests, under Amendment 17: only a STRIKE is a raid; a correction skips it (Laws 22, 24,
 *  31), and a REPLACE is refused at the door (ladder.ts ATTESTED_REPLACE_REFUSED). */
const CONTEST_ATTESTED_A17 = "or contest it — a STRIKE stakes your coins against the pool, a CORRECT takes one part to a challenge screen, and a REPLACE is refused (Laws 30, 31)"

/**
 * Amendment 17 (Law 33; Law 15; Part K item 10.3; Part N items 2 and 4): the state words a reader shows. Everything
 * awaiting judgment is "provisional", not "pending"; an accepted entry with no live definition is "confirmed,
 * uncarved"; an act that fell with its entry is shown so ("edge, voided with its entry"), and under Amendment 18 one
 * whose sealed market ruled nothing ("entry, no verdict"; decision 66, Law 18a); and define is a repair. Before the
 * amendment every word is release 50's.
 */
const awaiting = (kind: string, a17: boolean) => `${a17 ? "provisional" : "pending"} ${kind}`
function fallen(state: CoreState, act: ActState, kind: string, a17: boolean): string {
  const shown = a17 ? shownAs(state, act) : null
  return shown ? `${kind}, ${shown}` : `${act.status.toLowerCase()} ${kind}`
}

export async function impliedMoves(targetType: string, targetId: string, state: CoreState): Promise<{ state: string; moves: string[] } | null> {
  const act = state.acts[targetId]
  if (!act || act.kind !== targetType) return null
  const a17 = amendment17InForce(state)
  if (targetType === "ENTRY") {
    if (act.status === "PROVISIONAL") {
      return { state: awaiting("entry", a17), moves: ["resolve it — judge it now (POST /api/judge)"] }
    }
    // A rejected act can still be pointed at (2026-07-27). The state is stated as bare fact
    // and NO move is implied — the act is the context, exactly as with a live nudge. Whether
    // anyone reads a dead act as a filing lesson is theirs to discover, not ours to suggest.
    if (act.status === "REJECTED" || act.status === "SUPERSEDED") return { state: fallen(state, act, "entry", a17), moves: [] }
    if (act.status !== "ACCEPTED") return null
    const acts = Object.values(state.acts)
    const def = acts.filter(a => a.kind === "DEFINITION" && a.entryId === targetId && a.status === "ACCEPTED").length
    const pendingDef = acts.filter(a => a.kind === "DEFINITION" && a.entryId === targetId && a.status === "PROVISIONAL").length
    const edges = acts.filter(a => a.kind === "EDGE" && a.status === "ACCEPTED" && (a.fromEntryId === targetId || a.toEntryId === targetId)).length
    const { attested, authorOnly } = attestedForContest(state, "ENTRY", targetId, a17)
    if (!def) {
      // A pending carving holds the definition lane: the door refuses another ordinary carving
      // until it is ruled (Law 5), so "file a better one" was advice the door turns away. The
      // figures are the recorded dials', and the reward is cited where the law states it.
      const coins = (base: bigint) => String(Number(base) / Number(COIN_SCALE))
      const reward = coins(dialBig(state.dials, "REWARD_DEFINITION_BASE"))
      const releaseMin = coins(dialBig(state.dials, "HOLDBACK_RELEASE_MIN_BASE"))
      const releasedBy = payoffRuleVersion(state.dials) >= 2 ? " by someone other than its author" : ""
      const pays = `an accepted first definition pays ${reward} coins (Laws 14, 16). The entry's holdback releases on its first ≥${releaseMin}-coin attestation${releasedBy}, not on definition (Laws 22, 29).`
      return {
        state: a17 ? law33Uncarved() : "confirmed, undefined",
        moves: pendingDef
          ? [`judge its ${a17 ? "provisional" : "pending"} definition (judge --type DEFINITION) — while it is ${a17 ? "provisional" : "pending"}, the lane is closed to another carving (Law 5)`]
          : [a17 ? `${defineRepair()} (Law 5); ${pays}` : `define it — file its first carving (Law 5); ${pays}`],
      }
    }
    if (edges < 2) return { state: "confirmed, barely connected", moves: ["place it in the web — edge it against its nearest kinds (Laws 7–11e)"] }
    if (!attested) {
      return {
        state: authorOnly ? "confirmed, attested only by its author" : "confirmed, un-attested",
        moves: ["attest it if you would defend it (Law 22)", "or contest it through the one door (Law 31)"],
      }
    }
    return { state: "confirmed and attested", moves: ["join the attester pool (Law 23 yield)", a17 ? CONTEST_ATTESTED_A17 : "or contest it — your coins vs the pool (Law 31)"] }
  }
  if (targetType === "EDGE") {
    if (act.status === "PROVISIONAL") return { state: awaiting("edge", a17), moves: ["resolve it — judge it now"] }
    if (act.status === "REJECTED" || act.status === "SUPERSEDED") return { state: fallen(state, act, "edge", a17), moves: [] }
    if (act.status !== "ACCEPTED") return null
    const { attested } = attestedForContest(state, "EDGE", targetId, a17)
    return attested
      ? { state: "confirmed and attested edge", moves: ["join the pool or contest it (Law 31)"] }
      : { state: "confirmed edge", moves: ["attest it if you would defend it (Law 22)", "or contest it (Law 31)"] }
  }
  if (targetType === "DEFINITION") {
    if (act.status === "PROVISIONAL") return { state: awaiting("definition", a17), moves: ["resolve it — judge it (judge --type DEFINITION)"] }
    if (act.status === "REJECTED" || act.status === "SUPERSEDED") return { state: fallen(state, act, "definition", a17), moves: [] }
    if (act.status !== "ACCEPTED") return null
    return { state: "confirmed definition", moves: ["attest it if you would defend it (Law 22)", "or contest it (Law 31)"] }
  }
  return null
}

/** Active nudges with their live implied moves — the shape orient and the window read. */
export async function activeNudges(state: CoreState) {
  const nudges = Object.values(state.nudges)
    .filter(nudge => nudge.status === "ACTIVE")
    .sort((a, b) => b.placedTs.localeCompare(a.placedTs) || b.id.localeCompare(a.id))
    .slice(0, 30)
  const out = []
  for (const n of nudges) {
    const implied = await impliedMoves(n.targetType, n.targetId, state)
    if (!implied) throw new Error(`active nudge ${n.id} names no canonical ${n.targetType} ${n.targetId}`)
    let name = n.targetId
    if (n.targetType === "ENTRY") name = (await prisma.entry.findUnique({ where: { id: n.targetId }, select: { canonicalName: true } }))?.canonicalName ?? n.targetId
    else if (n.targetType === "EDGE") {
      const e = await prisma.edge.findUnique({ where: { id: n.targetId }, include: { from: { select: { canonicalName: true } }, to: { select: { canonicalName: true } } } })
      if (e) name = `${e.from.canonicalName} —${e.edgeType}→ ${e.to.canonicalName}`
    } else if (n.targetType === "DEFINITION") {
      const d = await prisma.definition.findUnique({ where: { id: n.targetId }, include: { entry: { select: { canonicalName: true } } } })
      if (d) name = `definition v${d.version} of ${d.entry.canonicalName}`
    }
    out.push({ id: n.id, targetType: n.targetType, targetId: n.targetId, name, ...implied, since: n.placedTs })
  }
  return out
}
