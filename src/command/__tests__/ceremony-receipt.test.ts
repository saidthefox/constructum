import { beforeEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({
  rows: new Map<string, Record<string, unknown>>(),
  creates: 0,
  updates: 0,
}))

vi.mock("../../lib/prisma", () => ({
  prisma: {
    ceremonyReceipt: {
      findUnique: vi.fn(async ({ where: { id } }: { where: { id: string } }) => db.rows.get(id) ?? null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (db.rows.has(String(data.id))) throw new Error("duplicate")
        db.creates++
        const row = { ...data, responseCiphertext: null, statusCode: null }
        db.rows.set(String(data.id), row)
        return row
      }),
      update: vi.fn(async ({ where: { id }, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        db.updates++
        const row = { ...db.rows.get(id), ...data }
        db.rows.set(id, row)
        return row
      }),
    },
  },
}))

import { withCeremonyReceipt } from "../ceremony-receipt"

const opts = (overrides: Partial<Parameters<typeof withCeremonyReceipt<{ resourceId: string; rawKey: string }>>[0]> = {}) => ({
  scope: "test.birth.v1",
  actor: "credential-subject",
  requestId: "retry-7",
  request: { label: "Fable" },
  makePlan: vi.fn(() => ({ resourceId: "agent-planned", rawKey: "raw-secret" })),
  execute: vi.fn(async (plan: { resourceId: string; rawKey: string }) => ({
    body: { ok: true, rawKey: plan.rawKey }, status: 201,
  })),
  ...overrides,
})

describe("durable ceremony response receipts", () => {
  beforeEach(() => {
    process.env.CHAINKEY_MASTER_KEY = "11".repeat(32)
    delete process.env.CHAINKEY_ALLOW_PLAINTEXT
    db.rows.clear()
    db.creates = 0
    db.updates = 0
  })

  it("replays the exact encrypted terminal response without running the ceremony twice", async () => {
    const first = opts()
    expect(await withCeremonyReceipt(first)).toEqual({ body: { ok: true, rawKey: "raw-secret" }, status: 201 })
    const retry = opts()
    expect(await withCeremonyReceipt(retry)).toEqual({
      body: { ok: true, rawKey: "raw-secret" }, status: 201, replayed: true,
    })
    expect(first.execute).toHaveBeenCalledTimes(1)
    expect(retry.execute).not.toHaveBeenCalled()
    expect(retry.makePlan).not.toHaveBeenCalled()
    expect(db.creates).toBe(1)
    expect(db.updates).toBe(1)
    const stored = [...db.rows.values()][0]
    expect(String(stored.planCiphertext)).not.toContain("raw-secret")
    expect(String(stored.responseCiphertext)).not.toContain("raw-secret")
  })

  it("resumes with the original durable plan after a process-gap failure", async () => {
    const failed = opts({ execute: vi.fn(async () => { throw new Error("process died") }) })
    await expect(withCeremonyReceipt(failed)).rejects.toThrow("process died")

    const resumed = opts()
    expect(await withCeremonyReceipt(resumed)).toMatchObject({ status: 201 })
    expect(resumed.execute).toHaveBeenCalledWith({ resourceId: "agent-planned", rawKey: "raw-secret" })
    expect(resumed.makePlan).not.toHaveBeenCalled()
    expect(db.creates).toBe(1)
  })

  it("refuses reuse of one actor-scoped key for different intent", async () => {
    await withCeremonyReceipt(opts())
    const conflict = opts({ request: { label: "Different" } })
    expect(await withCeremonyReceipt(conflict)).toEqual({
      body: { error: "idempotency key already used for a different ceremony request" }, status: 409,
    })
    expect(conflict.execute).not.toHaveBeenCalled()
  })

  it("fails closed if valid ciphertext is substituted across receipt rows or statuses", async () => {
    await withCeremonyReceipt(opts({ requestId: "retry-a" }))
    await withCeremonyReceipt(opts({ requestId: "retry-b" }))
    const [a, b] = [...db.rows.values()]
    a.responseCiphertext = b.responseCiphertext
    await expect(withCeremonyReceipt(opts({ requestId: "retry-a" }))).rejects.toThrow("not bound to this receipt")

    a.responseCiphertext = b.responseCiphertext
    a.statusCode = 202
    b.statusCode = 202
    await expect(withCeremonyReceipt(opts({ requestId: "retry-b" }))).rejects.toThrow("status is not bound")
  })

  it("does not freeze an operational 5xx and serializes simultaneous exact calls", async () => {
    const transient = opts({ execute: vi.fn(async plan => ({ body: { error: plan.resourceId }, status: 503 })) })
    expect((await withCeremonyReceipt(transient)).status).toBe(503)
    const recovered = opts()
    expect((await withCeremonyReceipt(recovered)).status).toBe(201)
    expect(recovered.execute).toHaveBeenCalledWith({ resourceId: "agent-planned", rawKey: "raw-secret" })

    db.rows.clear()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const first = opts({ execute: vi.fn(async plan => { await gate; return { body: { ok: true, rawKey: plan.rawKey }, status: 201 } }) })
    const second = opts()
    const a = withCeremonyReceipt(first)
    const b = withCeremonyReceipt(second)
    release()
    expect(await a).toMatchObject({ status: 201 })
    expect(await b).toMatchObject({ status: 201, replayed: true })
    expect(second.execute).not.toHaveBeenCalled()
  })

  it("preserves the legacy unkeyed path without touching receipt storage", async () => {
    const legacy = opts({ requestId: undefined })
    expect((await withCeremonyReceipt(legacy)).status).toBe(201)
    expect(db.rows.size).toBe(0)
  })
})
