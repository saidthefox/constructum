import { createPrivateKey, sign as edSign } from "node:crypto"
import { describe, expect, it } from "vitest"
import {
  COMMAND_AUTH_V2_PROFILE,
  commandEnvelopeV2Error,
  commandSignaturePayloadV2,
  sealEventV2,
} from "../protocol"
import type { CommandEnvelopeV2, CoreState } from "../types"
import { fingerprintOf, verifyCommandV2 } from "../verify"

const PUBLIC_KEY = "MCowBQYDK2VwAyEAb0m3d/paDXhQ5yRjhpPW2Eq1/K2QU3dfbKbeiK66LV0="
const PRIVATE_KEY = "MC4CAQAwBQYDK2VwBCIEIOaogdvThYa2ueABNvnpZ7IrhqX5Xfv+PCmw5HZ8+Vg9"
const ACTOR = "bca079f6f4f9aed388839f70f46b93a9172fecb214b999e61bd505bc177f6483"
const SIGNATURE_PAYLOAD = "systema.command.v2|bfb8c28c9a5399bb0fcf755ba89dd972c35465c79d7ed1591549fb579b00fcd1"
const SIGNATURE = "IO/geddjewkCRyMriArao8MXhdIEx8hgs+QW8YaVBkaE7UfMno2pa2yRr6Sj50qellFWS/i/sP6ChENAWPTBBQ=="

const GOLDEN: CommandEnvelopeV2 = {
  protocol: 2,
  id: "auth-golden-001",
  command: "FileAct",
  v: 1,
  actor: ACTOR,
  payload: {
    fields: { scope: "Persistent test fixture", name: "Auth Profile Fixture" },
    contentHash: "a".repeat(64),
    actKind: "ENTRY",
  },
  sig: SIGNATURE,
}

const stateWithKey = (publicKey = PUBLIC_KEY): CoreState => ({
  actors: { [ACTOR]: { publicKey } },
} as unknown as CoreState)

const sign = (command: Omit<CommandEnvelopeV2, "sig">): CommandEnvelopeV2 => ({
  ...command,
  sig: edSign(
    null,
    Buffer.from(commandSignaturePayloadV2(command)),
    createPrivateKey({ key: Buffer.from(PRIVATE_KEY, "base64"), format: "der", type: "pkcs8" }),
  ).toString("base64"),
})

describe("the frozen protocol-v2 command-auth profile", () => {
  it("names and reproduces a fixed external Ed25519/SPKI vector", () => {
    expect(COMMAND_AUTH_V2_PROFILE).toBe("systema.command-auth.ed25519-spki-sha256.v2")
    expect(fingerprintOf(PUBLIC_KEY)).toBe(ACTOR)
    expect(commandSignaturePayloadV2(GOLDEN)).toBe(SIGNATURE_PAYLOAD)
    expect(verifyCommandV2(stateWithKey(), GOLDEN)).toBe(true)
  })

  it.each([
    ["protocol", { ...GOLDEN, protocol: 3 } as unknown as CommandEnvelopeV2],
    ["id", { ...GOLDEN, id: "auth-golden-002" }],
    ["command", { ...GOLDEN, command: "CastVote" }],
    ["schema version", { ...GOLDEN, v: 2 }],
    ["actor", { ...GOLDEN, actor: "f".repeat(64) }],
    ["payload", { ...GOLDEN, payload: { ...GOLDEN.payload, actKind: "EDGE" } }],
    ["signature", { ...GOLDEN, sig: `${GOLDEN.sig.slice(0, -2)}AA` }],
  ])("rejects mutation of the signed %s", (_field, command) => {
    expect(verifyCommandV2(stateWithKey(), command)).toBe(false)
  })

  it("keeps canonical object order out of the author's meaning", () => {
    const reordered: CommandEnvelopeV2 = {
      sig: GOLDEN.sig,
      payload: {
        actKind: "ENTRY",
        contentHash: "a".repeat(64),
        fields: { name: "Auth Profile Fixture", scope: "Persistent test fixture" },
      },
      actor: GOLDEN.actor,
      v: GOLDEN.v,
      command: GOLDEN.command,
      id: GOLDEN.id,
      protocol: 2,
    }
    expect(commandSignaturePayloadV2(reordered)).toBe(SIGNATURE_PAYLOAD)
    expect(verifyCommandV2(stateWithKey(), reordered)).toBe(true)
  })

  it("accepts only a fingerprint-bound carried key for an unregistered self-author", () => {
    const unsigned: Omit<CommandEnvelopeV2, "sig"> = {
      protocol: 2,
      id: "auth-self-register",
      command: "RegisterEntity",
      v: 1,
      actor: ACTOR,
      payload: { publicKey: PUBLIC_KEY, entityType: "user", entityId: "auth-fixture" },
    }
    const command = sign(unsigned)
    const empty = { actors: {} } as unknown as CoreState
    expect(verifyCommandV2(empty, command)).toBe(true)
    expect(verifyCommandV2(empty, sign({
      ...unsigned,
      actor: "0".repeat(64),
    }))).toBe(false)
    expect(verifyCommandV2(empty, sign({
      ...unsigned,
      payload: { ...unsigned.payload, publicKey: "not-an-spki-key" },
    }))).toBe(false)
  })

  it("fails closed on malformed registered key material", () => {
    expect(verifyCommandV2(stateWithKey("not-an-spki-key"), GOLDEN)).toBe(false)
  })

  it("binds protocol shape as well as the signature payload", () => {
    const wrongProtocol = { ...GOLDEN, protocol: 3 } as unknown as CommandEnvelopeV2
    expect(commandEnvelopeV2Error(wrongProtocol)).toBe("v2 command needs protocol: 2")
    expect(commandSignaturePayloadV2(wrongProtocol)).not.toBe(SIGNATURE_PAYLOAD)
  })

  it("keeps ruleset selection outside the bytes authenticated by the command author", () => {
    const common = {
      seq: 1,
      ts: "2027-01-01T00:00:00.000Z",
      fact: { kind: "DIAL_SET", v: 1, actor: ACTOR, payload: { key: "AUTH_FIXTURE", value: true } },
      command: GOLDEN,
      eventIndex: 0,
      prev: "0".repeat(64),
      entityPrev: null,
    }
    const first = sealEventV2({ ...common, rulesetHash: "1".repeat(64) })
    const second = sealEventV2({ ...common, rulesetHash: "2".repeat(64) })
    expect(first.hash).not.toBe(second.hash)
    expect(commandSignaturePayloadV2(first.cause.command)).toBe(SIGNATURE_PAYLOAD)
    expect(commandSignaturePayloadV2(second.cause.command)).toBe(SIGNATURE_PAYLOAD)
    expect(verifyCommandV2(stateWithKey(), first.cause.command)).toBe(true)
    expect(verifyCommandV2(stateWithKey(), second.cause.command)).toBe(true)
  })
})
