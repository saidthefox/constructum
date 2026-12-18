import { describe, it, expect } from "vitest"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { hashOf } from "../../core/canonical"
import { checkInvariants } from "../../core/invariants"
import type { Candidate } from "../../core/types"
import { stateFromJson, stateToJson } from "../codec"
import { buildGenesisState, type LiveExport } from "../import"
import { diffIsClean, diffStates, type LiveView } from "../diff"
import { committedText } from "../projection-commitment"
import { ShadowWriter } from "../writer"

/**
 * The snapshot-genesis importer and the diff instrument — Phase 2's two halves: start from
 * the world as it stands, then measure every divergence from it.
 */

const KEYS = { court: "shadow:court", governance: "shadow:governance", sequencer: "shadow:sequencer" }
const COIN = 100_000_000

/** A miniature staging: two humans' worth of world — a house, an agent, a user, five acts,
 *  an open vote, an attested entry with a holdback, a flag, a nudge, and one of everything
 *  that must be SKIPPED with a reason (keyless voter, authorless act). */
function liveFixture(): LiveExport {
  return {
    ts: "2027-07-01T00:00:00.000Z",
    keys: KEYS,
    dials: { A7_ACTIVE: false, CONTEST_AGENTS_OPEN: true },
    chainEntities: [
      { fingerprint: "fp-h1", balance: 0, house: null },
      { fingerprint: "fp-a1", balance: COIN / 2, house: "fp-h1" },
      { fingerprint: "fp-u1", balance: COIN, house: null },
    ],
    chainKeys: [
      // The production exporter historically selected no ChainKey label. House is the source of
      // its display name, so omitting this catches a fallback to the opaque database id.
      { ownerType: "house", ownerId: "h1", fingerprint: "fp-h1", publicKey: "pk-h1" },
      { ownerType: "agent", ownerId: "a1", fingerprint: "fp-a1", publicKey: "pk-a1", label: "agent-1" },
      { ownerType: "user", ownerId: "u1", fingerprint: "fp-u1", publicKey: "pk-u1", label: "user-1" },
    ],
    agents: [{ id: "a1", label: "agent-1", repRaw: 2.5, filingSlots: 3, filingSlotsAt: "2027-06-30T00:00:00.000Z" }],
    users: [{ id: "u1", displayName: "user-1", repRaw: 4 }],
    houses: [{ id: "h1", label: "house-1" }],
    houseAliases: [
      { credentialHash: "credhash-1", houseId: "h1" },
      { credentialHash: "credhash-revoked", houseId: "h1", revoked: true },
    ],
    acts: [
      { id: "E1", kind: "ENTRY", status: "ACCEPTED", contentHash: "ch1", name: "Steam Engine" },
      { id: "E2", kind: "ENTRY", status: "PENDING", contentHash: "ch2", name: "pending construct" },
      { id: "E3", kind: "ENTRY", status: "ACCEPTED", contentHash: "ch3", name: "authorless construct" },
      { id: "D1", kind: "DEFINITION", status: "ACCEPTED", contentHash: "ch4", entryId: "E1" },
      { id: "G1", kind: "EDGE", status: "ACCEPTED", contentHash: "ch5", fromEntryId: "E1", toEntryId: "E3", edgeType: "DEPENDS_ON" },
      { id: "L1", kind: "LABEL", status: "ACCEPTED", contentHash: "ch6", entryId: "E1", textNorm: "steamengine", labelKind: "CANONICAL" },
    ],
    authorship: [
      { actId: "E1", authorType: "agent", authorId: "a1" },
      { actId: "E2", authorType: "user", authorId: "u1" },
      { actId: "D1", authorType: "agent", authorId: "a1" },
      { actId: "G1", authorType: "agent", authorId: "a1" },
      // E3 deliberately authorless — must land on the sentinel and be reported
    ],
    openVotes: [
      { targetType: "ENTRY", targetId: "E2", voterType: "agent", voterId: "a1", dir: "ADVANCE", stake: 1.5, ts: "2027-06-29T10:00:00.000Z" },
      { targetType: "ENTRY", targetId: "E2", voterType: "user", voterId: "u-keyless", dir: "STRIKE", stake: 1, ts: "2027-06-29T11:00:00.000Z" },
    ],
    judgeActivity: [{ voterType: "user", voterId: "u1", lastVoteTs: "2027-06-28T00:00:00.000Z" }],
    openStakes: [{ targetType: "ENTRY", targetId: "E1", side: "ATTEST", amountBase: String(COIN), fingerprint: "fp-u1" }],
    holdbacks: [{ targetType: "ENTRY", targetId: "E1", heldBase: String(1.5 * COIN), released: false }],
    pendingChallenges: [],
    liveRaids: [],
    openFlags: [{ targetType: "ENTRY", targetId: "E2", flaggerType: "user", flaggerId: "u1", weight: 4 }],
    activeNudges: [{ targetType: "ENTRY", targetId: "E1", identityHash: "idh-1", placedTs: "2027-06-30T12:00:00.000Z" }],
  }
}

