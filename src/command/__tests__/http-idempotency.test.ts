import { describe, expect, it } from "vitest"
import { childCommandId, commandId, commandResourceId } from "../http-idempotency"

describe("HTTP command idempotency", () => {
  it("keeps a caller key stable and treats an absent or blank header as absent", () => {
    expect(commandId(new Request("https://example.test", { headers: { "Idempotency-Key": "  retry-7  " } }))).toBe("retry-7")
    expect(commandId(new Request("https://example.test"))).toBeUndefined()
    expect(commandId(new Request("https://example.test", { headers: { "Idempotency-Key": "  " } }))).toBeUndefined()
  })

  it("derives stable, purpose-separated safe child keys", () => {
    const open = childCommandId("caller-operation", "open")
    expect(open).toBe(childCommandId("caller-operation", "open"))
    expect(open).not.toBe(childCommandId("caller-operation", "act"))
    expect(open).toMatch(/^child:[0-9a-f]{64}$/)
    expect(childCommandId(undefined, "open")).toBeUndefined()
  })

  it("derives actor-scoped resource ids but preserves the legacy fallback without a key", () => {
    expect(commandResourceId("e", "actor-a", "retry-7", () => "random"))
      .toBe(commandResourceId("e", "actor-a", "retry-7", () => "other"))
    expect(commandResourceId("e", "actor-a", "retry-7", () => "random"))
      .not.toBe(commandResourceId("e", "actor-b", "retry-7", () => "random"))
    expect(commandResourceId("e", "actor-a", undefined, () => "legacy-random")).toBe("legacy-random")
  })
})
