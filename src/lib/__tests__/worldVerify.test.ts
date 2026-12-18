import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  isHouseFoundingProof, verifyWorldProof, WORLD_ENVIRONMENT, worldSignalHash, WorldVerificationUnavailable,
} from "../worldVerify"

const prior = {
  mode: process.env.TEST_HUMAN_MODE,
  key: process.env.TEST_HUMAN_KEY,
  rp: process.env.WORLD_RP_ID,
  app: process.env.WORLD_APP_ID,
}

describe("test-human simulation capability", () => {
  beforeEach(() => {
    process.env.TEST_HUMAN_MODE = "1"
    process.env.TEST_HUMAN_KEY = "test-capability-that-is-at-least-32-bytes-long"
    delete process.env.WORLD_RP_ID
    delete process.env.WORLD_APP_ID
  })

  afterEach(() => {
    for (const [name, value] of [
      ["TEST_HUMAN_MODE", prior.mode],
      ["TEST_HUMAN_KEY", prior.key],
      ["WORLD_RP_ID", prior.rp],
      ["WORLD_APP_ID", prior.app],
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  it("mints the deterministic test identity only with the separate capability", async () => {
    const proof = await verifyWorldProof(
      { simulated: "newcomer-one" },
      "signin",
      process.env.TEST_HUMAN_KEY,
    )
    expect(proof).toEqual({
      id: "0x461c82197df8ff7dcefd4b3fdddad23a1c0a8482cf9d754f2ef5728954045bbf",
      kind: "uniqueness",
      protocol: "simulation",
      credential: "simulated-proof-of-human",
    })
  })

  it("fails closed when the capability is absent, wrong, or misconfigured", async () => {
    expect(await verifyWorldProof({ simulated: "newcomer-one" }, "signin")).toBeNull()
    expect(await verifyWorldProof({ simulated: "newcomer-one" }, "signin", "wrong")).toBeNull()
    process.env.TEST_HUMAN_KEY = "too-short"
    expect(await verifyWorldProof({ simulated: "newcomer-one" }, "signin", "too-short")).toBeNull()
  })

  it("requires the exact intent signal in simulated ceremonies", async () => {
    const proof = { simulated: "newcomer-one", signal: "systema.house.found.v1:subject" }
    await expect(verifyWorldProof(
      proof, "signin", process.env.TEST_HUMAN_KEY, proof.signal,
    )).resolves.toMatchObject({ kind: "uniqueness" })
    await expect(verifyWorldProof(
      proof, "signin", process.env.TEST_HUMAN_KEY, "systema.house.found.v1:someone-else",
    )).resolves.toBeNull()
  })
})

describe("World proof signal binding", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    delete process.env.WORLD_RP_ID
  })

  it("uses IDKit's keccak-to-field signal encoding", () => {
    expect(worldSignalHash("test")).toBe(
      "0x009c22ff5f21f0b81b113e63f7db6da94fedef11b2119b4088b89664fb9a3cb6",
    )
  })

  it("rejects absent, malformed, extra, and cross-intent signals before remote verification", async () => {
    process.env.WORLD_RP_ID = "rp_test"
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)
    const signal = "systema.house.found.v1:subject"
    const validResponse = { signal_hash: worldSignalHash(signal) }

    for (const responses of [
      [],
      [{}],
      [{ signal_hash: "not-hex" }],
      [{ signal_hash: worldSignalHash("another-intent") }],
      [validResponse, validResponse],
    ]) {
      await expect(verifyWorldProof(
        { protocol_version: "4.0", action: "signin", responses }, "signin", null, signal,
      )).resolves.toBeNull()
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it("accepts an exactly signal-bound uniqueness proof after World verifies it", async () => {
    process.env.WORLD_RP_ID = "rp_test"
    const signal = "systema.house.found.v1:subject"
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, action: "signin", nullifier: "0xAbCd" }),
    }))

    await expect(verifyWorldProof({
      protocol_version: "4.0",
      action: "signin",
      responses: [{
        identifier: "proof_of_human", issuer_schema_id: 1, signal_hash: worldSignalHash(signal), proof: ["0x1"],
      }],
    }, "signin", null, signal)).resolves.toEqual({
      id: `0x${"0".repeat(60)}abcd`, kind: "uniqueness",
      protocol: "4.0", credential: "proof_of_human",
    })
  })

  it("preserves an accepted legacy proof's distinct protocol and credential namespace", async () => {
    process.env.WORLD_RP_ID = "rp_test"
    const signal = "systema.house.found.v1:subject"
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, action: "signin", nullifier: "0x1234" }),
    }))

    const proof = await verifyWorldProof({
      protocol_version: "3.0",
      action: "signin",
      responses: [{ identifier: "orb", signal_hash: worldSignalHash(signal), proof: "0x1" }],
    }, "signin", null, signal)
    expect(proof).toMatchObject({
      kind: "uniqueness", protocol: "3.0", credential: "orb",
    })
    expect(isHouseFoundingProof(proof!)).toBe(false)
  })

  it("grants House founding only to v4 proof-of-human uniqueness or gated simulation", () => {
    expect(isHouseFoundingProof({
      id: "one", kind: "uniqueness", protocol: "4.0", credential: "proof_of_human",
    })).toBe(true)
    expect(isHouseFoundingProof({
      id: "two", kind: "uniqueness", protocol: "4.0", credential: "passport",
    })).toBe(false)
    expect(isHouseFoundingProof({
      id: "three", kind: "session", protocol: "4.0", credential: "proof_of_human",
    })).toBe(false)
  })

  it("keeps verifier outages retryable instead of misreporting the proof as invalid", async () => {
    process.env.WORLD_RP_ID = "rp_test"
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network unavailable")))

    await expect(verifyWorldProof({ protocol_version: "4.0", responses: [{}] }, "signin"))
      .rejects.toBeInstanceOf(WorldVerificationUnavailable)
  })

  it("fails unavailable on malformed identity data in an otherwise successful response", async () => {
    process.env.WORLD_RP_ID = "rp_test"
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, action: "signin", nullifier: "not-a-field-element" }),
    }))

    await expect(verifyWorldProof({ protocol_version: "4.0", responses: [{}] }, "signin"))
      .rejects.toBeInstanceOf(WorldVerificationUnavailable)
  })
})

