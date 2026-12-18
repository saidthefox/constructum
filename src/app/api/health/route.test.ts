import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const harness = vi.hoisted(() => ({
  writer: vi.fn(),
  cursor: vi.fn(),
  database: vi.fn(),
  release: vi.fn(),
  dials: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({ prisma: {} }))
vi.mock("@/lib/recordRuntime", () => ({ getFlipWriterStatus: () => harness.writer() }))
vi.mock("@/projector/cursor", () => ({ projectionPosition: (...args: unknown[]) => harness.cursor(...args) }))
vi.mock("@/lib/databaseInstance", () => ({ databaseInstanceId: (...args: unknown[]) => harness.database(...args) }))
vi.mock("@/lib/applicationRelease", () => ({ applicationReleaseId: (...args: unknown[]) => harness.release(...args) }))
vi.mock("@/record/liveDials", () => ({ liveDials: () => harness.dials() }))

import { GET } from "./route"

const releaseId = "a".repeat(64)
const databaseInstance = "b".repeat(64)
const recordHash = "c".repeat(64)

describe("GET /api/health", () => {
  beforeEach(() => {
    process.env.SYSTEMA_ENVIRONMENT = "production"
    process.env.SYSTEMA_RELEASE_ID = releaseId
    process.env.SHADOW_LOG = "1"
    process.env.FLIP_WRITES = "1"
    harness.writer.mockReset().mockReturnValue({ seq: 42, hash: recordHash, halted: null })
    harness.cursor.mockReset().mockResolvedValue({ seq: 42, eventHash: recordHash })
    harness.database.mockReset().mockResolvedValue(databaseInstance)
    harness.release.mockReset().mockReturnValue(releaseId)
    harness.dials.mockReset().mockReturnValue({ JUDGE_BAR: 4 })
  })

  afterEach(() => {
    for (const name of ["SYSTEMA_ENVIRONMENT", "SYSTEMA_RELEASE_ID", "SHADOW_LOG", "FLIP_WRITES"]) {
      delete process.env[name]
    }
  })

  it("is ready only with one release-bound database, record, projection, and runtime policy", async () => {
    const response = await GET()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ready: true,
      record: { seq: 42, hash: recordHash, halted: null },
      projection: { seq: 42, hash: recordHash },
      databaseInstance,
      applicationReleaseId: releaseId,
      lag: 0,
      runtimePolicy: {
        environment: "production",
        authority: { shadowLog: true, flipWrites: true },
        dials: { JUDGE_BAR: 4 },
      },
    })
    expect(harness.release).toHaveBeenCalledWith({
      required: true,
      enforceImmutable: true,
      configuredReleaseId: releaseId,
    })
  })

  it.each([
    ["halted writer", () => harness.writer.mockReturnValue({ seq: 42, hash: recordHash, halted: "projection failed" })],
    ["cursor lag", () => harness.cursor.mockResolvedValue({ seq: 41, eventHash: "d".repeat(64) })],
    ["unknown tier", () => { process.env.SYSTEMA_ENVIRONMENT = "preview" }],
    ["unbound release", () => harness.release.mockReturnValue(null)],
  ])("refuses %s", async (_name, mutate) => {
    mutate()
    const response = await GET()
    expect(response.status).toBe(503)
    expect((await response.json()).ready).toBe(false)
  })

  it("does not disclose an internal readiness exception", async () => {
    harness.database.mockRejectedValue(new Error("postgresql://role:secret@private-host/systema"))
    const response = await GET()
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ ready: false, error: "readiness proof failed" })
  })
})
