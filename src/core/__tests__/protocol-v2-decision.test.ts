import { generateKeyPairSync, sign as edSign } from "node:crypto"
import { describe, expect, it } from "vitest"
import { sha256, stateHashOf } from "../canonical"
import { checkInvariants } from "../invariants"
import { ClosedV2Harness, decideV2, verifyDecisionV2 } from "../protocol-v2"
import { commandSignaturePayloadV2, verifyEnvelopeChain } from "../protocol"
import { fold, validate } from "../reducer"
import { LogSim } from "../sequencer"
import type { Candidate, CommandEnvelopeV2 } from "../types"
import { ed25519Verify, fingerprintOf } from "../verify"

const T0 = "2027-01-01T00:00:00.000Z"
const RULESET = "4504cc55b354ec2d6f834f8e938aa0fe2faa5c01f200445b80e48d4005e49a55"

function keypair() {
  const pair = generateKeyPairSync("ed25519")
  const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")
  return { pair, publicKey, fingerprint: fingerprintOf(publicKey) }
}

function signed(
  kp: ReturnType<typeof keypair>,
  id: string,
  command: string,
  payload: Record<string, unknown>,
): CommandEnvelopeV2 {
  const unsigned: Omit<CommandEnvelopeV2, "sig"> = {
    protocol: 2, id, command, v: 1, actor: kp.fingerprint, payload,
  }
  return {
    ...unsigned,
    sig: edSign(null, Buffer.from(commandSignaturePayloadV2(unsigned)), kp.pair.privateKey).toString("base64"),
  }
}

