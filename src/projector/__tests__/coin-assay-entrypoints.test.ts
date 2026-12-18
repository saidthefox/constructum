import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const root = join(__dirname, "..", "..", "..")
const source = (path: string): string => readFileSync(join(root, path), "utf8")

describe("coin assay trust boundaries", () => {
  it("proves the complete assay before projector writes and the bedrock commitment before cursor writes", () => {
    const projector = source("src/projector/projector.ts")
    expect(projector).toContain("const selectedEvents = stableRecordCut(events, maxSeq)")
    const assayProof = projector.indexOf("await rebuildCoinAssayWithProof(")
    const projectorReplay = projector.indexOf("await replayMixedRecord(", assayProof)
    expect(assayProof).toBeGreaterThan(-1)
    expect(projectorReplay).toBeGreaterThan(assayProof)
    expect(projector.slice(assayProof, projectorReplay)).not.toContain("replayOptions,")
    expect(projector.slice(projectorReplay, projectorReplay + 120)).toContain("selectedEvents")

    const cursor = source("src/projector/cursor.ts")
    const bedrockProof = cursor.indexOf("proveGovernanceBedrockCommitment(")
    const cursorReplay = cursor.indexOf("await replayMixedRecord(", bedrockProof)
    expect(bedrockProof).toBeGreaterThan(-1)
    expect(cursorReplay).toBeGreaterThan(bedrockProof)
  })

  it("cannot use a parsed restart assay before exact prefix proof", () => {
    const runtime = source("src/lib/recordRuntime.ts")
    const load = runtime.indexOf("loadCoinAssayCheckpoint(dir)")
    const proof = runtime.indexOf("proveCoinAssayCheckpoint(", load)
    const install = runtime.indexOf("runtime.coinAssay = recovery?.assay", load)
    expect(load).toBeGreaterThan(-1)
    expect(proof).toBeGreaterThan(load)
    expect(install).toBeGreaterThan(proof)
  })

  it("routes the Forge witness through the shared proved assay rebuild", () => {
    const witness = source("tools/forge-v3-witness.ts")
    expect(witness).toContain("rebuildCoinAssayWithProof(")
    expect(witness).not.toContain("applyCoinEffects(")
    expect(witness).not.toContain("replayMixedRecord(")
    expect(witness).toContain("bedrockCommitment")
    expect(witness).toContain("coinEffectCompatibilities")
    expect(witness).toContain("protocolV2RulesetSelection(state).rulesetHash")
    expect(witness).not.toContain("return head.cause.rulesetHash")
  })
})
