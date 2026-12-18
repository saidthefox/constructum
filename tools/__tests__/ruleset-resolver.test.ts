import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { ClosedV2Harness } from "../../src/core/protocol-v2"
import { fold } from "../../src/core/reducer"
import { LogSim } from "../../src/core/sequencer"
import type { AnyEventEnvelope, CommandEnvelopeV2 } from "../../src/core/types"
import {
  createRetainedDecisionResolver,
  createRetainedExecutionResolverV1,
  createRetainedExecutionResolver,
  createRetainedRulesetResolver,
} from "../../src/verifier/ruleset-resolver"
import {
  STAGING_SMELT_133187_COMPATIBILITY as TRANSITION_PROFILE,
  withTransitionCompatibility,
} from "../../src/verifier/transition-compatibility"

const ROOT = join(__dirname, "..", "..", "rulesets")
const V2_RULESET = "ee7e5c4efce9f9fa4e70ac5bba5e6ecda9e26a75b5d8a71598b42bd985b861cb"
const V1_ONLY = "3264becad3ccd1920178fb46b1333b6684c86e5c55ff6790bcde7b44660d0902"
const V1_REPRODUCTION = "b4345092bce3a3e1294acfa73ee2e4d7637f80b6e92af7d2f9fa8faf563462e7"
const UNRECOVERABLE = [
  "654b30879ad715cf701a95fa8c3eefcb10905c1ddf4e1d1fd128b055f32dc7cc",
  "7a1e29d2e8f61c6a8356410e6c7efb4bdb55bae1e9ec79f18b2b0e56f517d0bb",
]

const transitionProfileRecord = (): AnyEventEnvelope[] => [
  { hash: TRANSITION_PROFILE.recordGenesisHash } as AnyEventEnvelope,
  {
    protocol: 2,
    seq: TRANSITION_PROFILE.eventSeq,
    hash: TRANSITION_PROFILE.eventHash,
    kind: TRANSITION_PROFILE.eventKind,
    payload: { claimTo: TRANSITION_PROFILE.claimTo },
    cause: { rulesetHash: TRANSITION_PROFILE.causeRulesetHash },
  } as unknown as AnyEventEnvelope,
]

