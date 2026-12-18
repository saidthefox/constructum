import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const harness = vi.hoisted(() => ({
  verifySiweMessage: vi.fn(),
  getIsUserVerified: vi.fn(),
  mintSession: vi.fn(),
  nudgeHand: vi.fn(),
  nudgeIdentityAliases: vi.fn(),
  resolveHouse: vi.fn(),
  foldState: vi.fn(),
  sessionHumanAuthority: vi.fn(),
}))

vi.mock("@worldcoin/minikit-js/siwe", () => ({
  verifySiweMessage: (...args: unknown[]) => harness.verifySiweMessage(...args),
}))
vi.mock("@worldcoin/minikit-js/address-book", () => ({
  getIsUserVerified: (...args: unknown[]) => harness.getIsUserVerified(...args),
}))
vi.mock("@/lib/worldSession", () => ({
  mintSession: (...args: unknown[]) => harness.mintSession(...args),
}))
vi.mock("@/lib/nudge", () => ({
  nudgeHand: (...args: unknown[]) => harness.nudgeHand(...args),
  nudgeIdentityAliases: (...args: unknown[]) => harness.nudgeIdentityAliases(...args),
}))
vi.mock("@/lib/house", () => ({
  resolveHouse: (...args: unknown[]) => harness.resolveHouse(...args),
}))
vi.mock("@/command/door", () => ({
  foldState: (...args: unknown[]) => harness.foldState(...args),
}))
vi.mock("@/lib/humanAuthority", () => ({
  sessionHumanAuthority: (...args: unknown[]) => harness.sessionHumanAuthority(...args),
}))

import { GET, POST } from "./route"

const ORIGIN = "https://systema.example.invalid"
const ADDRESS = "0x1111111111111111111111111111111111111111"
const STATEMENT = "Enter Systema Constructum as yourself."

async function nonce(): Promise<string> {
  const response = await GET()
  expect(response.status).toBe(200)
  return (await response.json()).nonce
}

function request(value: string, address = ADDRESS) {
  return new NextRequest(`${ORIGIN}/api/auth/world/wallet`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ payload: { address, message: "signed", signature: "0xsigned" }, nonce: value }),
  })
}

function verified(overrides: Record<string, unknown> = {}) {
  return {
    isValid: true,
    siweMessageData: {
      domain: "systema.example.invalid",
      address: ADDRESS,
      statement: STATEMENT,
      uri: `${ORIGIN}/`,
      version: "1",
      chain_id: 480,
      ...overrides,
    },
  }
}

