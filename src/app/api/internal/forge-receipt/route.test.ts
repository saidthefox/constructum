import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const TOKEN = "a".repeat(64)
const TX = `0x${"b".repeat(64)}`
const temp = mkdtempSync(join(tmpdir(), "systema-forge-bridge-test-"))
const tokenFile = join(temp, "token")

const harness = vi.hoisted(() => ({ admit: vi.fn() }))

vi.mock("@/lib/admitForgeReceipt", () => ({
  admitForgeReceipt: (...args: unknown[]) => harness.admit(...args),
  forgeReceiptErrorStatus: () => 409,
  forgeReceiptErrorBody: (error: Error) => ({ error: error.message, permanent: false }),
}))

import { POST } from "./route"

function request(token = TOKEN) {
  return new NextRequest("http://127.0.0.1/api/internal/forge-receipt", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ txHash: TX }),
  })
}

describe("POST /api/internal/forge-receipt", () => {
  beforeEach(() => {
    writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 })
    process.env.WORLD_SESSION_ISS = "systema-test"
    process.env.FORGE_LIFECYCLE_ENVIRONMENT = "staging"
    process.env.FORGE_LIFECYCLE_TOKEN_FILE = tokenFile
    harness.admit.mockReset().mockResolvedValue({ admitted: "INGOT_FORGED", txHash: TX, seq: 8, replayed: false })
  })

  afterAll(() => {
    delete process.env.FORGE_LIFECYCLE_ENVIRONMENT
    delete process.env.FORGE_LIFECYCLE_TOKEN_FILE
    delete process.env.WORLD_SESSION_ISS
    rmSync(temp, { recursive: true, force: true })
  })

  it("admits a receipt only with the dedicated instance-bound bridge token", async () => {
    const response = await POST(request())
    expect(response.status).toBe(201)
    expect(harness.admit).toHaveBeenCalledWith(TX)
  })

  it("admits on production only when both the environment and issuer name production", async () => {
    process.env.FORGE_LIFECYCLE_ENVIRONMENT = "prod"
    process.env.WORLD_SESSION_ISS = "systema"
    const response = await POST(request())
    expect(response.status).toBe(201)
    expect(harness.admit).toHaveBeenCalledWith(TX)
  })

  it("fails closed for the wrong token or an environment/issuer mismatch", async () => {
    expect((await POST(request("c".repeat(64)))).status).toBe(404)
    process.env.WORLD_SESSION_ISS = "systema"
    expect((await POST(request())).status).toBe(404)
    process.env.FORGE_LIFECYCLE_ENVIRONMENT = "prod"
    process.env.WORLD_SESSION_ISS = "systema-test"
    expect((await POST(request())).status).toBe(404)
    expect(harness.admit).not.toHaveBeenCalled()
  })
})
