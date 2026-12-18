import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { BedrockManifest } from "../../src/core/coin-lots"
import { bedrockSeamFailures } from "../systema-verify"

const ROOT = join(__dirname, "..", "..")

function manifest(name: string): BedrockManifest {
  return JSON.parse(readFileSync(join(ROOT, "records", name), "utf8")) as BedrockManifest
}

function binding(bedrock: BedrockManifest) {
  return {
    archiveThroughBlock: bedrock.seam.archiveThrough.block,
    eventGenesisHash: bedrock.source.eventGenesis.hash,
  }
}

describe("standalone verifier bedrock seams", () => {
  it.each([
    ["production", "systema-bedrock-provenance-v1.json", 24409],
    ["staging", "systema-staging-bedrock-provenance-v1.json", 9121],
  ])("accepts the exact %s manifest-bound archive seam", (_realm, name, seamBlock) => {
    const bedrock = manifest(name)
    expect(bedrock.seam.archiveThrough.block).toBe(seamBlock)
    expect(bedrockSeamFailures(bedrock, binding(bedrock))).toEqual([])
  })

  it("rejects a publication that describes different bedrock bytes", () => {
    const bedrock = manifest("systema-staging-bedrock-provenance-v1.json")
    expect(bedrockSeamFailures(bedrock, {
      ...binding(bedrock),
      archiveThroughBlock: 24409,
    })).toEqual([
      "bedrock seam block 9121 differs from publication manifest 24409",
    ])
  })

  it("rejects a non-contiguous archive/event seam", () => {
    const original = manifest("systema-staging-bedrock-provenance-v1.json")
    const bedrock = structuredClone(original)
    bedrock.seam.nextArchiveBlock!.block += 1
    expect(bedrockSeamFailures(bedrock, binding(bedrock))).toContain(
      "bedrock seam does not name the immediately following archive block",
    )
  })
})
