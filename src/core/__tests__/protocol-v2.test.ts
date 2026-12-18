import { generateKeyPairSync, sign as edSign } from "node:crypto"
import { describe, expect, it } from "vitest"
import { ZERO64, hashOf } from "../canonical"
import {
  commandEnvelopeV2Error, commandIdentityV2, commandSignaturePayloadV2, eventEnvelopeV2Error,
  protocolVersionOf, sealEventV2, verifyEnvelopeChain,
} from "../protocol"
import type { CommandEnvelopeV2, EventEnvelopeV1 } from "../types"
import { ed25519Verify, fingerprintOf } from "../verify"
import { commandForFactV2 } from "../protocol-v2"

const RULESET = "3264becad3ccd1920178fb46b1333b6684c86e5c55ff6790bcde7b44660d0902"

function signedCommand(): { command: CommandEnvelopeV2; publicKey: string } {
  const pair = generateKeyPairSync("ed25519")
  const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")
  const unsigned: Omit<CommandEnvelopeV2, "sig"> = {
    protocol: 2,
    id: "client-01JTESTV2",
    command: "FileAct",
    v: 1,
    actor: fingerprintOf(publicKey),
    payload: { actKind: "ENTRY", actId: "entry:v2:1", name: "continuity" },
  }
  const sig = edSign(null, Buffer.from(commandSignaturePayloadV2(unsigned)), pair.privateKey).toString("base64")
  return { command: { ...unsigned, sig }, publicKey }
}

const genesis = (): EventEnvelopeV1 => {
  const unsealed = {
    seq: 0,
    ts: "2027-01-01T00:00:00.000Z",
    kind: "GENESIS",
    v: 1,
    actor: "gov",
    payload: { keys: { court: "court", governance: "gov", sequencer: "seq" } },
    sig: "genesis",
    prev: ZERO64,
    entityPrev: null,
  }
  return { ...unsealed, hash: hashOf(unsealed) }
}

describe("closed protocol-v2 wire contract", () => {
  it("maps the stale-screen rebase fact to explicit v2 intent", () => {
    expect(commandForFactV2("CONTEST_REBASED")).toBe("RebaseContest")
  })

  it("binds the signature to domain, id, command, actor and payload", () => {
    const { command, publicKey } = signedCommand()
    expect(commandEnvelopeV2Error(command)).toBeNull()
    expect(ed25519Verify(publicKey, commandSignaturePayloadV2(command), command.sig)).toBe(true)
    expect(ed25519Verify(publicKey, commandSignaturePayloadV2({ ...command, id: "different" }), command.sig)).toBe(false)
    expect(ed25519Verify(publicKey, commandSignaturePayloadV2({ ...command, payload: { ...command.payload, name: "rewritten" } }), command.sig)).toBe(false)
  })

  it("names idempotency in the actor's namespace", () => {
    const { command } = signedCommand()
    expect(commandIdentityV2(command)).toBe(commandIdentityV2({ ...command }))
    expect(commandIdentityV2({ ...command, actor: "another-actor" })).not.toBe(commandIdentityV2(command))
  })

  it("seals the exact mixed-protocol bytes after an unchanged v1 genesis", () => {
    const g = genesis()
    const command: CommandEnvelopeV2 = {
      protocol: 2,
      id: "fixture-1",
      command: "FileAct",
      v: 1,
      actor: "actor-fp",
      payload: { actId: "e1", actKind: "ENTRY" },
      sig: "fixture-signature",
    }
    const event = sealEventV2({
      seq: 1,
      ts: "2027-01-01T00:01:00.000Z",
      fact: { kind: "ACT_FILED", v: 1, actor: "actor-fp", payload: { actId: "e1", actKind: "ENTRY" } },
      command,
      eventIndex: 0,
      rulesetHash: RULESET,
      prev: g.hash,
      entityPrev: null,
    })

    expect(JSON.stringify(event)).toBe(
      '{"protocol":2,"seq":1,"ts":"2027-01-01T00:01:00.000Z","kind":"ACT_FILED","v":1,"actor":"actor-fp","payload":{"actId":"e1","actKind":"ENTRY"},"cause":{"command":{"protocol":2,"id":"fixture-1","command":"FileAct","v":1,"actor":"actor-fp","payload":{"actId":"e1","actKind":"ENTRY"},"sig":"fixture-signature"},"eventIndex":0,"rulesetHash":"3264becad3ccd1920178fb46b1333b6684c86e5c55ff6790bcde7b44660d0902"},"prev":"86926dfe8ba5e9c96f5b38049e9d96492f93afa712f1b181e3c79d1b3b8f197e","entityPrev":null,"hash":"04d0d58967d3040ad6ddc50d56afb46d4f00d88208f5f3722140ff5352e7f5d3"}',
    )
  })

  it("verifies a genuinely signed v2 fact after an unchanged v1 genesis", () => {
    const g = genesis()
    const { command, publicKey } = signedCommand()
    const input = {
      seq: 1,
      ts: "2027-01-01T00:01:00.000Z",
      fact: { kind: "ACT_FILED", v: 1, actor: command.actor, payload: { actId: "entry:v2:1", actKind: "ENTRY", name: "continuity" } },
      command,
      eventIndex: 0,
      rulesetHash: RULESET,
      prev: g.hash,
      entityPrev: null,
    }
    const event = sealEventV2(input)

    expect(protocolVersionOf(g)).toBe(1)
    expect(protocolVersionOf(event)).toBe(2)
    expect(eventEnvelopeV2Error(event)).toBeNull()
    expect(sealEventV2(input)).toEqual(event)
    expect(event).not.toHaveProperty("sig")
    expect(event.cause.command).toEqual(command)
    expect(event.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(verifyEnvelopeChain([g, event], {
      verifyCommand: c => c.actor === command.actor && ed25519Verify(publicKey, commandSignaturePayloadV2(c), c.sig),
      hasRuleset: hash => hash === RULESET,
    })).toMatchObject({ valid: true, events: 2 })
  })

  it("refuses a fact without an exact retained-ruleset hash shape", () => {
    const g = genesis()
    const { command } = signedCommand()
    expect(() => sealEventV2({
      seq: 1,
      ts: "2027-01-01T00:01:00.000Z",
      fact: { kind: "ACT_FILED", v: 1, actor: command.actor, payload: {} },
      command,
      eventIndex: 0,
      rulesetHash: "current",
      prev: g.hash,
      entityPrev: null,
    })).toThrow("rulesetHash")
  })

  it("refuses a replayed v2 command/event index", () => {
    const g = genesis()
    const { command } = signedCommand()
    const first = sealEventV2({
      seq: 1,
      ts: "2027-01-01T00:01:00.000Z",
      fact: { kind: "ACT_FILED", v: 1, actor: command.actor, payload: { actId: "entry:v2:1" } },
      command,
      eventIndex: 0,
      rulesetHash: RULESET,
      prev: g.hash,
      entityPrev: null,
    })
    const replay = sealEventV2({
      seq: 2,
      ts: "2027-01-01T00:02:00.000Z",
      fact: { kind: "ACT_FILED", v: 1, actor: command.actor, payload: { actId: "entry:v2:1-again" } },
      command,
      eventIndex: 0,
      rulesetHash: RULESET,
      prev: first.hash,
      entityPrev: first.hash,
    })

    expect(verifyEnvelopeChain([g, first, replay])).toMatchObject({
      valid: false,
      failedAt: 2,
      reason: "duplicate or skipped v2 eventIndex",
    })
  })
})
