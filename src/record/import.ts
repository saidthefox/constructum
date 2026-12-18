import type { ActKind, ActState, CoreState, Stake } from "../core/types"
import { claimName, isDead, nameHolders, targetKey } from "../core/types"
import { GENESIS_DIALS } from "../core/dials"
import { actSnapshot } from "../core/reducer"
import { norm } from "../core/canonical"
import { checkInvariants } from "../core/invariants"

/**
 * The snapshot-genesis importer (DECOSTUME Phase 3's seam, built for Phase 2's shadow).
 *
 * PURE over a `LiveExport` the admin route extracts from Postgres + the chain — so the
 * mapping is unit-testable without either. The builder produces a CoreState that MUST pass
 * every invariant, or it throws: a genesis that starts from a lying state would spend
 * Phase 2 measuring its own lie.
 *
 * Honest approximations, all named in the report:
 *  - `awardedRepMilli` for pre-genesis acceptances is recomputed with the current curve
 *    (history never recorded it — the same approximation prod's clawback makes today);
 *  - supply counters are a BASELINE (minted := Σbalances + escrow, burned := 0):
 *    conservation is measured from genesis forward, pre-history is the old chain's ledger;
 *  - actors without chain keys cannot own events — their open votes are skipped and counted;
 *  - names with multiple accepted holders (declared collisions) keep their FIRST holder in
 *    the single-slot gate (canonical before alias), the rest are reported.
 */

export interface LiveExport {
  ts: string
  dials?: Record<string, number | string | boolean>
  keys: { court: string; governance: string; sequencer: string }
  chainEntities: { fingerprint: string; balance: number | string; house?: string | null; label?: string; entity_type?: string }[]
  chainKeys: { ownerType: string; ownerId: string; fingerprint: string; publicKey: string; label?: string }[]
  agents: { id: string; label: string; repRaw: number; filingSlots: number; filingSlotsAt: string; lineageId?: string | null; admissionBasis?: string }[]
  users: { id: string; displayName: string | null; repRaw: number; role?: string; houseId?: string | null; filingSlots?: number; filingSlotsAt?: string }[]
  houses: { id: string; label: string }[]
  lineages?: { id: string; slug: string; label: string; providerClaim: string; assurance: string }[]
  /** Permanent public credential claims. `revoked` closes access without deleting identity
   * history; the legacy field name survives the snapshot-genesis wire format. */
  houseAliases: { credentialHash: string; houseId: string; revoked?: boolean }[]
  acts: { id: string; kind: ActKind; status: string; contentHash: string | null; name?: string; referent?: string; entryId?: string; fromEntryId?: string; toEntryId?: string; edgeType?: string; textNorm?: string; labelKind?: string }[]
  authorship: { actId: string; authorType: "agent" | "user"; authorId: string }[] // earliest contribution per act
  openVotes: { targetType: string; targetId: string; voterType: "agent" | "user"; voterId: string; dir: "ADVANCE" | "STRIKE"; stake: number; ts: string }[]
  judgeActivity: { voterType: "agent" | "user"; voterId: string; lastVoteTs: string }[] // trailing-window bar incl. settled votes
  openStakes: { targetType: string; targetId: string; side: "ATTEST" | "RAID"; amountBase: string; fingerprint: string }[]
  holdbacks: { targetType: string; targetId: string; heldBase: string; released: boolean }[]
  pendingChallenges: { id: string; targetType: string; targetId: string; mode: string; replacementSpec?: Record<string, unknown> | null; authorType: "agent" | "user"; authorId: string; humanResets?: number; parked?: boolean }[]
  liveRaids: { id: string; targetType: string; targetId: string; status: string; openedByFp: string; frozenAttestBase?: string | null; advancedAt?: string | null; humanResets?: number; parked?: boolean }[]
  openFlags: { targetType: string; targetId: string; flaggerType: "agent" | "user"; flaggerId: string; weight: number; ts?: string }[]
  activeNudges: { targetType: string; targetId: string; identityHash: string; placedTs: string }[]
}

