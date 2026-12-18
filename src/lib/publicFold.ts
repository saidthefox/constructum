import { dialBig, dialBool, dialNum } from "@/core/dials"
import { COIN_SCALE, isDead, targetKey, type ActKind, type ActState, type CoreState } from "@/core/types"
import { projectionStakeFromMilli } from "@/lib/integerProjection"
import { noVerdict, struckWithItsEntry, voidedWithItsEntry, type ShownAs } from "@/lib/a17Canon"

/**
 * Public read adapters for state that the event fold already decides.
 *
 * PostgreSQL remains the searchable text/index projection.  It must not independently decide
 * whether an act is alive, how much standing is free, which votes are open, or what a recorded
 * dial currently says.  Keeping these small adapters pure also makes routes testable without a
 * database and gives every public surface the same vocabulary as the projector.
 */

export type PublicActStatus = "PROVISIONAL" | "PENDING" | "ACCEPTED" | "REJECTED" | "SUPERSEDED"

/** The projector intentionally calls ordinary EDGE/DEFINITION filings PENDING while the core's
 * one live state is PROVISIONAL.  Preserve that API vocabulary without consulting the row. */
export function publicActStatus(act: ActState): PublicActStatus {
  if (act.status === "PROVISIONAL" &&
      (act.kind === "DEFINITION" || (act.kind === "EDGE" && !act.id.startsWith("collision:")))) {
    return "PENDING"
  }
  return act.status
}

/**
 * Amendment 17 Part N item 2 (Law 15): one status word. Everything awaiting judgment is PROVISIONAL, whatever its kind,
 * and is shown so on every surface; with the amendment in force a reader serves PROVISIONAL where `publicActStatus`
 * says PENDING. `publicActStatus` itself is not changed: it is also the projection's comparison (the projector writes
 * PENDING on definition and edge rows, and a reader answers 503 when a row differs from it), so the shown word is this
 * second adapter, applied only where a status is served. `a17` is lib/nextSeqDials.ts amendment17InForce for the fold
 * the reader serves; with it false the answer is `publicActStatus`'s, release 50's.
 */
export function shownStatus(act: ActState, a17: boolean): PublicActStatus {
  const status = publicActStatus(act)
  return a17 && status === "PENDING" ? "PROVISIONAL" : status
}

/** A `?status=` filter's word as the fold's: with the amendment in force PROVISIONAL and PENDING are one word, PENDING
 *  kept as its alias so a switched-off client keeps working. */
export function statusFilterMatches(act: ActState, wanted: string, a17: boolean): boolean {
  if (!a17) return publicActStatus(act) === wanted
  const shown = shownStatus(act, true)
  return shown === wanted || (wanted === "PENDING" && shown === "PROVISIONAL")
}

const fell = (state: Pick<CoreState, "acts">, entryId: string | undefined): boolean => {
  const status = entryId ? state.acts[entryId]?.status : undefined
  return status === "REJECTED" || status === "SUPERSEDED"
}

/**
 * Law 15 (Part N item 2; decisions 20 and 39): how an act that fell with its entry is shown. The fold keeps `REJECTED`,
 * its state; a reader serves this beside it, and every surface prints it in place of the status. The canon's reading
 * (status.served): an act filed in the event era, REJECTED, not orphaned and with no ruling of its own, whose entry (a
 * definition's or a label's; either endpoint of an edge) is REJECTED or SUPERSEDED, was voided with its entry; an act
 * REJECTED and orphaned whose entry or an endpoint fell was struck with it, keeping its award. Anything else REJECTED is
 * "rejected": a ruling's rejection (the one filing's definition carries its filing's ruling), an orphan whose entries
 * stand (a ladder's subsumption), and an act already REJECTED at the genesis, of which the record holds no ruling and
 * no cascade (none is orphaned, and all are filed at seq 0). Null for those, and for every act not REJECTED.
 *
 * Amendment 18 decision 66 (Law 18a): an act whose sealed market reached the recorded MARKET_ROUND_CAP without ruling
 * is REJECTED and marked `noVerdict` by the fold — nobody was wrong, every stake returned, no debit, its name free to
 * refile — and is shown "no verdict", before the cascade is read: the one filing's definition and a Law 39 collision
 * edge that followed it carry the mark too, so none of them reads as voided or struck with its entry.
 */
export function shownAs(state: Pick<CoreState, "acts">, act: ActState): ShownAs | null {
  if (act.status !== "REJECTED") return null
  if (act.noVerdict) return noVerdict()
  const entryFell = act.kind === "EDGE"
    ? fell(state, act.fromEntryId) || fell(state, act.toEntryId)
    : (act.kind === "DEFINITION" || act.kind === "LABEL") && fell(state, act.entryId)
  if (!entryFell) return null
  if (act.orphaned) return struckWithItsEntry()
  return act.filedSeq > 0 && !act.ruling ? voidedWithItsEntry() : null
}

