import { describe, it, expect } from "vitest"
import { createHash, generateKeyPairSync, sign as edSign } from "node:crypto"
import { LogSim, sigPayload } from "../sequencer"
import { fingerprintOf, realVerifier, verifyLog } from "../verify"
import type { Candidate } from "../types"

/** The real ed25519 door — same crypto discipline as systema-chain (DER/spki, sha256 fp). */

function keypair() {
  const pair = generateKeyPairSync("ed25519")
  const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")
  const sign = (payload: string) => edSign(null, Buffer.from(payload), pair.privateKey).toString("base64")
  return { publicKey, fingerprint: fingerprintOf(publicKey), sign }
}

const T0 = "2027-05-01T00:00:00.000Z"

function signedWorld(extraDials: Record<string, number | string | boolean> = {}) {
  const gov = keypair()
  const court = keypair()
  const seq = keypair()
  const sim = new LogSim(
    {
      ts: T0,
      keys: { court: court.fingerprint, governance: gov.fingerprint, sequencer: seq.fingerprint },
      dials: { A7_ACTIVE: false, ...extraDials },
      systemKeys: [
        { fingerprint: court.fingerprint, publicKey: court.publicKey, label: "court" },
        { fingerprint: gov.fingerprint, publicKey: gov.publicKey, label: "governance" },
        { fingerprint: seq.fingerprint, publicKey: seq.publicKey, label: "sequencer" },
      ],
    },
    () => true, // door verifier swapped in per-test below
  )
  return { sim, gov, court, seq }
}

const signed = (kp: ReturnType<typeof keypair>, kind: string, payload: Record<string, unknown>): Candidate => {
  const c: Candidate = { kind, v: 1, actor: kp.fingerprint, payload, sig: "" }
  c.sig = kp.sign(sigPayload(c))
  return c
}

describe("the real sequencer door", () => {
  it("accepts a first-time outside attester without registering an economic actor", () => {
    const { sim } = signedWorld()
    ;(sim as unknown as { verifySig: (c: Candidate) => boolean }).verifySig = realVerifier(() => sim.state)
    const guest = keypair()
    const record = JSON.stringify({ source: "outside", fact: 1 })
    const payload = {
      actId: "outside-fact-1",
      actHash: createHash("sha256").update(record).digest("hex"),
      publicKey: guest.publicKey,
      record,
    }
    const r = sim.submit(signed(guest, "ATTESTATION", payload), "2027-05-01T00:01:00.000Z")
    expect(r.accepted).toBe(true)
    expect(sim.state.actors[guest.fingerprint]).toBeUndefined()
    expect(sim.state.attestations["outside-fact-1"]).toMatchObject({ fp: guest.fingerprint, inline: true })
  })

  it("refuses an inline attestation whose record does not produce its claimed hash", () => {
    const { sim } = signedWorld()
    ;(sim as unknown as { verifySig: (c: Candidate) => boolean }).verifySig = realVerifier(() => sim.state)
    const guest = keypair()
    const payload = {
      actId: "outside-fact-mismatch",
      actHash: createHash("sha256").update("the claimed bytes").digest("hex"),
      publicKey: guest.publicKey,
      record: "different bytes",
    }
    const r = sim.submit(signed(guest, "ATTESTATION", payload), "2027-05-01T00:01:00.000Z")
    expect(r.accepted).toBe(false)
    expect(r.reason).toBe("record does not hash to actHash")
    expect(sim.state.attestations["outside-fact-mismatch"]).toBeUndefined()
  })

  it("accepts genuine signatures, refuses tampering and imposters", () => {
    const { sim, court, gov } = signedWorld()
    const door = realVerifier(() => sim.state)

    const human = keypair()
    const found = signed(human, "HOUSE_FOUNDED", {
      houseId: "h1", label: "house", credentialHash: "cred", credentialKind: "uniqueness", publicKey: human.publicKey,
    })
    expect(door(found)).toBe(true) // self-registering: the key rides the payload, bound by fingerprint

    const tampered = { ...found, payload: { ...found.payload, label: "forged" } }
    expect(door(tampered)).toBe(false) // one changed byte of payload breaks the signature

    const imposter = { ...found, actor: gov.fingerprint }
    expect(door(imposter)).toBe(false) // a signature only counts under ITS key

    const anchor = signed(court, "LAW_ANCHORED", { lawId: "law-1", docHash: "d" })
    expect(door(anchor)).toBe(true) // system keys verify via the GENESIS roster
  })

  it("verifyLog re-proves a signed history end to end — and names the first lie", () => {
    const { sim, court, seq: seqKp } = signedWorld()
    ;(sim as unknown as { verifySig: (c: Candidate) => boolean }).verifySig = realVerifier(() => sim.state)

    const human = keypair()
    let t = Date.parse(T0)
    const at = () => new Date((t += 60_000)).toISOString()
    expect(sim.submit(signed(human, "HOUSE_FOUNDED", { houseId: "h1", label: "house", credentialHash: "c1", credentialKind: "uniqueness", publicKey: human.publicKey }), at()).accepted).toBe(true)
    const agent = keypair()
    expect(sim.submit(signed(agent, "AGENT_MINTED", { agentId: "a1", houseId: "h1", label: "a1", modelFamily: "t", publicKey: agent.publicKey }), at()).accepted).toBe(true)
    expect(sim.submit(signed(agent, "ACT_FILED", { actKind: "ENTRY", actId: "e1", contentHash: "ch", name: "construct", scope: "s" }), at()).accepted).toBe(true)
    expect(sim.submit(signed(court, "COURT_RULING", { targetId: "e1", ruling: "ACCEPTED" }), at()).accepted).toBe(true)
    expect(sim.submit(signed(seqKp, "TICK", {}), at()).accepted).toBe(true)

    expect(verifyLog(sim.events, { sigs: true })).toMatchObject({ valid: true, events: 6 })

    // a rewritten payload fails at its seq — hash first, and the signature check would too
    const doctored = sim.events.map(e => e.seq === 3 ? { ...e, payload: { ...e.payload, name: "rewritten" } } : e)
    const verdict = verifyLog(doctored, { sigs: true })
    expect(verdict.valid).toBe(false)
    expect(verdict.failedAt).toBe(3)
    expect(verdict.reason).toContain("hash mismatch")
  })
})

