import { beforeEach, describe, expect, it, vi } from "vitest"
import type { CoreState } from "@/core/types"

const harness = vi.hoisted(() => ({
  fold: null as CoreState | null,
  seats: [] as string[],
  queried: [] as string[][],
}))

vi.mock("../../command/door", () => ({ foldState: () => harness.fold }))
vi.mock("../prisma", () => ({
  prisma: {
    user: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) => {
        harness.queried.push(where.id.in)
        return where.id.in.filter(id => harness.seats.includes(id)).map(id => ({ id }))
      },
    },
  },
}))

import { humanVoiceOpen, seatedHumans } from "../judge"

beforeEach(() => {
  harness.fold = null
  harness.seats = []
  harness.queried = []
  delete process.env.HUMAN_VOICE_OPEN
})

describe("seatedHumans", () => {
  it("returns only positively identified housed human seats and deduplicates the query", async () => {
    harness.seats = ["seat-1"]
    expect([...(await seatedHumans(["seat-1", "seat-1", "court-1", "shadow-1", null]))]).toEqual(["seat-1"])
    expect(harness.queried).toEqual([["seat-1", "court-1", "shadow-1"]])
  })

  it("does not query PostgreSQL for an agent-only market", async () => {
    expect((await seatedHumans([null, null])).size).toBe(0)
    expect(harness.queried).toEqual([])
  })
})

describe("humanVoiceOpen", () => {
  it("reads the weightless-human rule from canonical state", () => {
    harness.fold = { dials: { SCREEN_HUMAN_STAKE_MIN_MILLI: 0 } } as unknown as CoreState
    expect(humanVoiceOpen()).toBe(true)
    harness.fold = { dials: { SCREEN_HUMAN_STAKE_MIN_MILLI: 1_000 } } as unknown as CoreState
    expect(humanVoiceOpen()).toBe(false)
  })

  it("fails closed without canonical state even when the old environment switch is open", () => {
    process.env.HUMAN_VOICE_OPEN = "1"
    expect(humanVoiceOpen()).toBe(false)
  })
})