/**
 * Law 15 on a reader that serves a projection row's status, as release 50's /api/record, /api/acts and /api/entity do:
 * with the amendment in force the fold decides what is shown, `shownStatus` and `shownAs` beside it, as on every other
 * reader; a row the fold does not hold is shown in the one word. With it not in force (and with no fold) the row's
 * status, release 50's. `a17` is lib/nextSeqDials.ts amendment17InForce for `state`.
 */
export function shownRowStatus(
  state: Pick<CoreState, "acts"> | null, id: string, rowStatus: string, a17: boolean,
): { status: string; shownAs?: ShownAs } {
  if (!a17 || !state) return { status: rowStatus }
  const act = state.acts[id]
  if (!act) return { status: rowStatus === "PENDING" ? "PROVISIONAL" : rowStatus }
  const fell = shownAs(state, act)
  return fell ? { status: shownStatus(act, true), shownAs: fell } : { status: shownStatus(act, true) }
}

/**
 * Amendment 17 Part M (Law 39; keeper's decision 37): the canonical name declares no tongue and is shown with none, so
 * with the amendment in force a reader serves a name of kind CANONICAL with "lang": null, the key kept so its shape
 * holds. The projection keeps the "en" the projector writes (the shadow diff compares it); readers map it as they
 * serve. `a17` is lib/nextSeqDials.ts amendment17InForce for the fold the reader serves.
 */
export function shownLang<T extends string | null>(kind: string | null | undefined, lang: T, a17: boolean): T | null {
  return a17 && kind === "CANONICAL" ? null : lang
}

export const liveActs = (state: CoreState, kind?: ActKind): ActState[] =>
  Object.values(state.acts).filter(act => (!kind || act.kind === kind) && !isDead(act.status))

export function foldedVotes(state: CoreState, targetType: string, targetId: string) {
  return Object.entries(state.votes[targetKey(targetType, targetId)] ?? {}).map(([fingerprint, vote]) => ({
    fingerprint,
    vote: vote.dir,
    stake: projectionStakeFromMilli(vote.stakeMilli, `folded vote ${targetType}:${targetId}/${fingerprint}`),
    at: vote.ts,
  }))
}

export function foldedSubmissionCounts(state: CoreState, authorFp: string) {
  const authored = Object.values(state.acts).filter(act =>
    act.authorFp === authorFp && act.kind !== "FACET" && !(act.kind === "LABEL" && act.canonical),
  )
  return {
    submitted: authored.length,
    accepted: authored.filter(act => act.status === "ACCEPTED").length,
  }
}

/** The in-flight count the reducer's A7 gate uses (validateFiling in src/core/reducer.ts), rule
 * for rule: the author's PROVISIONAL entries, edges and definitions; a definition stops counting
 * once its entry is ACCEPTED; labels never count (a name is reach, not a held claim). A held-name
 * petition's derived NAME_COLLISION_WITH edge is an EDGE the filer authored, so it counts exactly
 * as the reducer counts it. This used to count pending labels and skip derived collision edges,
 * so orient could call a filer under the cap whom the door then refused, or the reverse. Under Amendment 17 the
 * definition an entry's one filing carried holds no place of its own (filingParentId), as the reducer counts it. */
export function foldedInflight(state: CoreState, authorFp: string): number {
  let inflight = 0
  for (const act of Object.values(state.acts)) {
    if (act.authorFp !== authorFp || act.status !== "PROVISIONAL") continue
    if (act.kind !== "ENTRY" && act.kind !== "EDGE" && act.kind !== "DEFINITION") continue
    if (act.kind === "DEFINITION" && act.entryId && state.acts[act.entryId]?.status === "ACCEPTED") continue
    if (act.filingParentId) continue // Amendment 17 Part K: a filing counts once — its entry holds the place
    inflight++
  }
  return inflight
}

/** Law 3b — what an entry's name points at. The fold stores only CONCEPT and WORD; absent is THING. */
export type PublicReferent = "THING" | "CONCEPT" | "WORD"
export const entryReferent = (act: ActState): PublicReferent => act.referent ?? "THING"

/** Law 39 — how many distinct words each concept answers to in the name registry: its canonical
 * name (held from filing) and every accepted label, an alias or a translation. Keyed by entry id. */
export function foldedLabelCounts(state: CoreState): Map<string, number> {
  const words = new Map<string, Set<string>>()
  for (const [norm, holders] of Object.entries(state.names)) {
    for (const id of holders) {
      const act = state.acts[id]
      if (!act || isDead(act.status)) continue
      const conceptId = act.kind === "ENTRY" ? act.id : act.kind === "LABEL" ? act.entryId : undefined
      if (!conceptId) continue
      const set = words.get(conceptId) ?? new Set<string>()
      set.add(norm)
      words.set(conceptId, set)
    }
  }
  return new Map([...words].map(([id, set]) => [id, set.size]))
}