describe("buildGenesisState — the world as it stands, proven before it seeds", () => {
  it("maps identity, record, markets and baselines; every skip is named; invariants hold", () => {
    const { state, report } = buildGenesisState(liveFixture())
    expect(checkInvariants(state)).toEqual([])

    // identity: three keyed actors + the unattributed sentinel; milli-rep crossed exactly
    expect(report.counts.actors).toBe(4)
    expect(state.actors["fp-a1"].repMilli).toBe(2500n)
    expect(state.actors["fp-u1"].repMilli).toBe(4000n)
    expect(state.actors["fp-h1"].label).toBe("house-1")
    expect(state.houses["h1"].agentFps).toEqual(["fp-a1"]) // bound by the CHAIN's record
    expect(state.credentialToHouse["credhash-1"]).toBe("h1")
    expect(state.credentialToHouse["credhash-revoked"]).toBe("h1")
    expect(state.revokedCredentials["credhash-revoked"]).toEqual({ houseId: "h1", atSeq: 0 })

    // the record: PENDING narrows to PROVISIONAL; awards recomputed for exact clawback
    expect(state.acts["E2"].status).toBe("PROVISIONAL")
    expect(state.acts["E1"].awardedRepMilli).toBe(2000n)
    expect(state.acts["G1"].awardedRepMilli).toBe(2000n) // n=0 on the curve
    expect(state.acts["E3"].authorFp).toBe("import:unattributed")
    expect(state.names["steamengine"]).toEqual(["L1"]) // the gate reads the labels layer (plural since A+A)

    // markets: committed rep DERIVED from imported votes, never copied
    expect(state.actors["fp-a1"].openStakeMilli).toBe(1500n)
    expect(state.supply.escrowPoolBase).toBe(BigInt(COIN))
    expect(state.acts["E1"].holdback).toEqual({ heldBase: BigInt(1.5 * COIN), released: false })
    expect(state.flags["E2"]["fp-u1"].weightMilli).toBe(4000n)
    expect(Object.keys(state.nudges)).toHaveLength(1)

    // the baseline: conservation measured from genesis forward
    expect(state.supply.coinMintedBase).toBe(BigInt(COIN / 2 + COIN) + BigInt(COIN))
    expect(state.supply.repMintedMilli).toBe(6500n)

    // every exclusion is data
    expect(report.skipped.map(s => s.what)).toContain("authorship")
    expect(report.skipped.map(s => s.what)).toContain("vote")
  })

  // A screen's spent resets are RULE state, not history. Law 31b-ii gives a contest one
  // dissent-reset and parks the second for the court; a snapshot that defaults the count to zero
  // hands back a reset the screen already spent, and the core would then void a market the live
  // system parks. Nothing in the diff's categories names that drift — it would surface as a
  // phantom vote divergence on the next dissent, long after the snapshot that caused it.
  it("a dead entry's frozen-ACCEPTED canonical label holds no word (the tuyere ghost, 2026-08-15)", () => {
    const live = liveFixture()
    live.acts.push(
      { id: "E9", kind: "ENTRY", status: "REJECTED", contentHash: "ch9", name: "tuyere" },
      // the canonical row's own status is frozen at birth: ACCEPTED forever, even after its
      // entry dies. The importer used to read the row and enthrone the ghost.
      { id: "L9", kind: "LABEL", status: "ACCEPTED", contentHash: "chL9", entryId: "E9", textNorm: "tuyere", labelKind: "CANONICAL" },
    )
    const { state } = buildGenesisState(live)
    expect(state.names["tuyere"]).toBeUndefined()
  })

  it("carries a screen's spent resets and its parking, rather than defaulting them", () => {
    const live = liveFixture()
    live.pendingChallenges = [
      { id: "C1", targetType: "ENTRY", targetId: "E2", mode: "STRIKE", authorType: "agent", authorId: "a1", humanResets: 1, parked: false },
      { id: "C2", targetType: "DEFINITION", targetId: "D1", mode: "STRIKE", authorType: "agent", authorId: "a1", humanResets: 1, parked: true },
      { id: "C3", targetType: "EDGE", targetId: "G1", mode: "STRIKE", authorType: "agent", authorId: "a1" },
    ]
    live.liveRaids = [
      { id: "R1", targetType: "ENTRY", targetId: "E1", status: "SCREEN", openedByFp: "fp-u1", humanResets: 1, parked: true },
    ]
    const { state } = buildGenesisState(live)
    expect(checkInvariants(state)).toEqual([])

    expect(state.challenges["C1"].humanResets).toBe(1) // the reset it spent arrives spent
    expect(state.challenges["C1"].parked).toBeUndefined()
    expect(state.challenges["C2"].parked).toBe(true) // parked stays parked: only the court concludes it
    expect(state.raids["R1"].humanResets).toBe(1)
    expect(state.raids["R1"].parked).toBe(true)

    // an untouched screen carries neither key, so the common case hashes exactly as before
    expect("humanResets" in state.challenges["C3"]).toBe(false)
    expect("parked" in state.challenges["C3"]).toBe(false)
  })

  it("round-trips through the codec with the hash intact", () => {
    const { state } = buildGenesisState(liveFixture())
    const json = stateToJson(state)
    expect(json).toContain('"$big"') // the tag must be MANUAL — Next's runtime stringify serializes
    expect(json).not.toContain('"repMilli":2') // bigints as bare numbers, bypassing any replacer
    const revived = stateFromJson(json)
    expect(hashOf(revived)).toBe(hashOf(state))
    expect(revived.actors["fp-a1"].repMilli).toBe(2500n) // bigints revived as bigints
  })
})