/**
 * ENFORCEMENT IS AN ERA, NOT A SWITCH (SIGS_FROM_SEQ, 2026-08-18).
 *
 * For a day every event carried a real signature and nothing verified one: the writer still ran
 * LogSim's default stub, a function that returns true. Signing without checking is theatre, and
 * a dial that reads as "enforcement, currently off" while nothing consults it is worse than
 * theatre — it is a false statement about the system's own guarantees.
 *
 * The rule has to be era-aware in BOTH directions. Below the seq, the custodial era stands as it
 * was lived — refusing it now would reject the record for obeying the rule in force at the time.
 * At and above it, an unverifiable event must never become an event.
 */
describe("signature enforcement from a seq", () => {
  const enforcing = (sim: LogSim, from: number) => (c: Candidate) => {
    const st = sim.state
    const dial = Number(st.dials.SIGS_FROM_SEQ ?? from)
    if (!dial || st.seq + 1 < dial) return true      // the era before enforcement
    return realVerifier(() => st)(c)
  }

  it("lets the custodial era stand and refuses the unsigned once the seq arrives", () => {
    const { sim, gov } = signedWorld()
    const stranger = keypair()

    // Enforcement begins at seq 3. Everything below it is judged by the rule of its own time.
    ;(sim as unknown as { verifySig: (c: Candidate) => boolean }).verifySig = enforcing(sim, 3)
    sim.state.dials.SIGS_FROM_SEQ = 3

    // seq 1 — no signature at all, and the door lets it through: this is what the whole
    // shadow era looked like, and history is not re-judged.
    const unsignedEarly: Candidate = {
      kind: "LAW_ANCHORED", v: 1, actor: gov.fingerprint,
      payload: { lawId: "law-1", docHash: "a".repeat(64) }, sig: "shadow",
    }
    expect(sim.submit(unsignedEarly, T0).accepted).toBe(true)

    // seq 2 — still below the line.
    expect(sim.submit({ ...unsignedEarly, payload: { lawId: "law-2", docHash: "b".repeat(64) } }, T0).accepted).toBe(true)

    // seq 3 — the era begins. The same shape of event is now refused for being unsigned.
    const unsignedAtLine: Candidate = {
      kind: "LAW_ANCHORED", v: 1, actor: gov.fingerprint,
      payload: { lawId: "law-3", docHash: "c".repeat(64) }, sig: "shadow",
    }
    expect(sim.submit(unsignedAtLine, T0).accepted).toBe(false)

    // ...and a genuine signature from the same office passes at the same seq.
    expect(sim.submit(signed(gov, "LAW_ANCHORED", { lawId: "law-3", docHash: "c".repeat(64) }), T0).accepted).toBe(true)

    // An imposter with a real key but no standing is refused on the key, not the signature.
    expect(sim.submit(signed(stranger, "LAW_ANCHORED", { lawId: "law-4", docHash: "d".repeat(64) }), T0).accepted).toBe(false)
  })

  it("a stranger's replay enforces exactly what the door enforced", () => {
    // The dial rides in GENESIS, not in live state — and that distinction is the point. A
    // replay re-folds from the beginning, so a rule the operator only set in memory is a rule
    // no stranger can see. Enforcement has to be RECORDED to be enforceable, which is why it
    // turns on by DIAL_SET on the log and never by an env var or a hand-set field.
    // seq 1 is the FIRST submitted event, so the line goes there — set it to 2 and the
    // unsigned event below is lawfully exempt, which is the behaviour, not the bug (this test
    // asserted the wrong seq first and the code was right).
    const { sim, gov } = signedWorld({ SIGS_FROM_SEQ: 1 })
    ;(sim as unknown as { verifySig: (c: Candidate) => boolean }).verifySig = () => true          // a door that checks NOTHING…

    sim.submit({ kind: "LAW_ANCHORED", v: 1, actor: gov.fingerprint,
                 payload: { lawId: "law-1", docHash: "a".repeat(64) }, sig: "shadow" }, T0)

    // verifyLog must NOT take the door's word for it: the log is invalid because the law in
    // force at that seq required a signature the event does not carry.
    const v = verifyLog(sim.events)
    expect(v.valid).toBe(false)
    expect(v.failedAt).toBe(1)
  })
})
