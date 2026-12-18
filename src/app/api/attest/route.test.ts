import { createHash } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { commandSignaturePayloadV2 } from "@/core/protocol"

const harness = vi.hoisted(() => ({
  protocol: 1 as 1 | 2,
  externalSubmit: vi.fn(),
  writer: {
    state: {
      attestations: {} as Record<string, { fp: string; actHash: string; atSeq: number; inline: boolean }>,
      dials: undefined as Record<string, unknown> | undefined,
      keys: undefined as { governance: string } | undefined,
      attesters: undefined as Record<string, { name: string; retiredSeq?: number }> | undefined,
    },
    submit: vi.fn(),
  },
  getFlipWriter: vi.fn(),
}))

vi.mock("@/lib/recordRuntime", () => ({
  commandState: () => harness.writer.state,
  getFlipWriter: () => harness.getFlipWriter(),
  submitExternalCommandV2: (...args: unknown[]) => harness.externalSubmit(...args),
}))
vi.mock("@/core/activation", () => ({ protocolForNextCommand: () => harness.protocol }))
vi.mock("@/core/verify", () => ({ ed25519Verify: () => true }))
vi.mock("@/core/sequencer", () => ({ sigPayload: () => "test-payload" }))

import { GET, POST } from "./route"

const request = (body: Record<string, unknown>) => new NextRequest("http://systema.test/api/attest", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
})

const fact = () => {
  const record = JSON.stringify({ corporation: "QUARTER MACHINES", fact: "dividend paid" })
  return {
    actId: "qm-dividend-42",
    actHash: createHash("sha256").update(record).digest("hex"),
    publicKey: Buffer.from("guest-public-key").toString("base64"),
    signature: "signed-by-guest",
    record,
  }
}

describe("POST /api/attest duplicate reconciliation", () => {
  beforeEach(() => {
    harness.protocol = 1
    harness.externalSubmit.mockReset()
    harness.writer.submit.mockReset()
    harness.getFlipWriter.mockReset()
    harness.getFlipWriter.mockReturnValue(harness.writer)
    harness.writer.state.attestations = {}
  })

  it("returns the accepted sequence for a first write", async () => {
    harness.writer.submit.mockResolvedValue({ accepted: true, event: { seq: 1301 } })
    const response = await POST(request(fact()))

    expect(response.status).toBe(201)
    await expect(response.json()).resolves.toMatchObject({ ok: true, actId: "qm-dividend-42", seq: 1301 })
  })

  it("returns the folded signer and hash for an exact duplicate", async () => {
    const body = fact()
    harness.writer.state.attestations[body.actId] = {
      fp: "corp-fingerprint", actHash: body.actHash, atSeq: 1288, inline: true,
    }
    harness.writer.submit.mockResolvedValue({ accepted: false, reason: `already anchored: ${body.actId}` })

    const response = await POST(request(body))
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({
      error: `already anchored: ${body.actId}`,
      existing: { actId: body.actId, actor: "corp-fingerprint", actHash: body.actHash, seq: 1288, inline: true },
    })
  })

  it("does not present an unrelated reducer refusal as a reconciled duplicate", async () => {
    const body = fact()
    harness.writer.state.attestations[body.actId] = {
      fp: "other-fingerprint", actHash: "f".repeat(64), atSeq: 1200, inline: true,
    }
    harness.writer.submit.mockResolvedValue({ accepted: false, reason: "signature verification failed" })

    const response = await POST(request(body))
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({ error: "signature verification failed" })
  })

  it("submits the guest's exact signed command envelope after v2 activation", async () => {
    harness.protocol = 2
    const payload = fact()
    const { signature: sig, ...attestation } = payload
    const command = {
      protocol: 2 as const,
      id: "qm-dividend-42",
      command: "Attest",
      v: 1,
      actor: createHash("sha256").update(Buffer.from(payload.publicKey, "base64")).digest("hex"),
      payload: attestation,
      sig,
    }
    harness.externalSubmit.mockResolvedValue({ accepted: true, replayed: false, events: [{ seq: 1401 }] })

    const response = await POST(request({ command }))
    expect(response.status).toBe(201)
    expect(harness.externalSubmit).toHaveBeenCalledWith(command)
    expect(harness.getFlipWriter).not.toHaveBeenCalled()
    expect(harness.writer.submit).not.toHaveBeenCalled()
    await expect(response.json()).resolves.toMatchObject({
      ok: true, actId: "qm-dividend-42", seq: 1401, replayed: false,
    })
  })

  it("returns the original accepted v2 event on an exact signed retry", async () => {
    harness.protocol = 2
    const payload = fact()
    const { signature: sig, ...attestation } = payload
    const command = {
      protocol: 2 as const,
      id: "qm-dividend-42",
      command: "Attest",
      v: 1,
      actor: createHash("sha256").update(Buffer.from(payload.publicKey, "base64")).digest("hex"),
      payload: attestation,
      sig,
    }
    harness.externalSubmit.mockResolvedValue({ accepted: true, replayed: true, events: [{ seq: 1401 }] })

    const response = await POST(request({ command }))
    expect(response.status).toBe(201)
    await expect(response.json()).resolves.toMatchObject({ seq: 1401, replayed: true })
  })

  it("refuses legacy fact signatures at the v2 boundary", async () => {
    harness.protocol = 2
    const response = await POST(request(fact()))
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringContaining("caller-signed command envelope"),
    })
    expect(harness.externalSubmit).not.toHaveBeenCalled()
  })

  it("publishes the signing contract in force at the next sequence", async () => {
    expect(await (await GET()).json()).toMatchObject({ protocol: 1, signature: expect.stringContaining("ATTESTATION|1") })
    harness.protocol = 2
    expect(await (await GET()).json()).toMatchObject({ protocol: 2, signature: expect.stringContaining("systema.command.v2") })
  })

  it("pins the outside caller's v2 signing vector", () => {
    expect(commandSignaturePayloadV2({
      protocol: 2,
      id: "qm-dividend-42",
      command: "Attest",
      v: 1,
      actor: "b".repeat(64),
      payload: {
        actId: "qm-dividend-42",
        actHash: "a".repeat(64),
        publicKey: "cHVibGljLWtleQ==",
        record: '{"fact":"paid"}',
      },
    })).toBe("systema.command.v2|29e0397f7826657d720c9b9875cde5c61b39df223f3347d246d6d5082945ab79")
  })
})