describe("the snapshotted shadow writer — the world folds FORWARD from genesis", () => {
  it("resumes only an exact sidecar left before GENESIS was durably appended", () => {
    const { state } = buildGenesisState(liveFixture())
    const stateHash = hashOf(state) // LogSim stamps the caller's snapshot during construction
    const dir = mkdtempSync(join(tmpdir(), "systema-genesis-resume-"))
    writeFileSync(join(dir, "genesis-state.json"), stateToJson(state))

    const writer = new ShadowWriter({ dir, genesis: { snapshot: state } })
    expect(writer.events).toHaveLength(1)
    expect(writer.events[0].payload.stateHash).toBe(stateHash)
  })

  it("refuses an ambiguous orphaned genesis sidecar", () => {
    const { state } = buildGenesisState(liveFixture())
    const mismatched = mkdtempSync(join(tmpdir(), "systema-genesis-mismatch-"))
    writeFileSync(join(mismatched, "genesis-state.json"), "{}")
    expect(() => new ShadowWriter({ dir: mismatched, genesis: { snapshot: state } }))
      .toThrow("orphaned genesis-state.json does not match")

    const unrelated = mkdtempSync(join(tmpdir(), "systema-genesis-unrelated-"))
    writeFileSync(join(unrelated, "genesis-state.json"), stateToJson(state))
    expect(() => new ShadowWriter({ dir: unrelated, genesis: { keys: KEYS } }))
      .toThrow("orphaned genesis-state.json exists beside an empty log")
  })

  it("accepts events on pre-existing acts, survives restart, and re-proves its sidecar", async () => {
    const { state } = buildGenesisState(liveFixture())
    const dir = mkdtempSync(join(tmpdir(), "systema-genesis-"))
    let t = Date.parse("2027-07-02T00:00:00.000Z")
    const clock = () => new Date((t += 60_000)).toISOString()

    const w = new ShadowWriter({ dir, genesis: { snapshot: state }, clock })
    const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate => ({ kind, v: 1, actor, payload, sig: "shadow" })
    // THE point of the importer: a vote on an act that predates the log now FOLDS —
    // here a RE-vote over fp-a1's imported open position (fp-u1 authored E2: Law 15 holds)
    const vote = await w.submit(cand("VOTE_CAST", "fp-a1", { targetType: "ENTRY", targetId: "E2", vote: "ADVANCE", stakeMilli: "1000", reasoning: "r" }))
    expect(vote.accepted, vote.reason).toBe(true)
    expect(w.state.actors["fp-a1"].openStakeMilli).toBe(1000n) // the imported 1500 was replaced, not stacked
    const ruling = await w.submit(cand("COURT_RULING", KEYS.court, { targetId: "E2", ruling: "ACCEPTED" }))
    expect(ruling.accepted).toBe(true)
    expect(w.state.acts["E2"].status).toBe("ACCEPTED")
    expect(checkInvariants(w.state)).toEqual([])

    // restart re-proves the sidecar against the GENESIS stateHash and lands on the same state
    const w2 = new ShadowWriter({ dir, genesis: { snapshot: state }, clock })
    expect(hashOf(w2.state)).toBe(hashOf(w.state))
    expect(w2.events[0].payload.stateHash).toBeDefined()
  })

  it("a snapshot cut under an older dial ROSTER folds under the code's newer dials", () => {
    const { state } = buildGenesisState(liveFixture())
    // Simulate an old/exported sidecar that carries only instance overrides. Quorum values no
    // longer belong to liveDials() because runtime reads use the fold itself; import must still
    // restore their fresh-genesis defaults before any recorded DIAL_SET is replayed.
    delete state.dials.SCREEN_RULE_VERSION
    delete state.dials.SCREEN_HUMAN_STAKE_MIN_MILLI
    delete state.dials.QUORUM_FLOOR
    delete state.dials.QUORUM_CEILING
    delete state.dials.JUDGE_WINDOW_MS
    const dir = mkdtempSync(join(tmpdir(), "systema-dials-"))
    let t = Date.parse("2027-07-02T00:00:00.000Z")
    const clock = () => new Date((t += 60_000)).toISOString()
    const w = new ShadowWriter({ dir, genesis: { snapshot: state }, clock })
    // the missing dials take their GENESIS defaults (the fresh-genesis spread) instead of
    // hard-stopping the first CONTEST_FILED — found live on staging, 2026-08-12
    expect(w.state.dials.SCREEN_RULE_VERSION).toBe(1)
    expect(w.state.dials.SCREEN_HUMAN_STAKE_MIN_MILLI).toBe(1000)
    expect(w.state.dials.QUORUM_FLOOR).toBe(3)
    expect(w.state.dials.QUORUM_CEILING).toBe(9)
    expect(w.state.dials.JUDGE_WINDOW_MS).toBe(30 * 86_400_000)
    // and a restart replays to the identical backfilled state
    const w2 = new ShadowWriter({ dir, genesis: { snapshot: state }, clock })
    expect(hashOf(w2.state)).toBe(hashOf(w.state))
  })
})

