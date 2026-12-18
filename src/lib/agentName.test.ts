import { describe, expect, it, vi } from "vitest"
import { publicAgentName, reservePublicAgentName } from "./agentName"

describe("public House-agent names", () => {
  it("starts at Agent001 and expands rather than wrapping after three digits", () => {
    expect(publicAgentName(1)).toBe("Agent001")
    expect(publicAgentName(42)).toBe("Agent042")
    expect(publicAgentName(999)).toBe("Agent999")
    expect(publicAgentName(1000)).toBe("Agent1000")
  })

  it("refuses invalid ordinals", () => {
    expect(() => publicAgentName(0)).toThrow("positive safe integer")
    expect(() => publicAgentName(1.5)).toThrow("positive safe integer")
  })

  it("reserves successive names through the atomic singleton upsert", async () => {
    let nextOrdinal: number | undefined
    const upsert = vi.fn(async () => {
      nextOrdinal = nextOrdinal === undefined ? 2 : nextOrdinal + 1
      return { nextOrdinal }
    })
    const tx = { agentNameSequence: { upsert } } as never

    await expect(reservePublicAgentName(tx)).resolves.toBe("Agent001")
    await expect(reservePublicAgentName(tx)).resolves.toBe("Agent002")
    expect(upsert).toHaveBeenCalledTimes(2)
  })
})
