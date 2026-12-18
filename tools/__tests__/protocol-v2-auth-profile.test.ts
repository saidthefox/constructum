import { readFileSync } from "node:fs"
import { join } from "node:path"
import { require as requireTs } from "tsx/cjs/api"
import { describe, expect, it } from "vitest"
import type { CommandEnvelopeV2, CoreState } from "../../src/core/types"

const ROOT = join(__dirname, "..", "..", "rulesets")
const INDEX = join(ROOT, "index.json")
const EARLIEST_PRE_AUTH_EXPORT = "ee7e5c4efce9f9fa4e70ac5bba5e6ecda9e26a75b5d8a71598b42bd985b861cb"
const PUBLIC_KEY = "MCowBQYDK2VwAyEAb0m3d/paDXhQ5yRjhpPW2Eq1/K2QU3dfbKbeiK66LV0="
const ACTOR = "bca079f6f4f9aed388839f70f46b93a9172fecb214b999e61bd505bc177f6483"
const SIGNATURE_PAYLOAD = "systema.command.v2|bfb8c28c9a5399bb0fcf755ba89dd972c35465c79d7ed1591549fb579b00fcd1"
const SIGNATURE = "IO/geddjewkCRyMriArao8MXhdIEx8hgs+QW8YaVBkaE7UfMno2pa2yRr6Sj50qellFWS/i/sP6ChENAWPTBBQ=="

interface Registry {
  format: 1
  artifacts: Array<{ rulesetHash: string; protocols: number[] }>
}

interface RetainedProtocol {
  commandEnvelopeV2Error(command: CommandEnvelopeV2): string | null
  commandSignaturePayloadV2(command: CommandEnvelopeV2): string
}

interface RetainedVerifier {
  verifyCommandV2?: (state: CoreState, command: CommandEnvelopeV2) => boolean
}

const command: CommandEnvelopeV2 = {
  protocol: 2,
  id: "auth-golden-001",
  command: "FileAct",
  v: 1,
  actor: ACTOR,
  payload: {
    fields: { scope: "Persistent test fixture", name: "Auth Profile Fixture" },
    contentHash: "a".repeat(64),
    actKind: "ENTRY",
  },
  sig: SIGNATURE,
}

describe("retained ruleset command-auth compatibility", () => {
  it("keeps every registered v2 artifact on the frozen protocol-v2 wire profile", () => {
    const index = JSON.parse(readFileSync(INDEX, "utf8")) as Registry
    const v2 = index.artifacts.filter(artifact => artifact.protocols.includes(2))
    expect(v2.length).toBeGreaterThan(0)

    const withoutVerifier: string[] = []
    for (const artifact of v2) {
      const core = join(ROOT, artifact.rulesetHash, "src", "core")
      const protocol = requireTs(join(core, "protocol.ts"), INDEX) as RetainedProtocol
      const verifier = requireTs(join(core, "verify.ts"), INDEX) as RetainedVerifier
      expect(protocol.commandEnvelopeV2Error(command), artifact.rulesetHash).toBeNull()
      expect(protocol.commandSignaturePayloadV2(command), artifact.rulesetHash).toBe(SIGNATURE_PAYLOAD)

      const wrongProtocol = { ...command, protocol: 3 } as unknown as CommandEnvelopeV2
      expect(protocol.commandEnvelopeV2Error(wrongProtocol), artifact.rulesetHash)
        .toBe("v2 command needs protocol: 2")

      if (!verifier.verifyCommandV2) {
        withoutVerifier.push(artifact.rulesetHash)
        continue
      }
      const state = { actors: { [ACTOR]: { publicKey: PUBLIC_KEY } } } as unknown as CoreState
      expect(verifier.verifyCommandV2(state, command), artifact.rulesetHash).toBe(true)
      expect(verifier.verifyCommandV2(state, { ...command, id: "mutated" }), artifact.rulesetHash).toBe(false)
      expect(verifier.verifyCommandV2(state, { ...command, payload: { actKind: "EDGE" } }), artifact.rulesetHash).toBe(false)
    }

    // This candidate preceded mixed verification, was never used by either canonical record,
    // and is compatible through the protocol-level authenticator rather than a local export.
    expect(withoutVerifier).toEqual([EARLIEST_PRE_AUTH_EXPORT])
  }, 15_000)
})