describe("World ID environment pin", () => {
  const signal = "systema.house.found.v1:subject"
  const v4Human = (environment: string) => ({
    protocol_version: "4.0",
    action: "signin",
    environment,
    responses: [{
      identifier: "proof_of_human", issuer_schema_id: 1, signal_hash: worldSignalHash(signal), proof: ["0x1"],
    }],
  })
  const verified = (extra: Record<string, unknown> = {}) => vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ success: true, action: "signin", nullifier: "0xabcd", ...extra }),
  })

  beforeEach(() => { process.env.WORLD_RP_ID = "rp_test" })
  afterEach(() => {
    vi.unstubAllGlobals()
    delete process.env.WORLD_RP_ID
  })

  it("asks World to verify in production whatever environment the caller's result names", async () => {
    expect(WORLD_ENVIRONMENT).toBe("production")
    for (const environment of ["staging", "sandbox", "production"]) {
      const fetch = verified({ environment: "production" })
      vi.stubGlobal("fetch", fetch)
      await verifyWorldProof(v4Human(environment), "signin", null, signal)
      const sent = JSON.parse(fetch.mock.calls[0][1].body)
      expect(sent.environment).toBe("production")
      expect(sent.responses).toEqual(v4Human(environment).responses)
    }
  })

  it("adds the production pin when the caller's result names no environment", async () => {
    const fetch = verified()
    vi.stubGlobal("fetch", fetch)
    const { environment: _omitted, ...bare } = v4Human("production")
    await verifyWorldProof(bare, "signin", null, signal)
    expect(JSON.parse(fetch.mock.calls[0][1].body).environment).toBe("production")
  })

  it("refuses a verified response that reports a test environment", async () => {
    for (const environment of ["staging", "sandbox"]) {
      vi.stubGlobal("fetch", verified({ environment }))
      await expect(verifyWorldProof(v4Human("staging"), "signin", null, signal)).resolves.toBeNull()
    }
  })

  it("accepts a production response as a House-founding proof", async () => {
    vi.stubGlobal("fetch", verified({
      environment: "production",
      results: [{ identifier: "proof_of_human", success: true, nullifier: "0xabcd" }],
    }))
    const proof = await verifyWorldProof(v4Human("production"), "signin", null, signal)
    expect(proof).toMatchObject({ kind: "uniqueness", protocol: "4.0", credential: "proof_of_human" })
    expect(isHouseFoundingProof(proof!)).toBe(true)
  })
})

describe("verified credential binding", () => {
  const signal = "systema.house.found.v1:subject"
  const claim = (response: Record<string, unknown>) => ({
    protocol_version: "4.0",
    action: "signin",
    responses: [{ signal_hash: worldSignalHash(signal), proof: ["0x1"], ...response }],
  })
  const verified = (extra: Record<string, unknown> = {}) => vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ success: true, action: "signin", nullifier: "0xabcd", environment: "production", ...extra }),
  })

  beforeEach(() => { process.env.WORLD_RP_ID = "rp_test" })
  afterEach(() => {
    vi.unstubAllGlobals()
    delete process.env.WORLD_RP_ID
  })

  it("will not found a House on a proof_of_human label over another issuer schema", async () => {
    for (const issuer_schema_id of [11, 9303, undefined]) {
      vi.stubGlobal("fetch", verified())
      const proof = await verifyWorldProof(
        claim({ identifier: "proof_of_human", issuer_schema_id }), "signin", null, signal,
      )
      expect(proof).toMatchObject({ kind: "uniqueness", protocol: "4.0", credential: null })
      expect(isHouseFoundingProof(proof!)).toBe(false)
    }
  })

  it("will not found a House when World's per-response results disagree with the claim", async () => {
    for (const results of [
      [{ identifier: "selfie", success: true }],
      [{ identifier: "proof_of_human", success: false }],
      [{ identifier: "proof_of_human", success: true }, { identifier: "selfie", success: true }],
      [],
    ]) {
      vi.stubGlobal("fetch", verified({ results }))
      const proof = await verifyWorldProof(
        claim({ identifier: "proof_of_human", issuer_schema_id: 1 }), "signin", null, signal,
      )
      expect(proof?.credential).toBeNull()
      expect(isHouseFoundingProof(proof!)).toBe(false)
    }
  })

  it("keeps other credentials' labels for ordinary sign-in", async () => {
    vi.stubGlobal("fetch", verified({ results: [{ identifier: "selfie", success: true }] }))
    await expect(verifyWorldProof(
      claim({ identifier: "selfie", issuer_schema_id: 11 }), "signin", null, signal,
    )).resolves.toMatchObject({ kind: "uniqueness", credential: "selfie" })
  })
})
