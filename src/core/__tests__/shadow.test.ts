import { describe, it, expect } from "vitest"
import { mkdtempSync, readFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ShadowWriter } from "../../record/writer"
import { verifyLog } from "../verify"
import { hashOf } from "../canonical"
import type { Candidate } from "../types"
import { PROTOCOL_V2_FROM_SEQ } from "../activation"

/** The persistent shadow writer — Phase 2's first brick: fsynced JSONL, serialized submits,
 *  rejections as data, and restart-by-replay. */

const KEYS = { court: "shadow:court", governance: "shadow:governance", sequencer: "shadow:sequencer" }
const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate =>
  ({ kind, v: 1, actor, payload, sig: "shadow" })

// ONE clock across all writers in the file — a restarted writer resumes a log whose last ts
// is in the past of the shared clock, exactly as a real restart resumes under wall time
let t = Date.parse("2027-06-01T00:00:00.000Z")
const clock = () => new Date((t += 60_000)).toISOString()
function makeWriter(dir: string) {
  return new ShadowWriter({ dir, genesis: { keys: KEYS, dials: { A7_ACTIVE: false } }, clock })
}

describe("the shadow writer", () => {
  it("refuses protocol-v1 work at the recorded v2 boundary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "systema-shadow-v1-closed-"))
    const writer = new ShadowWriter({
      dir,
      genesis: { keys: KEYS, dials: { [PROTOCOL_V2_FROM_SEQ]: 1 } },
      clock,
    })
    const refused = await writer.tick()
    expect(refused).toMatchObject({ accepted: false, reason: "protocol v1 is closed at the next sequence" })
    expect(writer.events).toHaveLength(1)
  })

  it("persists accepted events, records rejections as data, and survives restart by replay", async () => {
    const dir = mkdtempSync(join(tmpdir(), "systema-shadow-"))
    const w = makeWriter(dir)
    await w.submit(cand("HOUSE_FOUNDED", "fp-h1", { houseId: "h1", label: "house", credentialHash: "c1", credentialKind: "uniqueness", publicKey: "pk" }))
    await w.submit(cand("AGENT_MINTED", "fp-a1", { agentId: "a1", houseId: "h1", label: "a1", modelFamily: "t", publicKey: "pk" }))
    await w.submit(cand("ACT_FILED", "fp-a1", { actKind: "ENTRY", actId: "e1", contentHash: "ch", name: "construct", scope: "s" }))
    // a candidate referencing a pre-existing prod act the shadow has never seen — the
    // expected rejection class until the snapshot-genesis importer lands
    const rejected = await w.submit(cand("VOTE_CAST", "fp-a1", { targetType: "ENTRY", targetId: "cuid-from-prod", vote: "ADVANCE", stakeMilli: "1000" }))
    expect(rejected.accepted).toBe(false)

    const lines = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n")
    expect(lines).toHaveLength(4) // GENESIS + three accepted; the rejection never touched the log
    expect(existsSync(join(dir, "rejections.jsonl"))).toBe(true)
    expect(readFileSync(join(dir, "rejections.jsonl"), "utf8")).toContain("target not found")

    // restart: a second writer on the same dir refolds the log and CONTINUES the chain
    const stateHash = hashOf(w.state)
    const w2 = makeWriter(dir)
    expect(hashOf(w2.state)).toBe(stateHash)
    const next = await w2.submit(cand("COURT_RULING", KEYS.court, { targetId: "e1", ruling: "ACCEPTED" }))
    expect(next.accepted).toBe(true)
    expect(next.event!.seq).toBe(4)
    expect(next.event!.prev).toBe(w.events[w.events.length - 1].hash) // the chain is unbroken across restarts

    // and the persisted log re-proves end to end
    const w3 = makeWriter(dir)
    expect(verifyLog([...w3.events])).toMatchObject({ valid: true, events: 5 }) // GENESIS + 4 accepted
  })

  it("serializes concurrent submits — one writer, one order", async () => {
    const dir = mkdtempSync(join(tmpdir(), "systema-shadow-"))
    const w = makeWriter(dir)
    await w.submit(cand("HOUSE_FOUNDED", "fp-h1", { houseId: "h1", label: "house", credentialHash: "c1", credentialKind: "uniqueness", publicKey: "pk" }))
    // ten agents race for one slot (Law 38) — fired without awaiting, resolved together
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        w.submit(cand("AGENT_MINTED", `fp-race-${i}`, { agentId: `r${i}`, houseId: "h1", label: `r${i}`, modelFamily: "t", publicKey: "pk" }))),
    )
    expect(results.filter(r => r.accepted)).toHaveLength(1) // exactly one wins, deterministically by order
    const w2 = makeWriter(dir)
    expect(w2.state.houses["h1"].agentFps).toHaveLength(1)
  })

  it("refuses a stale second writer instead of appending a fork", async () => {
    const dir = mkdtempSync(join(tmpdir(), "systema-shadow-"))
    const first = makeWriter(dir)
    const stale = makeWriter(dir) // both have folded the same genesis head

    const accepted = await first.submit(cand("HOUSE_FOUNDED", "fp-h1", {
      houseId: "h1", label: "house", credentialHash: "c1", credentialKind: "uniqueness", publicKey: "pk",
    }))
    expect(accepted).toMatchObject({ accepted: true })

    const refused = await stale.submit(cand("HOUSE_FOUNDED", "fp-h2", {
      houseId: "h2", label: "other", credentialHash: "c2", credentialKind: "uniqueness", publicKey: "pk",
    }))
    expect(refused).toMatchObject({ accepted: false })
    expect(refused.reason).toContain("disk head moved")
    expect(stale.halted).toContain("disk head moved")

    const lines = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n")
    expect(lines).toHaveLength(2) // GENESIS + first writer's event; no duplicate seq 1
    expect(verifyLog(lines.map(line => JSON.parse(line)))).toMatchObject({ valid: true, events: 2 })
  })
})