export interface PublicAttester {
  fingerprint: string
  label: string | null
  coins: number
  /** Law 22-i: the author's own attestation is a real position that releases nothing. */
  author: boolean
}

/** Laws 22-i and 32 — an act's attesters are published with it: every open ATTEST stake on the
 * act, one row per attester (a holder's stakes summed), largest first. */
export function foldedAttesters(state: CoreState, targetType: string, targetId: string): PublicAttester[] {
  const authorFp = state.acts[targetId]?.authorFp
  const staked = new Map<string, bigint>()
  for (const stake of state.stakes[targetKey(targetType, targetId)] ?? []) {
    if (stake.status !== "OPEN" || stake.side !== "ATTEST") continue
    staked.set(stake.fp, (staked.get(stake.fp) ?? 0n) + stake.amountBase)
  }
  return [...staked]
    .sort(([fa, a], [fb, b]) => (a === b ? fa.localeCompare(fb) : a > b ? -1 : 1))
    .map(([fingerprint, amount]) => ({
      fingerprint,
      label: state.actors[fingerprint]?.label ?? null,
      coins: Number(amount) / Number(COIN_SCALE),
      author: fingerprint === authorFp,
    }))
}

export interface FoldedFilingGate {
  source: "canonical-fold"
  recordSeq: number
  asOf: string
  active: boolean
  slots: number
  inflight: number
  cap: number
  canFile: boolean
  /** The A7 slot budget's ceiling and how often one slot returns (recorded dials). */
  slotCap: number
  slotRefillSeconds: number
}

export function foldedFilingGate(state: CoreState, actorFp: string): FoldedFilingGate {
  const actor = state.actors[actorFp]
  const active = dialBool(state.dials, "A7_ACTIVE")
  const filingCap = dialNum(state.dials, "FILING_CAP")
  const inflightCap = dialNum(state.dials, "INFLIGHT_CAP")
  const regenMs = dialNum(state.dials, "FILING_REGEN_MS")
  if (!Number.isSafeInteger(filingCap) || filingCap < 0 ||
      !Number.isSafeInteger(inflightCap) || inflightCap < 0 ||
      !Number.isSafeInteger(regenMs) || regenMs <= 0 || !Number.isFinite(Date.parse(state.ts))) {
    throw new Error("canonical filing dials or fold timestamp are invalid")
  }
  const budget = { slotCap: filingCap, slotRefillSeconds: regenMs / 1000 }
  if (!actor) {
    return { source: "canonical-fold", recordSeq: state.seq, asOf: state.ts, active, slots: 0, inflight: 0, cap: inflightCap, canFile: false, ...budget }
  }
  const inflight = foldedInflight(state, actorFp)
  if (!active) {
    return { source: "canonical-fold", recordSeq: state.seq, asOf: state.ts, active, slots: filingCap, inflight, cap: inflightCap, canFile: true, ...budget }
  }
  // Imported actors can legitimately predate the filing record.  The reducer treats them as
  // ungated by slots, while the in-flight cap still applies.
  if (!actor.filing) {
    return { source: "canonical-fold", recordSeq: state.seq, asOf: state.ts, active, slots: filingCap, inflight, cap: inflightCap, canFile: inflight < inflightCap, ...budget }
  }
  const elapsed = Date.parse(state.ts) - Date.parse(actor.filing.atTs)
  if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error("actor filing timestamp is ahead of the canonical fold")
  const slots = Math.min(filingCap, actor.filing.slots + Math.floor(elapsed / regenMs))
  return {
    source: "canonical-fold", recordSeq: state.seq, asOf: state.ts, active,
    slots, inflight, cap: inflightCap, canFile: slots >= 1 && inflight < inflightCap, ...budget,
  }
}

export const contestAgentsOpen = (state: CoreState): boolean =>
  dialBool(state.dials, "CONTEST_AGENTS_OPEN")

export const minimumJudgeStake = (state: CoreState): number =>
  projectionStakeFromMilli(dialBig(state.dials, "MIN_JUDGE_STAKE_MILLI"), "minimum judge stake")

export const minimumCoinStake = (state: CoreState): number =>
  Number(dialBig(state.dials, "MIN_STAKE_BASE")) / 100_000_000

export function assertExactProjection(expectedIds: Iterable<string>, actualIds: Iterable<string>, label: string): void {
  const expected = [...new Set(expectedIds)].sort()
  const actual = [...new Set(actualIds)].sort()
  if (expected.length === actual.length && expected.every((id, i) => id === actual[i])) return
  const expectedSet = new Set(expected)
  const actualSet = new Set(actual)
  const missing = expected.filter(id => !actualSet.has(id)).slice(0, 5)
  const extra = actual.filter(id => !expectedSet.has(id)).slice(0, 5)
  throw new Error(`${label} projection disagrees with canonical fold` +
    `${missing.length ? `; missing ${missing.join(", ")}` : ""}` +
    `${extra.length ? `; unexpected ${extra.join(", ")}` : ""}`)
}