describe("World wallet authentication boundary", () => {
  beforeEach(() => {
    vi.unstubAllEnvs()
    vi.stubEnv("WORLD_WALLET_AUTH_ORIGIN", ORIGIN)
    vi.stubEnv("WORLD_SESSION_SECRET", "test-session-secret")
    vi.stubEnv("WALLET_AUTH_ANY", "0")
    harness.verifySiweMessage.mockReset().mockResolvedValue(verified())
    harness.getIsUserVerified.mockReset().mockResolvedValue(true)
    harness.mintSession.mockReset().mockReturnValue("world-session-token")
    harness.nudgeIdentityAliases.mockReset().mockReturnValue(["wallet-alias"])
    harness.nudgeHand.mockReset().mockReturnValue({ size: 3, remaining: 3 })
    harness.resolveHouse.mockReset().mockResolvedValue(null)
    harness.foldState.mockReset().mockReturnValue({ seq: 42, ts: "2026-09-13T00:00:00.000Z" })
    harness.sessionHumanAuthority.mockReset().mockResolvedValue({
      error: "this sign-in proves wallet control, not one unique human", status: 403,
    })
  })

  it("mints only after the signature names Systema, its purpose, and World Chain", async () => {
    const value = await nonce()
    const response = await POST(request(value))

    expect(response.status).toBe(201)
    expect(response.headers.get("cache-control")).toBe("no-store, private")
    expect(await response.json()).toMatchObject({
      ok: true,
      token: "world-session-token",
      needsFounding: true,
      canExerciseHumanPowers: false,
      hand: null,
    })
    expect(harness.verifySiweMessage).toHaveBeenCalledWith(
      expect.objectContaining({ address: ADDRESS }), value, STATEMENT,
    )
    expect(harness.getIsUserVerified).toHaveBeenCalledWith(ADDRESS)
    expect(harness.mintSession).toHaveBeenCalledWith(`wallet:${ADDRESS}`, "wallet", false)
  })

  it("shows one canonical House hand after the wallet has been linked", async () => {
    harness.resolveHouse.mockResolvedValue({ id: "house-1", label: "One", fingerprint: "house-fp" })
    harness.sessionHumanAuthority.mockResolvedValue({
      identity: "house:house-1",
      aliases: ["house:house-1", `wallet:${ADDRESS}`],
      signer: "house-fp",
      basis: "house",
    })
    const response = await POST(request(await nonce()))

    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({
      house: "house-fp", canExerciseHumanPowers: true, hand: { remaining: 3 },
    })
  })

  it.each([
    ["domain", { domain: "phishing.example" }, "different domain"],
    ["URI", { uri: "https://phishing.example/" }, "different URI origin"],
    ["purpose", { statement: "Sign in somewhere else" }, "different purpose"],
    ["version", { version: "2" }, "unsupported SIWE version"],
    ["chain", { chain_id: 1 }, "not for World Chain"],
  ])("rejects a valid signature with the wrong %s binding", async (_name, mismatch, reason) => {
    harness.verifySiweMessage.mockResolvedValue(verified(mismatch as Record<string, unknown>))
    const value = await nonce()
    const response = await POST(request(value))

    expect(response.status).toBe(403)
    expect((await response.json()).error).toContain(reason)
    expect(harness.getIsUserVerified).not.toHaveBeenCalled()
    expect(harness.mintSession).not.toHaveBeenCalled()

    // Even a fully signed refusal consumes the challenge. It cannot be replayed after the caller
    // changes some unsigned wrapper field or after configuration changes.
    const replay = await POST(request(value))
    expect(replay.status).toBe(401)
  })

  it("accepts this exact site whether World App signs its host or its full origin", async () => {
    // World App changed which of the two it sends; both name this site and nothing else
    // (production refusal, 2026-09-19: signed "https://<host>" against an expected "<host>").
    for (const domain of [new URL(ORIGIN).host, ORIGIN]) {
      harness.verifySiweMessage.mockResolvedValue(verified({ domain }))
      const response = await POST(request(await nonce()))
      expect(response.status, `domain ${domain}`).toBeLessThan(300)
    }
  })

  it.each([
    ["http scheme", "http://systema.example.invalid"],
    ["a trailing path", "https://systema.example.invalid/"],
    ["another host", "https://phishing.example"],
    ["a port", "systema.example.invalid:8443"],
  ])("still refuses a domain written with %s", async (_name, domain) => {
    harness.verifySiweMessage.mockResolvedValue(verified({ domain }))
    const response = await POST(request(await nonce()))
    expect(response.status).toBe(403)
    expect((await response.json()).error).toContain("different domain")
  })

  it("records which host a refused signature actually named, and no secret beside it", async () => {
    // A mini app webview shows no address bar, so a refusal that names nothing leaves an operator
    // unable to tell a misconfigured app from a signature meant for another site (2026-09-19).
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    harness.verifySiweMessage.mockResolvedValue(verified({ domain: "world.org", uri: "https://world.org/mini-app" }))
    const response = await POST(request(await nonce()))
    expect(response.status).toBe(403)

    const line = warn.mock.calls.map(call => String(call[0])).join("\n")
    expect(line).toContain("signed domain=world.org")
    expect(line).toContain("uri=https://world.org/mini-app")
    expect(line).toContain(`expected domain=${new URL(ORIGIN).host}`)
    expect(line).toContain("chain=480")
    // The message fields are public; the wallet address, its signature bytes and the nonce are not.
    expect(line).not.toMatch(/0x[0-9a-fA-F]{8}/)
    warn.mockRestore()
  })

  it("fails closed when the expected public origin is absent or not an exact HTTPS origin", async () => {
    for (const value of [undefined, "http://systema.example.invalid", `${ORIGIN}/path`, `${ORIGIN}/`]) {
      if (value === undefined) vi.stubEnv("WORLD_WALLET_AUTH_ORIGIN", "")
      else vi.stubEnv("WORLD_WALLET_AUTH_ORIGIN", value)
      const response = await GET()
      expect(response.status).toBe(503)
    }
    expect(harness.verifySiweMessage).not.toHaveBeenCalled()
  })

  it("does not turn a signed but unverified wallet into a personhood session", async () => {
    harness.getIsUserVerified.mockResolvedValue(false)
    const response = await POST(request(await nonce()))

    expect(response.status).toBe(403)
    expect((await response.json()).error).toContain("not a verified World ID holder")
    expect(harness.mintSession).not.toHaveBeenCalled()
  })
})