describe("retained ruleset resolution", () => {
  it("loads and runs the exact v2 decision proof named by an event", async () => {
    const sim = new LogSim({
      ts: "2027-01-01T00:00:00.000Z",
      keys: { court: "court", governance: "gov", sequencer: "seq" },
    })
    const command: CommandEnvelopeV2 = {
      protocol: 2, id: "resolver-fixture", command: "SetDial", v: 1, actor: "gov",
      payload: { key: "RESOLVED", value: true }, sig: "fixture",
    }
    const stateBefore = fold(sim.events).state
    const harness = new ClosedV2Harness(sim.state, sim.events, V2_RULESET, () => true)
    const result = harness.submit(command, "2027-01-01T00:01:00.000Z")
    const execution = await createRetainedRulesetResolver(ROOT)(V2_RULESET)
    expect(execution).not.toBeNull()
    expect(await execution!.verifyDecisionV2(stateBefore, result.events)).toEqual({ valid: true })
    const evolved = structuredClone(stateBefore)
    execution!.evolveFactV2(evolved, result.events[0])
    expect(evolved.dials.RESOLVED).toBe(true)
    const decide = await createRetainedDecisionResolver(ROOT)(V2_RULESET)
    expect(decide).not.toBeNull()
    expect(decide!(stateBefore, command, "2027-01-01T00:01:00.000Z")).toMatchObject({
      accepted: true,
      facts: [{ kind: "DIAL_SET" }],
    })
    const writerExecution = await createRetainedExecutionResolver(ROOT)(V2_RULESET)
    expect(writerExecution).not.toBeNull()
    expect(writerExecution!.decideV2(stateBefore, command, "2027-01-01T00:01:00.000Z")).toMatchObject({
      accepted: true,
    })
  })

  it("distinguishes an unavailable artifact from one retained without protocol-v2 support", async () => {
    const resolve = createRetainedRulesetResolver(ROOT)
    expect(await resolve("f".repeat(64))).toBeNull()
    const v1Only = await resolve(V1_ONLY)
    expect(await v1Only!.verifyDecisionV2({} as never, [])).toMatchObject({
      valid: false,
      reason: expect.stringContaining("does not support protocol 2"),
    })
  })

  it("integrity-loads the retained v1 initializer, admission rule, and factual transition together", async () => {
    const execution = await createRetainedExecutionResolverV1(ROOT)(V1_REPRODUCTION)
    expect(execution).toMatchObject({
      initState: expect.any(Function),
      admitFactV1: expect.any(Function),
      evolveFactV1: expect.any(Function),
    })
    await expect(createRetainedExecutionResolverV1(ROOT)("f".repeat(64))).resolves.toBeNull()
  })

  it.each(UNRECOVERABLE)("refuses explicitly unrecoverable retained artifact %s with its honest reason", async hash => {
    const execution = await createRetainedRulesetResolver(ROOT)(hash)
    expect(execution).not.toBeNull()
    const verdict = await execution!.verifyDecisionV2({} as never, [])
    expect(verdict).toMatchObject({
      valid: false,
      reason: expect.stringContaining(`ruleset artifact unavailable: ${hash}`),
    })
    expect(verdict.reason).toContain("AppleDouble sidecars were not retained")
    expect(verdict.reason).toContain("src/core/._forge-receipts.ts")
    expect(verdict.reason).toContain("src/core/._protocol-v2.ts")
    expect(() => execution!.evolveFactV2({} as never, {} as never)).toThrow("ruleset artifact unavailable")
    await expect(createRetainedDecisionResolver(ROOT)(hash)).rejects.toThrow("ruleset artifact unavailable")
    await expect(createRetainedExecutionResolver(ROOT)(hash)).rejects.toThrow("ruleset artifact unavailable")
  })

  it("checks every surviving byte before reporting an artifact unrecoverable", async () => {
    const hash = UNRECOVERABLE[0]
    const root = mkdtempSync(join(tmpdir(), "systema-unrecoverable-ruleset-"))
    cpSync(join(ROOT, "index.json"), join(root, "index.json"))
    cpSync(join(ROOT, hash), join(root, hash), { recursive: true })
    const target = join(root, hash, "src", "core", "protocol-v2.ts")
    writeFileSync(target, readFileSync(target, "utf8") + "\n// altered\n")
    await expect(createRetainedRulesetResolver(root)(hash)).rejects.toThrow("changed src/core/protocol-v2.ts")
  })

  it("refuses unrecoverable metadata that does not name the exact historical gap", async () => {
    const hash = UNRECOVERABLE[0]
    const root = mkdtempSync(join(tmpdir(), "systema-unrecoverable-roster-"))
    const index = JSON.parse(readFileSync(join(ROOT, "index.json"), "utf8"))
    const entry = index.artifacts.find((candidate: { rulesetHash: string }) => candidate.rulesetHash === hash)
    entry.unrecoverable.missingFiles = ["src/core/._protocol-v2.ts"]
    writeFileSync(join(root, "index.json"), JSON.stringify(index))
    cpSync(join(ROOT, hash), join(root, hash), { recursive: true })
    await expect(createRetainedRulesetResolver(root)(hash)).rejects.toThrow("missing-file roster differs from disk")
  })

  it("refuses retained source whose bytes no longer match its content address", async () => {
    const root = mkdtempSync(join(tmpdir(), "systema-ruleset-resolver-"))
    cpSync(join(ROOT, "index.json"), join(root, "index.json"))
    cpSync(join(ROOT, V2_RULESET), join(root, V2_RULESET), { recursive: true })
    const target = join(root, V2_RULESET, "src", "core", "protocol-v2.ts")
    writeFileSync(target, readFileSync(target, "utf8") + "\n// altered\n")
    await expect(createRetainedRulesetResolver(root)(V2_RULESET)).rejects.toThrow("changed src/core/protocol-v2.ts")
  })

  it("integrity-loads both artifacts required by the closed staging transition profile", async () => {
    const resolve = withTransitionCompatibility(
      createRetainedRulesetResolver(ROOT),
      transitionProfileRecord(),
    )
    await expect(resolve(TRANSITION_PROFILE.causeRulesetHash)).resolves.toMatchObject({
      verifyDecisionV2: expect.any(Function),
      evolveFactV2: expect.any(Function),
    })
  })

  it("refuses the closed profile when its separately addressed transition artifact changed", async () => {
    const root = mkdtempSync(join(tmpdir(), "systema-transition-compatibility-"))
    cpSync(join(ROOT, "index.json"), join(root, "index.json"))
    for (const hash of [TRANSITION_PROFILE.causeRulesetHash, TRANSITION_PROFILE.transitionRulesetHash]) {
      cpSync(join(ROOT, hash), join(root, hash), { recursive: true })
    }
    const target = join(
      root,
      TRANSITION_PROFILE.transitionRulesetHash,
      "src",
      "core",
      "reducer.ts",
    )
    writeFileSync(target, readFileSync(target, "utf8") + "\n// altered\n")

    const resolve = withTransitionCompatibility(
      createRetainedRulesetResolver(root),
      transitionProfileRecord(),
    )
    await expect(resolve(TRANSITION_PROFILE.causeRulesetHash)).rejects.toThrow("changed src/core/reducer.ts")
  })
})