export interface ImportReport {
  counts: Record<string, number>
  skipped: { what: string; id: string; reason: string }[]
  approximations: string[]
}

const UNATTRIBUTED = "import:unattributed"
const milli = (rep: number): bigint => BigInt(Math.round(rep * 1000))

export function buildGenesisState(live: LiveExport): { state: CoreState; report: ImportReport } {
  const report: ImportReport = {
    counts: {},
    skipped: [],
    approximations: [
      "awardedRepMilli recomputed with the current curve (pre-genesis awards were never recorded)",
      "supply counters are a genesis baseline: minted := Σbalances + escrow, burned := 0",
      "float reputation crossed to milli-rep by Math.round(rep · 1000)",
    ],
  }
  const skip = (what: string, id: string, reason: string) => report.skipped.push({ what, id, reason })

  const state: CoreState = {
    seq: 0,
    ts: live.ts,
    dials: { ...GENESIS_DIALS, ...(live.dials ?? {}) },
    keys: { ...live.keys },
    actors: {},
    attestations: {},
    houses: {},
    lineages: {},
    credentialToHouse: {},
    revokedCredentials: {},
    acts: {},
    challenges: {},
    raids: {},
    amendments: {},
    pendingActivations: [],
    laws: {},
    burns: {},
    flags: {},
    nudges: {},
    gallery: {},
    ingots: {},
    names: {},
    votes: {},
    stakes: {},
    supply: { coinMintedBase: 0n, coinBurnedBase: 0n, escrowPoolBase: 0n, repMintedMilli: 0n, repBurnedMilli: 0n },
  }

  // ── identity ────────────────────────────────────────────────────────────────
  const fpOf = new Map<string, string>() // `${type}:${id}` → fingerprint
  for (const k of live.chainKeys) fpOf.set(`${k.ownerType}:${k.ownerId}`, k.fingerprint)
  const balances = new Map<string, bigint>()
  const houseOfEntity = new Map<string, string>() // entity fp → house fp (the chain's binding)
  for (const e of live.chainEntities) {
    balances.set(e.fingerprint, BigInt(e.balance))
    if (e.house) houseOfEntity.set(e.fingerprint, e.house)
  }

  const agentById = new Map(live.agents.map(a => [a.id, a]))
  const userById = new Map(live.users.map(u => [u.id, u]))
  const houseById = new Map(live.houses.map(h => [h.id, h]))
  const lineageById = new Map((live.lineages ?? []).map(l => [l.id, l]))

  for (const k of live.chainKeys) {
    if (k.ownerType !== "agent" && k.ownerType !== "user" && k.ownerType !== "house" && k.ownerType !== "lineage" && k.ownerType !== "system") continue
    const agent = k.ownerType === "agent" ? agentById.get(k.ownerId) : undefined
    const user = k.ownerType === "user" ? userById.get(k.ownerId) : undefined
    const house = k.ownerType === "house" ? houseById.get(k.ownerId) : undefined
    const lineage = k.ownerType === "lineage" ? lineageById.get(k.ownerId) : undefined
    const rep = agent ? milli(agent.repRaw) : user ? milli(user.repRaw) : 0n
    // An OFFICE is not a person and must not enter the core as one. The court holds a User row
    // because that is how it authenticates, not because it is human — and typing it `user` is
    // precisely what put it in sortition's human draw pool and in the concurrence test. An
    // unhoused ADMIN is the office; it enters as `system`, the category that already means
    // "not a player" and confers nothing. Authority never came from the type anyway: every
    // privileged act checks the named key roster (state.keys), never entityType.
    // ANY admin is the office, housed or not (audit D2, 2026-08-16): live's seat test is
    // houseId AND role USER (lib/judge.ts seatedHumans), so a housed ADMIN never seals a screen
    // there — typing it `user` here would hand the core a seat live refuses to recognize, and
    // Law 31b-ii's appeal would be heard by the party whose doubt raised it.
    const isOffice = k.ownerType === "user" && user?.role === "ADMIN"
    state.actors[k.fingerprint] = {
      fp: k.fingerprint,
      entityType: isOffice ? "system" : k.ownerType,
      // Law 38b-i: the seat's house, carried so the draw can ask for a housed human rather than
      // any row in a table that was never all humans (identity cleanup, 2026-08-12).
      ...(user?.houseId ? { houseId: user.houseId } : {}),
      entityId: k.ownerId,
      // House display names live on House, not ChainKey. The original exporter did not select a
      // ChainKey label, so every genesis house actor was otherwise named with its database id
      // even though state.houses carried the right label beside it.
      label: agent?.label ?? user?.displayName ?? house?.label ?? lineage?.label ?? k.label ?? k.ownerId,
      publicKey: k.publicKey,
      repMilli: rep,
      balanceBase: balances.get(k.fingerprint) ?? 0n,
      openStakeMilli: 0n, // derived below from the imported votes — never trusted from the DB
      lastVoteTs: null,
      // Carried for agents AND seats: the kingdom budgets both, so a snapshot that dropped the
      // human half would seat every human at a budget the reducer then had to guess at.
      filing: agent ? { slots: agent.filingSlots, atTs: agent.filingSlotsAt }
        : user?.filingSlots !== undefined && user.filingSlotsAt !== undefined
        ? { slots: user.filingSlots, atTs: user.filingSlotsAt }
        : null,
    }
  }
  // chain-only entities (legacy/superseded identities, self-custodied keys): no custodial key
  // row, but their coins are REAL and must conserve — they enter as actors with what the chain
  // knows (found by the first staging diff, 2026-08-11: old-Ezra's 20 coins)
  for (const e of live.chainEntities) {
    if (state.actors[e.fingerprint]) continue
    const t = e.entity_type === "agent" || e.entity_type === "user" || e.entity_type === "house" ? e.entity_type : "system"
    state.actors[e.fingerprint] = {
      fp: e.fingerprint, entityType: t, entityId: e.fingerprint, label: e.label ?? "chain-only entity",
      publicKey: "", repMilli: 0n, balanceBase: BigInt(e.balance), openStakeMilli: 0n, lastVoteTs: null, filing: null,
    }
  }

  // the sentinel that absorbs unattributable authorship — a struck import-era act claws this
  state.actors[UNATTRIBUTED] = {
    fp: UNATTRIBUTED, entityType: "system", entityId: UNATTRIBUTED, label: "import: unattributed pre-genesis author",
    publicKey: "", repMilli: 0n, balanceBase: 0n, openStakeMilli: 0n, lastVoteTs: null, filing: null,
  }

  for (const h of live.houses) {
    const keyFp = fpOf.get(`house:${h.id}`)
    if (!keyFp) {
      skip("house", h.id, "no chain key")
      continue
    }
    state.houses[h.id] = { id: h.id, label: h.label, keyFp, agentFps: [], credentialHashes: [] }
  }
  for (const l of live.lineages ?? []) {
    const keyFp = fpOf.get(`lineage:${l.id}`)
    if (!keyFp) {
      skip("lineage", l.id, "no chain key")
      continue
    }
    state.lineages[l.id] = {
      id: l.id,
      slug: l.slug,
      label: l.label,
      providerClaim: l.providerClaim,
      assurance: "KEEPER_CHARTERED",
      keyFp,
      agentFps: [],
    }
  }
  for (const a of live.houseAliases) {
    const house = state.houses[a.houseId]
    if (!house) {
      skip("houseAlias", a.credentialHash.slice(0, 12), "alias of an unimported house")
      continue
    }
    house.credentialHashes.push(a.credentialHash)
    state.credentialToHouse[a.credentialHash] = a.houseId
    if (a.revoked) state.revokedCredentials[a.credentialHash] = { houseId: a.houseId, atSeq: 0 }
  }
  // agents bind to houses by the CHAIN's own record (entity.house), house key fp → house id
  const houseByKeyFp = new Map(Object.values(state.houses).map(h => [h.keyFp, h.id]))
  for (const fp of Object.keys(state.actors).sort()) {
    const actor = state.actors[fp]
    if (actor.entityType !== "agent") continue
    const houseFp = houseOfEntity.get(fp)
    const houseId = houseFp ? houseByKeyFp.get(houseFp) : undefined
    if (houseId) state.houses[houseId].agentFps.push(fp)
    const agent = agentById.get(actor.entityId)
    if (agent?.lineageId && state.lineages[agent.lineageId]) state.lineages[agent.lineageId].agentFps.push(fp)
  }

  // ── the record ──────────────────────────────────────────────────────────────
  const authorFpOf = new Map<string, string>()
  for (const a of live.authorship) {
    const fp = fpOf.get(`${a.authorType}:${a.authorId}`)
    if (fp && !authorFpOf.has(a.actId)) authorFpOf.set(a.actId, fp)
  }
  const mapStatus = (s: string): ActState["status"] =>
    s === "ACCEPTED" ? "ACCEPTED" : s === "REJECTED" ? "REJECTED" : s === "SUPERSEDED" ? "SUPERSEDED" : "PROVISIONAL"

  for (const a of live.acts) {
    const authorFp = authorFpOf.get(a.id) ?? UNATTRIBUTED
    if (authorFp === UNATTRIBUTED) skip("authorship", a.id, "no attributable author with a chain key")
    const act: ActState = {
      id: a.id, kind: a.kind, authorFp, status: mapStatus(a.status), filedSeq: 0,
      contentHash: a.contentHash ?? `import:${a.id}`,
      // ONE normalizer, everywhere (Law 12-ii, canonical.ts) — this line used an inline
      // ASCII-only regex until 2026-08-15, so a diacritic or non-Latin name imported with a
      // different nameNorm than the fold computes. Caught in the Law 3b sitting's sweep.
      ...(a.kind === "ENTRY" && a.name ? { nameNorm: norm(a.name) } : {}),
      ...(a.kind === "ENTRY" && (a.referent === "CONCEPT" || a.referent === "WORD") ? { referent: a.referent } : {}), // Law 3b

      ...(a.entryId ? { entryId: a.entryId } : {}),
      ...(a.fromEntryId ? { fromEntryId: a.fromEntryId, toEntryId: a.toEntryId, edgeType: a.edgeType } : {}),
      ...(a.kind === "LABEL" && a.textNorm ? { nameNorm: a.textNorm } : {}),
      ...(a.kind === "LABEL" && a.labelKind === "CANONICAL" ? { canonical: true } : {}),
    }
    if (act.status === "ACCEPTED") {
      act.ruling = { status: "ACCEPTED", atSeq: 0, rule: "import.genesis" } // ruled by the old system, before the log began
      // recompute the award for exact-negation clawbacks (named approximation)
      act.awardedRepMilli = a.kind === "LABEL" ? 0n : 2000n
    } else if (act.status === "SUPERSEDED") {
      act.ruling = { status: "REJECTED", atSeq: 0, rule: "import.genesis" }
      act.supersededBy = "import:pre-genesis" // the successor's identity lives in the old record
    }
    state.acts[a.id] = act
  }
  // edge awards need the full accepted-edge census — second pass with the curve
  for (const id of Object.keys(state.acts)) {
    const act = state.acts[id]
    if (act.kind !== "EDGE" || act.status !== "ACCEPTED") continue
    let n = 0
    for (const oid of Object.keys(state.acts)) {
      const o = state.acts[oid]
      if (o.kind === "EDGE" && o.status === "ACCEPTED" && o.id !== id && o.toEntryId === act.toEntryId && o.edgeType === act.edgeType) n++
    }
    act.awardedRepMilli = (2000n * 3n) / (3n + BigInt(n))
  }

  // the name gate: ACCEPTED labels hold their words (canonical first; extra holders reported —
  // the single-slot map is a known v1 narrowing of Law 39's many-holders reality).
  // The holder predicate MIRRORS labelHolders (lib/labels.ts) exactly: label ACCEPTED and its
  // ENTRY still standing. A canonical row's own status is frozen at birth (ACCEPTED forever,
  // even after its entry dies) — the hold's true lifecycle is the ENTRY's. The importer read
  // the frozen row and enthroned a dead entry's word ('tuyere', 2026-08-15): the fold refused
  // a filing the kingdom accepted, out of a genesis ghost.
  const entryDead = new Map(live.acts.filter(a => a.kind === "ENTRY").map(a => [a.id, a.status === "REJECTED" || a.status === "SUPERSEDED"]))
  const labels = live.acts
    .filter(a => a.kind === "LABEL" && a.status === "ACCEPTED" && a.textNorm && !(a.entryId && entryDead.get(a.entryId)))
    .sort((a, b) => (a.labelKind === b.labelKind ? a.id.localeCompare(b.id) : a.labelKind === "CANONICAL" ? -1 : 1))
  // PLURAL since the keeper's A+A ruling (2026-08-16): every accepted binding holds; the list
  // order (canonical-first, then id) approximates claim order and fixes holders[0] = the
  // collision partner. The old first-wins narrowing (and its skip note) is retired.
  for (const l of labels) claimName(state.names, l.textNorm!, l.id)
  // live entries whose name no label carries (imports predating the labels layer) hold their own
  for (const a of live.acts) {
    if (a.kind !== "ENTRY" || !a.name) continue
    const act = state.acts[a.id]
    if (isDead(act.status) || !act.nameNorm) continue
    if (!nameHolders(state.names, act.nameNorm).length) claimName(state.names, act.nameNorm, a.id)
  }

  for (const h of live.holdbacks) {
    const act = state.acts[h.targetId]
    if (!act) {
      skip("holdback", h.targetId, "holdback of an unimported act")
      continue
    }
    act.holdback = { heldBase: BigInt(h.heldBase), released: h.released }
  }

  // ── the markets ─────────────────────────────────────────────────────────────
  for (const v of live.openVotes) {
    const fp = fpOf.get(`${v.voterType}:${v.voterId}`)
    if (!fp || !state.actors[fp]) {
      skip("vote", `${v.targetType}:${v.targetId}`, `voter ${v.voterType}:${v.voterId} has no chain key`)
      continue
    }
    const key = targetKey(v.targetType, v.targetId)
    ;(state.votes[key] ??= {})[fp] = { dir: v.dir, stakeMilli: milli(v.stake), ts: v.ts }
  }
  // committed rep and the judging-population clock are DERIVED, never copied
  for (const key of Object.keys(state.votes)) {
    for (const fp of Object.keys(state.votes[key])) {
      state.actors[fp].openStakeMilli += state.votes[key][fp].stakeMilli
      const ts = state.votes[key][fp].ts
      if (!state.actors[fp].lastVoteTs || ts > state.actors[fp].lastVoteTs!) state.actors[fp].lastVoteTs = ts
    }
  }
  for (const j of live.judgeActivity) {
    const fp = fpOf.get(`${j.voterType}:${j.voterId}`)
    if (!fp || !state.actors[fp]) continue
    if (!state.actors[fp].lastVoteTs || j.lastVoteTs > state.actors[fp].lastVoteTs!) state.actors[fp].lastVoteTs = j.lastVoteTs
  }

  for (const s of live.openStakes) {
    const key = targetKey(s.targetType, s.targetId)
    const stake: Stake = { fp: s.fingerprint, side: s.side, amountBase: BigInt(s.amountBase), status: "OPEN", payoutBase: 0n, placedSeq: 0 }
    ;(state.stakes[key] ??= []).push(stake)
    state.supply.escrowPoolBase += stake.amountBase
    if (!state.actors[s.fingerprint]) skip("stake", `${key}`, `staker ${s.fingerprint} unregistered — payout would strand`)
  }

  for (const c of live.pendingChallenges) {
    const authorFp = fpOf.get(`${c.authorType}:${c.authorId}`) ?? UNATTRIBUTED
    state.challenges[c.id] = {
      id: c.id, targetType: c.targetType, targetId: c.targetId,
      mode: c.mode === "REPLACE" ? "REPLACE" : "STRIKE",
      ...(c.mode === "REPLACE" && c.replacementSpec ? { replacementSpec: c.replacementSpec } : {}),
      authorFp, status: "PENDING", filedSeq: 0,
      // Law 31b-ii state, carried rather than defaulted: a screen that has spent its one reset
      // must arrive having spent it, or the core will reset a market the live system parks.
      ...(c.humanResets ? { humanResets: c.humanResets } : {}),
      ...(c.parked ? { parked: true } : {}),
    }
  }
  for (const r of live.liveRaids) {
    state.raids[r.id] = {
      id: r.id, targetType: r.targetType, targetId: r.targetId,
      status: r.status as "SCREEN" | "COALITION" | "COURT",
      openedByFp: r.openedByFp,
      frozenAttestBase: r.frozenAttestBase != null ? BigInt(r.frozenAttestBase) : null,
      advancedTs: r.advancedAt ?? null,
      ...(r.humanResets ? { humanResets: r.humanResets } : {}),
      ...(r.parked ? { parked: true } : {}),
    }
  }

  for (const f of live.openFlags) {
    const fp = fpOf.get(`${f.flaggerType}:${f.flaggerId}`)
    if (!fp || !state.actors[fp]) {
      skip("flag", f.targetId, `flagger ${f.flaggerType}:${f.flaggerId} has no chain key`)
      continue
    }
    ;(state.flags[f.targetId] ??= {})[fp] = { weightMilli: milli(f.weight), ts: f.ts ?? live.ts }
  }

  let nudgeN = 0
  for (const n of live.activeNudges) {
    const act = state.acts[n.targetId]
    if (!act) {
      skip("nudge", n.targetId, "nudge on an unimported act")
      continue
    }
    const id = `nudge:import:${nudgeN++}`
    state.nudges[id] = {
      id, targetType: n.targetType, targetId: n.targetId,
      identityFp: `import:${n.identityHash}`,
      snapshot: actSnapshot(state, act), // recomputed in CORE's format — the return diff works from day one
      placedTs: n.placedTs, status: "ACTIVE",
    }
  }

  // ── the baseline ────────────────────────────────────────────────────────────
  let sumBal = 0n
  let sumRep = 0n
  for (const fp of Object.keys(state.actors)) {
    sumBal += state.actors[fp].balanceBase
    sumRep += state.actors[fp].repMilli
  }
  state.supply.coinMintedBase = sumBal + state.supply.escrowPoolBase
  if (sumRep >= 0n) state.supply.repMintedMilli = sumRep
  else state.supply.repBurnedMilli = -sumRep

  report.counts = {
    actors: Object.keys(state.actors).length,
    houses: Object.keys(state.houses).length,
    acts: Object.keys(state.acts).length,
    names: Object.keys(state.names).length,
    voteMarkets: Object.keys(state.votes).length,
    stakeTargets: Object.keys(state.stakes).length,
    challenges: Object.keys(state.challenges).length,
    raids: Object.keys(state.raids).length,
    flags: Object.keys(state.flags).length,
    nudges: Object.keys(state.nudges).length,
    skipped: report.skipped.length,
  }

  // a genesis that lies is worse than no genesis — the builder proves its own output
  const violations = checkInvariants(state)
  if (violations.length) {
    throw new Error(`imported state violates invariants — refusing to seed a lying genesis:\n  ${violations.join("\n  ")}`)
  }
  return { state, report }
}