describe("POST /api/attest asks who is signing before the writer hears of it (2026-11-15 review)", () => {
  const guestFp = createHash("sha256").update(Buffer.from(fact().publicKey, "base64")).digest("hex")
  const v2 = () => {
    const { signature: _signature, ...payload } = fact()
    return { command: { protocol: 2, id: "attest-qm-dividend-42", command: "Attest", v: 1, actor: guestFp, payload, sig: "signed-by-guest" } }
  }
  beforeEach(() => {
    harness.protocol = 1
    harness.externalSubmit.mockReset().mockResolvedValue({ accepted: true, replayed: false, events: [{ seq: 1401 }] })
    harness.writer.submit.mockReset().mockResolvedValue({ accepted: true, event: { seq: 1301 } })
    harness.getFlipWriter.mockReset().mockReturnValue(harness.writer)
    harness.writer.state.attestations = {}
    harness.writer.state.dials = { AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24 }
    harness.writer.state.keys = { governance: "governance-fp" }
    harness.writer.state.attesters = {}
  })
  afterEach(() => {
    harness.writer.state.dials = undefined
    harness.writer.state.keys = undefined
    harness.writer.state.attesters = undefined
  })

  for (const protocol of [1, 2] as const) {
    const body = () => protocol === 1 ? fact() : v2()
    const submit = () => protocol === 1 ? harness.writer.submit : harness.externalSubmit
    it(`v${protocol}: a key nobody named is refused 403 in the core's words, and nothing is submitted`, async () => {
      harness.protocol = protocol
      const response = await POST(request(body()))
      expect(response.status).toBe(403)
      await expect(response.json()).resolves.toEqual({ error: "only a named attester may attest (Amendment 16, Part A)" })
      expect(harness.writer.submit).not.toHaveBeenCalled()
      expect(harness.externalSubmit).not.toHaveBeenCalled()
    })
    it(`v${protocol}: a retired attester is refused the same way`, async () => {
      harness.protocol = protocol
      harness.writer.state.attesters = { [guestFp]: { name: "QUARTER MACHINES", retiredSeq: 40_000 } }
      expect((await POST(request(body()))).status).toBe(403)
      expect(submit()).not.toHaveBeenCalled()
    })
    it(`v${protocol}: a named attester reaches the writer`, async () => {
      harness.protocol = protocol
      harness.writer.state.attesters = { [guestFp]: { name: "QUARTER MACHINES" } }
      expect((await POST(request(body()))).status).toBe(201)
      expect(submit()).toHaveBeenCalledTimes(1)
    })
    it(`v${protocol}: governance's own key reaches the writer`, async () => {
      harness.protocol = protocol
      harness.writer.state.keys = { governance: guestFp }
      expect((await POST(request(body()))).status).toBe(201)
      expect(submit()).toHaveBeenCalledTimes(1)
    })
    it(`v${protocol}: before Amendment 16's dial is recorded the door refuses nobody`, async () => {
      harness.protocol = protocol
      harness.writer.state.dials = {}
      expect((await POST(request(body()))).status).toBe(201)
      expect(submit()).toHaveBeenCalledTimes(1)
    })
    it(`v${protocol}: the archived Chain terminus is refused to anyone but governance`, async () => {
      harness.protocol = protocol
      harness.writer.state.attesters = { [guestFp]: { name: "QUARTER MACHINES" } }
      const b = body() as Record<string, unknown>
      const target = (protocol === 1 ? b : (b.command as { payload: Record<string, unknown> }).payload)
      target.actId = "systema-chain-archive-terminus-v1"
      const response = await POST(request(b))
      expect(response.status).toBe(403)
      await expect(response.json()).resolves.toEqual({ error: "the archived Chain terminus is governance's voice alone" })
      expect(submit()).not.toHaveBeenCalled()
    })
  }
})