describe("closed protocol-v2 decisions", () => {
  it("keeps ordinary definitions to one live carving while leaving rejected retries open", () => {
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false },
    })
    const submit = (kind: string, actor: string, payload: Record<string, unknown>) => {
      const result = sim.submit({ kind, v: 1, actor, payload, sig: "fixture" }, T0)
      expect(result.accepted, result.reason).toBe(true)
    }
    submit("HOUSE_FOUNDED", "house", { houseId: "h1", label: "house", credentialHash: "cred", credentialKind: "uniqueness", publicKey: "pk" })
    submit("AGENT_MINTED", "agent", { agentId: "a1", houseId: "h1", label: "agent", modelFamily: "test", publicKey: "apk" })
    submit("ACT_FILED", "agent", { actKind: "ENTRY", actId: "e1", contentHash: "entry", name: "carving", scope: "s" })
    submit("COURT_RULING", "court", { targetId: "e1", ruling: "ACCEPTED" })
    submit("ACT_FILED", "agent", { actKind: "DEFINITION", actId: "d1", contentHash: "d1", entryId: "e1", version: 1, body: "first carving" })

    const second = (id: string): CommandEnvelopeV2 => ({
      protocol: 2, id, command: "FileAct", v: 1, actor: "agent", sig: "fixture",
      payload: { actKind: "DEFINITION", actId: id, contentHash: id, entryId: "e1", version: 2, body: "another carving" },
    })
    expect(decideV2(sim.state, second("d2"), T0)).toMatchObject({
      accepted: false,
      reason: expect.stringContaining("provisional definition d1"),
      facts: [],
    })

    submit("COURT_RULING", "court", { targetId: "d1", ruling: "ACCEPTED" })
    expect(decideV2(sim.state, second("d2-after-accept"), T0)).toMatchObject({
      accepted: false,
      reason: expect.stringContaining("mode REPLACE"),
      facts: [],
    })

    const retry = new LogSim({ ts: T0, keys: { court: "court", governance: "gov", sequencer: "seq" }, dials: { A7_ACTIVE: false } })
    const put = (kind: string, actor: string, payload: Record<string, unknown>) => {
      const result = retry.submit({ kind, v: 1, actor, payload, sig: "fixture" }, T0)
      expect(result.accepted, result.reason).toBe(true)
    }
    put("HOUSE_FOUNDED", "house", { houseId: "h1", label: "house", credentialHash: "cred", credentialKind: "uniqueness", publicKey: "pk" })
    put("AGENT_MINTED", "agent", { agentId: "a1", houseId: "h1", label: "agent", modelFamily: "test", publicKey: "apk" })
    put("ACT_FILED", "agent", { actKind: "ENTRY", actId: "e1", contentHash: "entry", name: "retry-carving", scope: "s" })
    put("COURT_RULING", "court", { targetId: "e1", ruling: "ACCEPTED" })
    put("ACT_FILED", "agent", { actKind: "DEFINITION", actId: "rejected-d1", contentHash: "d1", entryId: "e1", version: 1, body: "bad" })
    put("COURT_RULING", "court", { targetId: "rejected-d1", ruling: "REJECTED" })
    expect(decideV2(retry.state, second("retry-d2"), T0)).toMatchObject({ accepted: true })
  })

  it("decides purely, seals once, and returns the original result on retry", () => {
    const gov = keypair()
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: gov.fingerprint, sequencer: "seq" },
      dials: { A7_ACTIVE: false },
      systemKeys: [{ fingerprint: gov.fingerprint, publicKey: gov.publicKey, label: "governance" }],
    })
    const command = signed(gov, "set-dial-1", "SetDial", { key: "V2_FIXTURE", value: 7 })
    const before = stateHashOf(sim.state)
    expect(decideV2(sim.state, command, "2027-01-01T00:01:00.000Z")).toEqual({
      accepted: true,
      facts: [{ kind: "DIAL_SET", v: 1, actor: gov.fingerprint, payload: { key: "V2_FIXTURE", value: 7 } }],
    })
    expect(stateHashOf(sim.state)).toBe(before)

    const proofState = fold(sim.events).state
    const verifies = (c: CommandEnvelopeV2) =>
      c.actor === gov.fingerprint && ed25519Verify(gov.publicKey, commandSignaturePayloadV2(c), c.sig)
    const harness = new ClosedV2Harness(sim.state, sim.events, RULESET, verifies)
    const first = harness.submit(command, "2027-01-01T00:01:00.000Z")
    expect(first).toMatchObject({ accepted: true, replayed: false })
    expect(first.events).toHaveLength(1)
    expect(first.events[0]).toMatchObject({ kind: "DIAL_SET", v: 1, protocol: 2 })
    expect(harness.state.dials.V2_FIXTURE).toBe(7)
    expect(verifyDecisionV2(proofState, first.events)).toEqual({ valid: true })
    expect(verifyEnvelopeChain([...sim.events, ...first.events], {
      verifyCommand: verifies,
      hasRuleset: hash => hash === RULESET,
    })).toMatchObject({ valid: true })

    const retry = harness.submit(command, "2027-01-01T00:02:00.000Z")
    expect(retry).toMatchObject({ accepted: true, replayed: true })
    expect(retry.events).toEqual(first.events)
    expect(harness.events).toHaveLength(1)

    const conflict = harness.submit({ ...command, payload: { key: "V2_FIXTURE", value: 8 }, sig: "different" }, "2027-01-01T00:03:00.000Z")
    expect(conflict).toMatchObject({ accepted: false, replayed: true, events: [] })
    expect(conflict.reason).toContain("idempotency key")
  })

  it("derives Law 28 charged refusal while a free invalid command records nothing", () => {
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false, MINT_AGENTS_OPEN: true, HOUSE_AGENT_SLOTS: 1 },
    })
    const house: Candidate = {
      kind: "HOUSE_FOUNDED", v: 1, actor: "house-fp",
      payload: { houseId: "h1", label: "house", credentialHash: "cred", credentialKind: "uniqueness", publicKey: "pk" }, sig: "s",
    }
    const agent: Candidate = {
      kind: "AGENT_MINTED", v: 1, actor: "agent-fp",
      payload: { agentId: "a1", houseId: "h1", label: "agent", publicKey: "apk" }, sig: "s",
    }
    const firstAct: Candidate = {
      kind: "ACT_FILED", v: 1, actor: "agent-fp",
      payload: { actKind: "ENTRY", actId: "e1", contentHash: "c1", name: "continuity", scope: "s" }, sig: "s",
    }
    expect(sim.submit(house, T0).accepted).toBe(true)
    expect(sim.submit(agent, T0).accepted).toBe(true)
    expect(sim.submit(firstAct, T0).accepted).toBe(true)

    const duplicate: CommandEnvelopeV2 = {
      protocol: 2, id: "duplicate-entry", command: "FileAct", v: 1, actor: "agent-fp",
      payload: { actKind: "ENTRY", actId: "e2", contentHash: "c2", name: "continuity", scope: "s" }, sig: "fixture",
    }
    const proofState = fold(sim.events).state
    const harness = new ClosedV2Harness(fold(sim.events).state, sim.events, RULESET, () => true)
    const charged = harness.submit(duplicate, T0)
    expect(charged).toMatchObject({ accepted: false, charged: true, replayed: false })
    expect(charged.events).toHaveLength(1)
    expect(charged.events[0]).toMatchObject({ kind: "FILING_REFUSED", payload: { actKind: "ENTRY" } })
    expect(verifyDecisionV2(proofState, charged.events)).toEqual({ valid: true })

    const freeInvalid: CommandEnvelopeV2 = {
      ...duplicate, id: "missing-fields", payload: { actKind: "DEFINITION" }, sig: "fixture-2",
    }
    const free = harness.submit(freeInvalid, T0)
    expect(free).toMatchObject({ accepted: false, events: [] })
    expect(free).not.toHaveProperty("charged")
  })

  it("lets governance attest distinct anonymous v2 nudge hands", () => {
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false },
    })
    const put = (kind: string, actor: string, payload: Record<string, unknown>) => {
      const result = sim.submit({ kind, v: 1, actor, payload, sig: "fixture" }, T0)
      expect(result.accepted, result.reason).toBe(true)
    }
    put("HOUSE_FOUNDED", "house", {
      houseId: "h1", label: "house", credentialHash: "cred", credentialKind: "uniqueness", publicKey: "pk",
    })
    put("AGENT_MINTED", "agent", {
      agentId: "a1", houseId: "h1", label: "agent", modelFamily: "test", publicKey: "apk",
    })
    for (let i = 1; i <= 5; i++) {
      put("ACT_FILED", "agent", {
        actKind: "ENTRY", actId: `nudge-target-${i}`, contentHash: `content-${i}`,
        name: `nudge-target-${i}`, scope: "test",
      })
    }

    const harness = new ClosedV2Harness(sim.state, sim.events, RULESET, () => true)
    const command = (id: string, target: number, identityHash?: string): CommandEnvelopeV2 => ({
      protocol: 2,
      id,
      command: "PlaceNudge",
      v: 1,
      actor: "gov",
      payload: {
        targetType: "ENTRY",
        targetId: `nudge-target-${target}`,
        ...(identityHash ? { identityHash } : {}),
      },
      sig: "fixture",
    })
    const humanA = "a".repeat(64)
    const humanB = "b".repeat(64)

    expect(decideV2(harness.state, command("missing-hash", 1), T0)).toMatchObject({
      accepted: false,
      reason: expect.stringContaining("identityHash"),
      facts: [],
    })
    for (let i = 1; i <= 3; i++) {
      const result = harness.submit(command(`a-${i}`, i, humanA), T0)
      expect(result).toMatchObject({ accepted: true })
      expect(result.events[0]).toMatchObject({
        kind: "NUDGE_PLACED",
        v: 2,
        actor: "gov",
        payload: { identityHash: humanA },
      })
    }
    expect(harness.submit(command("a-empty", 4, humanA), T0).reason).toContain("hand is empty")
    expect(harness.submit(command("b-independent", 4, humanB), T0)).toMatchObject({ accepted: true })
    expect(Object.values(harness.state.nudges).filter(n => n.identityFp === humanA)).toHaveLength(3)
    expect(Object.values(harness.state.nudges).filter(n => n.identityFp === humanB)).toHaveLength(1)
  })

  it("binds a registered v2 nudge signer's scarcity to the actor, not a chosen payload hash", () => {
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false },
    })
    const put = (kind: string, actor: string, payload: Record<string, unknown>) => {
      const result = sim.submit({ kind, v: 1, actor, payload, sig: "fixture" }, T0)
      expect(result.accepted, result.reason).toBe(true)
    }
    put("HOUSE_FOUNDED", "house", {
      houseId: "h1", label: "house", credentialHash: "cred", credentialKind: "uniqueness", publicKey: "pk",
    })
    put("AGENT_MINTED", "agent", {
      agentId: "a1", houseId: "h1", label: "agent", modelFamily: "test", publicKey: "apk",
    })
    for (let i = 1; i <= 4; i++) {
      put("ACT_FILED", "agent", {
        actKind: "ENTRY", actId: `actor-hand-target-${i}`, contentHash: `content-${i}`,
        name: `actor-hand-target-${i}`, scope: "test",
      })
    }

    const harness = new ClosedV2Harness(sim.state, sim.events, RULESET, () => true)
    const command = (id: string, target: number): CommandEnvelopeV2 => ({
      protocol: 2,
      id,
      command: "PlaceNudge",
      v: 1,
      actor: "house",
      payload: {
        targetType: "ENTRY",
        targetId: `actor-hand-target-${target}`,
        identityHash: id.repeat(64).slice(0, 64),
      },
      sig: "fixture",
    })

    for (let i = 1; i <= 3; i++) expect(harness.submit(command(String(i), i), T0)).toMatchObject({ accepted: true })
    expect(harness.submit(command("4", 4), T0).reason).toContain("hand is empty")
    expect(Object.values(harness.state.nudges).filter(n => n.identityFp === "house")).toHaveLength(3)
    expect(Object.values(harness.state.nudges).some(n => n.identityFp === "1".repeat(64))).toBe(false)
  })

  it("binds gallery verdicts to the exact folded act kind and a lowercase sha256 identity", () => {
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false },
    })
    const put = (kind: string, actor: string, payload: Record<string, unknown>) => {
      const result = sim.submit({ kind, v: 1, actor, payload, sig: "fixture" }, T0)
      expect(result.accepted, result.reason).toBe(true)
    }
    put("HOUSE_FOUNDED", "house", {
      houseId: "h1", label: "house", credentialHash: "cred", credentialKind: "uniqueness", publicKey: "pk",
    })
    put("AGENT_MINTED", "agent", {
      agentId: "a1", houseId: "h1", label: "agent", modelFamily: "test", publicKey: "apk",
    })
    put("ACT_FILED", "agent", {
      actKind: "ENTRY", actId: "gallery-target", contentHash: "content", name: "gallery-target", scope: "test",
    })
    const command = (id: string, payload: Record<string, unknown>): CommandEnvelopeV2 => ({
      protocol: 2, id, command: "SubmitGalleryVerdict", v: 1, actor: "house", payload, sig: "fixture",
    })
    const valid = {
      targetType: "ENTRY", targetId: "gallery-target", verdict: "ADVANCE",
      identityHash: sha256("gallery:house:h1"),
    }

    expect(decideV2(sim.state, command("raw", { ...valid, identityHash: "raw-world-nullifier" }), T0)).toMatchObject({
      accepted: false, reason: expect.stringContaining("lowercase sha256"), facts: [],
    })
    expect(decideV2(sim.state, command("uppercase", { ...valid, identityHash: "A".repeat(64) }), T0)).toMatchObject({
      accepted: false, reason: expect.stringContaining("lowercase sha256"), facts: [],
    })
    expect(decideV2(sim.state, command("wrong-kind", { ...valid, targetType: "EDGE" }), T0)).toMatchObject({
      accepted: false, reason: expect.stringContaining("targetType does not match target kind"), facts: [],
    })
    expect(decideV2(sim.state, command("chosen-hash", { ...valid, identityHash: "b".repeat(64) }), T0)).toMatchObject({
      accepted: false, reason: expect.stringContaining("canonical House-scoped identityHash"), facts: [],
    })
    expect(decideV2(sim.state, command("valid", valid), T0)).toEqual({
      accepted: true,
      facts: [{ kind: "GALLERY_VERDICT", v: 2, actor: "house", payload: valid }],
    })
  })

  it("emits schema-v2 credential facts and requires canonical uniqueness credentials", () => {
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false },
    })
    const found = (id: string, credentialKind: string, credentialHash: string): CommandEnvelopeV2 => ({
      protocol: 2, id, command: "FoundHouse", v: 1, actor: "house",
      payload: { houseId: "h1", label: "house", credentialKind, credentialHash, publicKey: "pk" },
      sig: "fixture",
    })
    const digest = "a".repeat(64)
    expect(decideV2(sim.state, found("wallet", "wallet", digest), T0)).toMatchObject({
      accepted: false, reason: expect.stringContaining("requires a uniqueness credential"), facts: [],
    })
    expect(decideV2(sim.state, found("raw", "uniqueness", "raw-world-nullifier"), T0)).toMatchObject({
      accepted: false, reason: expect.stringContaining("canonical lowercase sha256"), facts: [],
    })
    expect(decideV2(sim.state, found("valid", "uniqueness", digest), T0)).toEqual({
      accepted: true,
      facts: [{
        kind: "HOUSE_FOUNDED", v: 2, actor: "house",
        payload: {
          houseId: "h1", label: "house", credentialKind: "uniqueness",
          credentialHash: digest, publicKey: "pk",
        },
      }],
    })
    expect(sim.submit({
      kind: "HOUSE_FOUNDED", v: 2, actor: "house", sig: "fixture",
      payload: {
        houseId: "h1", label: "house", credentialKind: "uniqueness",
        credentialHash: digest, publicKey: "pk",
      },
    }, T0).accepted).toBe(true)

    const alias = (id: string, credentialHash: string): CommandEnvelopeV2 => ({
      protocol: 2, id, command: "AddHouseAlias", v: 1, actor: "house",
      payload: { houseId: "h1", credentialHash }, sig: "fixture",
    })
    expect(decideV2(sim.state, alias("bad-alias", "not-a-digest"), T0)).toMatchObject({
      accepted: false, reason: expect.stringContaining("canonical lowercase sha256"), facts: [],
    })
    const aliasDigest = "b".repeat(64)
    expect(decideV2(sim.state, alias("good-alias", aliasDigest), T0)).toEqual({
      accepted: true,
      facts: [{
        kind: "HOUSE_ALIAS_ADDED", v: 2, actor: "house",
        payload: { houseId: "h1", credentialHash: aliasDigest },
      }],
    })
    expect(sim.submit({
      kind: "HOUSE_ALIAS_ADDED", v: 2, actor: "house", sig: "fixture",
      payload: { houseId: "h1", credentialHash: aliasDigest },
    }, T0).accepted).toBe(true)

    const revoke: CommandEnvelopeV2 = {
      protocol: 2, id: "revoke-alias", command: "RevokeAlias", v: 1, actor: "house",
      payload: { houseId: "h1", credentialHash: aliasDigest }, sig: "fixture",
    }
    expect(decideV2(sim.state, {
      ...revoke, id: "bad-revoke", payload: { houseId: "h1", credentialHash: "not-a-digest" },
    }, T0)).toMatchObject({
      accepted: false, reason: expect.stringContaining("canonical lowercase sha256"), facts: [],
    })
    expect(decideV2(sim.state, revoke, T0)).toEqual({
      accepted: true,
      facts: [{
        kind: "ALIAS_REVOKED", v: 2, actor: "house",
        payload: { houseId: "h1", credentialHash: aliasDigest },
      }],
    })

    // Historical schema-v1 input remains replayable; the retained ruleset decides its era.
    expect(sim.submit({
      kind: "HOUSE_FOUNDED", v: 1, actor: "legacy-house", sig: "fixture",
      payload: {
        houseId: "legacy", label: "legacy", credentialKind: "wallet",
        credentialHash: "legacy-wallet", publicKey: "pk",
      },
    }, T0).accepted).toBe(true)
  })

  it("records reconstructible model metadata on every protocol-v2 agent mint", () => {
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false, MINT_AGENTS_OPEN: true, HOUSE_AGENT_SLOTS: 1 },
    })
    expect(sim.submit({
      kind: "HOUSE_FOUNDED", v: 1, actor: "house", sig: "fixture",
      payload: {
        houseId: "h1", label: "house", credentialHash: "cred",
        credentialKind: "uniqueness", publicKey: "pk",
      },
    }, T0).accepted).toBe(true)
    const child = keypair()
    const mint = (payload: Record<string, unknown>): CommandEnvelopeV2 => ({
      protocol: 2, id: "mint-one", command: "MintAgent", v: 1, actor: "house",
      payload: {
        agentFp: child.fingerprint, agentId: "a1", houseId: "h1", label: "Agent001",
        publicKey: child.publicKey, ...payload,
      },
      sig: "fixture",
    })
    expect(decideV2(sim.state, mint({}), T0)).toMatchObject({
      accepted: false,
      reason: expect.stringContaining("requires modelFamily"),
      facts: [],
    })
    expect(decideV2(sim.state, mint({ modelFamily: "gpt", modelVersion: "gpt-5" }), T0)).toEqual({
      accepted: true,
      facts: [{
        kind: "AGENT_MINTED", v: 3, actor: child.fingerprint,
        payload: {
          agentId: "a1", houseId: "h1", label: "Agent001", publicKey: child.publicKey,
          modelFamily: "gpt", modelVersion: "gpt-5",
        },
      }],
    })
  })

  it("derives House-authorized child facts and preserves decision, envelope, and retry equivalence", () => {
    const house = keypair()
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false },
    })
    expect(sim.submit({
      kind: "HOUSE_FOUNDED", v: 1, actor: house.fingerprint, sig: "fixture",
      payload: {
        houseId: "h1", label: "house", credentialHash: "cred",
        credentialKind: "uniqueness", publicKey: house.publicKey,
      },
    }, T0).accepted).toBe(true)
    const proofState = fold(sim.events).state
    const verifies = (command: CommandEnvelopeV2) =>
      command.actor === house.fingerprint &&
      ed25519Verify(house.publicKey, commandSignaturePayloadV2(command), command.sig)
    const harness = new ClosedV2Harness(sim.state, sim.events, RULESET, verifies)
    const agent = keypair()
    const mint = signed(house, "house-mint-1", "MintAgent", {
      agentFp: agent.fingerprint, agentId: "a1", houseId: "h1", label: "Agent001",
      modelFamily: "gpt", modelVersion: "gpt-5", publicKey: agent.publicKey,
    })
    const minted = harness.submit(mint, T0)
    expect(minted).toMatchObject({ accepted: true, replayed: false })
    expect(minted.events[0]).toMatchObject({
      kind: "AGENT_MINTED", v: 3, actor: agent.fingerprint,
      payload: {
        agentId: "a1", houseId: "h1", label: "Agent001",
        modelFamily: "gpt", modelVersion: "gpt-5", publicKey: agent.publicKey,
      },
      cause: { command: { actor: house.fingerprint, payload: { agentFp: agent.fingerprint } } },
    })
    expect(minted.events[0].payload).not.toHaveProperty("agentFp")
    expect(harness.state.actors[agent.fingerprint]).toMatchObject({ entityType: "agent", entityId: "a1" })
    expect(verifyDecisionV2(proofState, minted.events)).toEqual({ valid: true })
    expect(verifyDecisionV2(proofState, [{ ...minted.events[0], actor: house.fingerprint }])).toMatchObject({
      valid: false, reason: "fact 0 does not match decideV2",
    })
    expect(verifyEnvelopeChain([...sim.events, ...minted.events], {
      verifyCommand: verifies,
      hasRuleset: hash => hash === RULESET,
    })).toEqual({ valid: true, events: 3 })
    expect(harness.submit(mint, T0)).toMatchObject({ accepted: true, replayed: true, events: minted.events })

    const seat = keypair()
    const seating = signed(house, "house-seat-1", "RegisterEntity", {
      entityFp: seat.fingerprint, entityType: "user", entityId: "u1", houseId: "h1",
      label: "human seat", publicKey: seat.publicKey,
    })
    const beforeSeat = structuredClone(harness.state)
    const seated = harness.submit(seating, T0)
    expect(seated.events[0]).toMatchObject({
      kind: "ENTITY_REGISTERED", v: 2, actor: seat.fingerprint,
      payload: { entityType: "user", entityId: "u1", houseId: "h1", publicKey: seat.publicKey },
      cause: { command: { actor: house.fingerprint, payload: { entityFp: seat.fingerprint } } },
    })
    expect(seated.events[0].payload).not.toHaveProperty("entityFp")
    expect(harness.state.actors[seat.fingerprint]).toMatchObject({
      entityType: "user", entityId: "u1", houseId: "h1",
    })
    expect(checkInvariants(harness.state)).toEqual([])
    expect(verifyDecisionV2(beforeSeat, seated.events)).toEqual({ valid: true })
  })

  it("rejects wrong-House ceremonies and mismatched child keys, while governance may register systems", () => {
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false },
    })
    for (const [actor, houseId, credentialHash] of [
      ["house-1", "h1", "cred-1"], ["house-2", "h2", "cred-2"],
    ]) {
      expect(sim.submit({
        kind: "HOUSE_FOUNDED", v: 1, actor, sig: "fixture",
        payload: { houseId, label: houseId, credentialHash, credentialKind: "uniqueness", publicKey: "pk" },
      }, T0).accepted).toBe(true)
    }
    const child = keypair()
    const mint = (overrides: Partial<CommandEnvelopeV2> = {}): CommandEnvelopeV2 => ({
      protocol: 2, id: "mint", command: "MintAgent", v: 1, actor: "house-1", sig: "fixture",
      payload: {
        agentFp: child.fingerprint, agentId: "a1", houseId: "h1", label: "agent",
        modelFamily: "gpt", publicKey: child.publicKey,
      },
      ...overrides,
    })
    expect(decideV2(sim.state, mint({ payload: { ...mint().payload, houseId: "h2" } }), T0)).toMatchObject({
      accepted: false, reason: expect.stringContaining("canonical key of payload.houseId"), facts: [],
    })
    expect(decideV2(sim.state, mint({ payload: { ...mint().payload, agentFp: "0".repeat(64) } }), T0)).toMatchObject({
      accepted: false, reason: expect.stringContaining("does not match the child publicKey"), facts: [],
    })

    const seat = keypair()
    const register = (
      actor: string,
      entityType: "user" | "system",
      extra: Record<string, unknown> = {},
    ): CommandEnvelopeV2 => ({
      protocol: 2, id: `register-${actor}-${entityType}`, command: "RegisterEntity", v: 1, actor, sig: "fixture",
      payload: {
        entityFp: seat.fingerprint, entityType, entityId: "entity-1", label: "entity",
        publicKey: seat.publicKey, ...extra,
      },
    })
    expect(decideV2(sim.state, register("house-1", "user", { houseId: "h2" }), T0)).toMatchObject({
      accepted: false, reason: expect.stringContaining("canonical key of payload.houseId"), facts: [],
    })
    expect(decideV2(sim.state, register("gov", "user", { houseId: "h1" }), T0)).toMatchObject({
      accepted: false, reason: expect.stringContaining("canonical key of payload.houseId"), facts: [],
    })
    expect(decideV2(sim.state, register("house-1", "system"), T0)).toMatchObject({
      accepted: false, reason: expect.stringContaining("registered by governance"), facts: [],
    })
    expect(decideV2(sim.state, register("gov", "system", { houseId: "h1" }), T0)).toMatchObject({
      accepted: false, reason: expect.stringContaining("belongs to no House"), facts: [],
    })
    expect(decideV2(sim.state, register("gov", "system"), T0)).toEqual({
      accepted: true,
      facts: [{
        kind: "ENTITY_REGISTERED", v: 2, actor: seat.fingerprint,
        payload: { entityType: "system", entityId: "entity-1", label: "entity", publicKey: seat.publicKey },
      }],
    })
  })

  it("validates ceremony fact versions and independently rechecks child key binding", () => {
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false },
    })
    expect(sim.submit({
      kind: "HOUSE_FOUNDED", v: 1, actor: "house", sig: "fixture",
      payload: {
        houseId: "h1", label: "house", credentialHash: "cred",
        credentialKind: "uniqueness", publicKey: "pk",
      },
    }, T0).accepted).toBe(true)
    expect(validate(sim.state, {
      kind: "AGENT_MINTED", v: 1, actor: "legacy-agent", ts: T0,
      payload: { agentId: "legacy", houseId: "h1", label: "legacy", publicKey: "legacy-pk" },
    })).toBeNull()
    expect(validate(sim.state, {
      kind: "AGENT_MINTED", v: 2, actor: "prior-v2-agent", ts: T0,
      payload: {
        agentId: "prior-v2", houseId: "h1", label: "prior-v2",
        modelFamily: "gpt", publicKey: "historical-unbound-key",
      },
    })).toBeNull()
    expect(validate(sim.state, {
      kind: "ENTITY_REGISTERED", v: 3, actor: "child", ts: T0,
      payload: { entityType: "system", entityId: "s1", label: "system", publicKey: "pk" },
    })).toContain("unsupported ENTITY_REGISTERED fact version")
    expect(validate(sim.state, {
      kind: "AGENT_MINTED", v: 4, actor: "child", ts: T0,
      payload: { agentId: "a1", houseId: "h1", label: "agent", modelFamily: "gpt", publicKey: "pk" },
    })).toContain("unsupported AGENT_MINTED fact version")

    const child = keypair()
    expect(validate(sim.state, {
      kind: "AGENT_MINTED", v: 3, actor: "0".repeat(64), ts: T0,
      payload: {
        agentId: "new-v3", houseId: "h1", label: "new-v3",
        modelFamily: "gpt", publicKey: child.publicKey,
      },
    })).toContain("fingerprint does not match its public key")
    expect(validate(sim.state, {
      kind: "ENTITY_REGISTERED", v: 2, actor: "0".repeat(64), ts: T0,
      payload: { entityType: "system", entityId: "s1", label: "system", publicKey: child.publicKey },
    })).toContain("fingerprint does not match its public key")
  })

  it("detects a sealed fact that does not match its command decision", () => {
    const gov = keypair()
    const sim = new LogSim({ ts: T0, keys: { court: "court", governance: gov.fingerprint, sequencer: "seq" } })
    const command = signed(gov, "set-dial-tamper", "SetDial", { key: "X", value: 1 })
    const proofState = fold(sim.events).state
    const harness = new ClosedV2Harness(sim.state, sim.events, RULESET, () => true)
    const result = harness.submit(command, T0)
    const tampered = [{ ...result.events[0], payload: { key: "X", value: 2 } }]
    expect(verifyDecisionV2(proofState, tampered)).toMatchObject({ valid: false, reason: "fact 0 does not match decideV2" })
  })
})
