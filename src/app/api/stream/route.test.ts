import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ findMany: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: { contribution: { findMany: (...args: unknown[]) => h.findMany(...args) } } }))

import { GET } from "./route"

const get = (query: string) => GET(new NextRequest(`http://systema.test/api/stream${query}`))
const take = () => (h.findMany.mock.calls[0][0] as { take: number }).take

// 2026-12-14 security pass, A3. Prisma reads a negative `take` as "the last n rows", so
// `limit=-1000000` returned the whole Contribution table to an anonymous caller.
describe("GET /api/stream limit", () => {
  beforeEach(() => { h.findMany.mockReset().mockResolvedValue([]) })

  it("defaults to 50 and caps at 200", async () => {
    await get("")
    expect(take()).toBe(50)
    h.findMany.mockClear()
    await get("?limit=5000")
    expect(take()).toBe(200)
  })

  it("never hands Prisma a negative or non-numeric take", async () => {
    await get("?limit=-1000000")
    expect(take()).toBe(1)
    h.findMany.mockClear()
    await get("?limit=abc")
    expect(take()).toBe(50)
    h.findMany.mockClear()
    await get("?limit=0")
    expect(take()).toBe(1)
  })

  it("refuses a date or an act type the query would throw on", async () => {
    expect((await get("?before=not-a-date")).status).toBe(400)
    expect((await get("?actType=NOPE")).status).toBe(400)
    expect(h.findMany).not.toHaveBeenCalled()
    expect((await get("?before=2026-12-01T00:00:00Z&actType=LABEL")).status).toBe(200)
  })
})
