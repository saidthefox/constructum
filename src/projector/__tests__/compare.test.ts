import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { diffSets, galleryRowsForComparison, REPLAY_COMPARISON_SPECS } from "../compare"

describe("replay comparison cardinality", () => {
  it("does not collapse repeated equal stakes sharing a natural key", () => {
    const row = { targetType: "ENTRY", targetId: "e1", side: "RAID", fingerprint: "fp", amount: 100n, status: "OPEN", payout: null }
    const result = diffSets(
      [row, { ...row }],
      [row],
      ["targetType", "targetId", "side", "fingerprint"],
      ["amount", "status", "payout"],
    )
    expect(result.onlyInReal).toBe(1)
    expect(result.mismatches[0]).toMatchObject({ cardinality: { real: 2, projected: 1 } })
  })

  it("detects a different Law 39a sense on the same label binding", () => {
    const real = { entryId: "bank-river", textNorm: "bank", kind: "ALIAS", text: "bank", status: "ACCEPTED", lang: "en", sense: "the riverside" }
    const projected = { ...real, sense: "the financial institution" }
    const result = diffSets(
      [real], [projected], ["entryId", "textNorm", "kind"], ["text", "status", "lang", "sense"],
    )
    expect(result.mismatches[0]).toMatchObject({
      column: "sense",
      real: { redacted: true, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
      projected: { redacted: true, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
    })
    expect(JSON.stringify(result)).not.toContain("the riverside")
  })

  it("detects a mutation in every authoritative Ingot comparison field", () => {
    const real = {
      id: "ingot:42", serial: 1, houseId: "house-fp", entityFp: "miner-fp", entityLabel: "Fable",
      coins: 9n, amountBase: "900000000", manifest: "{\"coins\":9}", manifestHash: "a".repeat(64),
      claimTo: null, status: "FORGED", createdAt: new Date("2026-08-20T00:00:00.000Z"),
    }
    const mutations: Record<string, unknown> = {
      serial: 2,
      houseId: "other-house",
      entityFp: "other-miner",
      entityLabel: "Other",
      coins: 8n,
      amountBase: "800000000",
      manifest: "{\"coins\":8}",
      manifestHash: "b".repeat(64),
      claimTo: "0x0000000000000000000000000000000000000001",
      status: "MELTED",
      createdAt: new Date("2026-08-20T00:00:00.001Z"),
    }
    const spec = REPLAY_COMPARISON_SPECS.ingot
    expect(Object.keys(mutations).sort()).toEqual([...spec.compared].sort())
    for (const [field, changed] of Object.entries(mutations)) {
      const result = diffSets([real], [{ ...real, [field]: changed }], spec.naturalKey, spec.compared)
      expect(result.mismatches, field).toContainEqual(expect.objectContaining({ column: field }))
    }

    const changedId = diffSets([real], [{ ...real, id: "ingot:43" }], spec.naturalKey, spec.compared)
    expect(changedId).toMatchObject({ onlyInReal: 1, onlyInProjected: 1 })
  })

  it("enumerates every Ingot schema field in the executable comparison contract", () => {
    const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8")
    const body = schema.match(/^model Ingot\s*\{([\s\S]*?)^\}/m)?.[1]
    expect(body).toBeDefined()
    const fields = [...body!.matchAll(/^\s+([A-Za-z][A-Za-z0-9_]*)\s+[^/\s]/gm)]
      .map(match => match[1])
      .sort()
    const spec = REPLAY_COMPARISON_SPECS.ingot
    expect([...spec.naturalKey, ...spec.compared].sort()).toEqual(fields)
  })

  it("detects corruption of a retained pre-event facet instead of excluding baseline state", () => {
    const real = {
      id: "facet-1", name: "signal", description: "a retained carving", status: "ACCEPTED",
      contentHash: "a".repeat(64), createdAt: new Date("2026-07-01T00:00:00.000Z"),
    }
    const projected = { ...real, description: "silently repainted" }
    const result = diffSets(
      [real], [projected], ["id"], ["name", "description", "status", "contentHash", "createdAt"],
    )
    expect(result.mismatches[0]).toMatchObject({
      column: "description",
      real: { redacted: true, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
      projected: { redacted: true, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
    })
    expect(JSON.stringify(result)).not.toContain("a retained carving")
  })

  it("keeps null, undefined, and the empty string distinct", () => {
    expect(diffSets([{ id: "x", value: null }], [{ id: "x", value: "" }], ["id"], ["value"]).mismatches)
      .toEqual([expect.objectContaining({ column: "value", real: null, projected: "" })])
    expect(diffSets([{ id: "x" }], [{ id: "x", value: "" }], ["id"], ["value"]).mismatches)
      .toEqual([expect.objectContaining({ column: "value", projected: "" })])
  })

  it("cannot collide tuple keys containing separators", () => {
    const result = diffSets(
      [{ left: "a|b", right: "c", value: 1 }],
      [{ left: "a", right: "b|c", value: 1 }],
      ["left", "right"], ["value"],
    )
    expect(result.onlyInReal).toBe(1)
    expect(result.onlyInProjected).toBe(1)
  })

  it("canonicalizes JSON object key order without erasing nested differences", () => {
    expect(diffSets(
      [{ id: "x", value: { b: 2, a: { y: 1, x: 0 } } }],
      [{ id: "x", value: { a: { x: 0, y: 1 }, b: 2 } }],
      ["id"], ["value"],
    ).mismatches).toEqual([])
    expect(diffSets(
      [{ id: "x", value: { a: 1 } }], [{ id: "x", value: { a: 2 } }], ["id"], ["value"],
    ).mismatches).toHaveLength(1)
  })

  it("matches duplicate bags by content instead of unstable row order while comparing numbers exactly", () => {
    const result = diffSets(
      [{ id: "x", value: 1.0001 }, { id: "x", value: 2 }],
      [{ id: "x", value: 2 }, { id: "x", value: 1 }],
      ["id"], ["value"],
    )
    expect(result).toMatchObject({ onlyInReal: 0, onlyInProjected: 0 })
    expect(result.mismatches).toContainEqual(expect.objectContaining({
      column: "value", real: 1.0001, projected: 1,
    }))
  })

  it("serializes BigInt and Date mismatches without losing structured red evidence", () => {
    const result = diffSets(
      [{ id: "x", amount: 100n, at: new Date("2026-01-01T00:00:00.000Z") }],
      [{ id: "x", amount: 99n, at: new Date("2026-01-01T00:00:00.001Z") }],
      ["id"], ["amount", "at"],
    )
    expect(result.mismatches).toContainEqual(expect.objectContaining({
      column: "amount", real: "100", projected: "99",
    }))
    expect(() => JSON.stringify(result)).not.toThrow()
  })

  it("replaces raw Gallery identity with its safe comparison commitment", () => {
    const identity = "private-retained-gallery-tag"
    const rows = galleryRowsForComparison([{
      identity, targetType: "ENTRY", targetId: "entry-1", identityHash: null,
      verdict: "ADVANCE", reasoning: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    }])
    expect(rows[0]).not.toHaveProperty("identity")
    expect(rows[0].identityCommitment).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(rows)).not.toContain(identity)
  })

  it("reports prose mismatches by stable commitment without copying their contents", () => {
    const privateText = "visitor supplied prose that must stay out of an ops artifact"
    const result = diffSets(
      [{ id: "x", reasoning: privateText }],
      [{ id: "x", reasoning: "different" }],
      ["id"], ["reasoning"],
    )
    expect(result.mismatches).toContainEqual(expect.objectContaining({
      column: "reasoning",
      real: expect.objectContaining({ redacted: true, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }),
      projected: expect.objectContaining({ redacted: true, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }),
    }))
    expect(JSON.stringify(result)).not.toContain(privateText)
  })

  it("counts every mismatch even when detailed evidence is capped", () => {
    const real = Array.from({ length: 30 }, (_, index) => ({ id: "same", value: index }))
    const projected = Array.from({ length: 30 }, (_, index) => ({ id: "same", value: index + 100 }))
    const result = diffSets(real, projected, ["id"], ["value"])
    expect(result.mismatchCount).toBe(30)
    expect(result.mismatches).toHaveLength(20)
  })
})