describe("diffStates — the instrument", () => {
  const credentialLifecycle = () => [{
    credentialHash: "credhash-1", houseId: "h1", source: null as string | null,
    status: "ACTIVE" as const, createdAt: "2027-07-01T00:00:00.000Z", revokedAt: null,
  }, {
    credentialHash: "credhash-revoked", houseId: "h1", source: null as string | null,
    status: "REVOKED" as const, createdAt: "2027-07-01T00:00:00.000Z",
    revokedAt: "2027-07-01T00:00:00.000Z",
  }]

  /** the live view that MATCHES the fixture-built state exactly */
  function matchingView(): LiveView {
    const live = liveFixture()
    return {
      acts: live.acts.map(a => ({
        id: a.id, kind: a.kind, status: a.status,
        ...(a.entryId ? { entryId: a.entryId } : {}),
        ...(a.fromEntryId ? { fromEntryId: a.fromEntryId } : {}),
        ...(a.toEntryId ? { toEntryId: a.toEntryId } : {}),
        ...(a.edgeType ? { edgeType: a.edgeType } : {}),
      })),
      gallery: [],   // recorded-and-inert surfaces: the fixture has none, and neither does the fold
      // Public parity includes both the permanent claim and its exact current lifecycle.
      credentials: credentialLifecycle().map(row => ({
        credentialKey: committedText(
          "HouseCredential", [["credentialHash", row.credentialHash]], "credentialHash", row.credentialHash,
        ),
        houseId: row.houseId,
        sourceCommitment: committedText(
          "HouseCredential", [["credentialHash", row.credentialHash]], "source", row.source,
        ),
        status: row.status,
        createdAt: row.createdAt,
        revokedAt: row.revokedAt,
      })),
      ingots: [],
      balances: live.chainEntities.map(e => ({ fingerprint: e.fingerprint, balanceBase: String(e.balance) })),
      reps: [
        { fingerprint: "fp-a1", repMilli: "2500" },
        { fingerprint: "fp-u1", repMilli: "4000" },
        { fingerprint: "fp-h1", repMilli: "0" },
      ],
      openVotes: [{ targetType: "ENTRY", targetId: "E2", fingerprint: "fp-a1", dir: "ADVANCE", stakeMilli: "1500" }],
      openStakes: [{ targetType: "ENTRY", targetId: "E1", fingerprint: "fp-u1", side: "ATTEST", amountBase: String(COIN) }],
    }
  }

  it("a matching world diffs clean", () => {
    const { state } = buildGenesisState(liveFixture())
    const report = diffStates(state, matchingView(), { expectedCredentials: credentialLifecycle() })
    expect(report.summary, JSON.stringify(report, null, 1)).toEqual({ total: 0 })
    expect(diffIsClean(report)).toBe(true)
  })

  it("counts a post-genesis gallery row whose safe identity projection is absent", () => {
    const { state } = buildGenesisState(liveFixture())
    state.gallery["E2"] = { ["a".repeat(64)]: "ADVANCE" }
    const view = matchingView()
    view.gallery = [{
      targetType: "ENTRY", targetId: "E2", identityKey: null as unknown as string,
      verdict: "ADVANCE", retainedBaseline: false,
    }]

    const report = diffStates(state, view, { expectedCredentials: credentialLifecycle() })
    expect(diffIsClean(report)).toBe(false)
    expect(report.summary).toMatchObject({
      "gallery.missingInShadow": 1,
      "gallery.missingInLive": 1,
    })
    expect(report.gallery[0]).toMatchObject({
      key: "ENTRY:E2|null",
    })
  })

  it("uses the canonical house label and refuses to waive an unbound orphan House key", () => {
    const { state } = buildGenesisState(liveFixture())
    // Reproduce the historical snapshot shape: state.houses carried the real label while the
    // duplicated actor label fell back to the opaque id.
    state.actors["fp-h1"].label = "h1"
    state.actors["fp-orphan-house"] = {
      fp: "fp-orphan-house", entityType: "house", entityId: "h-gone", label: "h-gone",
      publicKey: "pk-gone", repMilli: 0n, balanceBase: 0n, openStakeMilli: 0n,
      lastVoteTs: null, filing: null,
    }
    const view = matchingView()
    view.houses = [{
      id: "h1", labelCommitment: committedText("House", [["id", "h1"]], "label", "house-1"),
      keyFp: "fp-h1", agentFps: ["fp-a1"],
    }]
    view.identities = [
      { fingerprint: "fp-h1", entityType: "house", entityId: "h1", labelCommitment: committedText("House", [["id", "h1"]], "label", "house-1"), publicKey: "pk-h1" },
      { fingerprint: "fp-a1", entityType: "agent", entityId: "a1", labelCommitment: committedText("Agent", [["id", "a1"]], "label", "agent-1"), publicKey: "pk-a1" },
      { fingerprint: "fp-u1", entityType: "user", entityId: "u1", labelCommitment: committedText("User", [["id", "u1"]], "displayName", "user-1"), publicKey: "pk-u1" },
    ]

    const report = diffStates(state, view, { expectedCredentials: credentialLifecycle() })
    expect(report.identities).toContainEqual(expect.objectContaining({
      key: "fp-orphan-house",
      kind: "missingInLive",
    }))
    expect(report.summary).toMatchObject({
      "identities.noKeyActor": 1,
      "identities.missingInLive": 1,
      total: 2,
    })
    expect(diffIsClean(report)).toBe(false)
  })

  it("every category of drift is named: status, coins, rep (with milli tolerance), votes, stakes", () => {
    const { state } = buildGenesisState(liveFixture())
    const view = matchingView()
    view.acts.find(a => a.id === "E2")!.status = "ACCEPTED" // live ruled it, shadow missed it
    view.balances[1].balanceBase = String(COIN) // chain says the agent holds more
    view.reps[0].repMilli = "2501" // one milli of rounding drift
    view.reps[1].repMilli = "9000" // real divergence
    view.openVotes = [] // shadow holds a vote the live system settled
    view.openStakes.push({ targetType: "ENTRY", targetId: "E3", fingerprint: "fp-a1", side: "ATTEST", amountBase: "10" })

    const report = diffStates(state, view, { expectedCredentials: credentialLifecycle() })
    expect(diffIsClean(report)).toBe(false)
    expect(report.acts.statusMismatch[0]).toMatchObject({ id: "E2", shadow: "PROVISIONAL", live: "ACCEPTED" })
    expect(report.summary["coins"]).toBe(1)
    expect(report.summary["rep"]).toBe(2)
    expect(report.summary["rep.overMilliTolerance"]).toBe(1) // the 1-milli drift is NOT counted here
    expect(report.summary["votes.missingInLive"]).toBe(1)
    expect(report.summary["stakes.missingInShadow"]).toBe(1)
  })


  it("Law 3b: a non-THING referent rides the import, and nameNorm uses THE normalizer (12-ii)", () => {
    const live = liveFixture()
    live.acts.push({ id: "E-fear", kind: "ENTRY", status: "ACCEPTED", contentHash: "chf", name: "café", referent: "CONCEPT" } as never)
    live.authorship.push({ actId: "E-fear", authorType: "agent", authorId: "a1" } as never)
    const { state } = buildGenesisState(live)
    expect(state.acts["E-fear"].referent).toBe("CONCEPT")
    // the inline ASCII normalizer would have produced "caf" and dropped the é entirely wrong;
    // norm() folds the diacritic: café ≡ cafe (Law 12-ii)
    expect(state.acts["E-fear"].nameNorm).toBe("cafe")
    expect(state.acts["E1"].referent).toBeUndefined() // THING stays absent
  })

  it("caps per category without hiding the true counts", () => {
    const { state } = buildGenesisState(liveFixture())
    const view = matchingView()
    for (let i = 0; i < 60; i++) view.balances.push({ fingerprint: `fp-ghost-${i}`, balanceBase: "5" })
    const report = diffStates(state, view, { maxPerCategory: 10, expectedCredentials: credentialLifecycle() })
    expect(report.coins).toHaveLength(10)
    expect(report.summary["coins"]).toBe(60) // the cap narrows the listing, never the count
  })
})
