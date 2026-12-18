import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const h = vi.hoisted(() => ({ fold: null as unknown }))

vi.mock("@/lib/recordRuntime", () => ({
  commandState: () => h.fold,
  commandEvents: () => null,
}))
vi.mock("@/lib/auth", () => ({
  getContributor: async () => null,
}))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import { GET as orient } from "./orient/route"
import { GET as pending } from "./pending/route"

beforeEach(() => { h.fold = null })

describe("public quorum authority failures", () => {
  it("makes orient explicitly unavailable when the canonical fold is unavailable", async () => {
    const response = await orient(new NextRequest("http://systema.test/api/orient"))

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({
      error: "canonical fold state is unavailable; orient cannot describe the game",
      source: "canonical-fold",
    })
  })

  it("makes the CORS pending surface explicitly unavailable instead of falling back to rows", async () => {
    const response = await pending(new NextRequest("http://systema.test/api/pending"))

    expect(response.status).toBe(503)
    expect(response.headers.get("access-control-allow-origin")).toBe("*")
    await expect(response.json()).resolves.toEqual({
      error: "canonical fold state is unavailable; pending cannot describe the judgment queue",
      source: "canonical-fold",
    })
  })
})
