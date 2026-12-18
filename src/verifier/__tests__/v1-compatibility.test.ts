import { mkdtempSync, readFileSync, writeFileSync, cpSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import type { AnyEventEnvelope } from "../../core/types"
import type { V1ExecutionCommitment } from "../../core/verify"
import {
  PROD_V1_COMPATIBILITY,
  RETAINED_V1_EXECUTOR_HASH,
  STAGING_V1_COMPATIBILITY,
  createRetainedV1CompatibilityResolver,
  createV1CompatibilityResolver,
  v1BootstrapCommitmentFromEnv,
} from "../v1-compatibility"

const ROOT = join(__dirname, "..", "..", "..", "rulesets")
const functions = {
  initState: vi.fn(),
  admitFactV1: vi.fn(),
  evolveFactV1: vi.fn(),
}

function selectedRecord(commitment: V1ExecutionCommitment): AnyEventEnvelope[] {
  const events = Array.from(
    { length: commitment.through.seq + 1 },
    (_, seq) => ({ seq, hash: "0".repeat(64) }) as AnyEventEnvelope,
  )
  events[0] = { hash: commitment.recordGenesisHash } as AnyEventEnvelope
  events[commitment.through.seq] = {
    seq: commitment.through.seq,
    hash: commitment.through.hash,
  } as AnyEventEnvelope
  return events
}

describe("closed protocol-v1 retained execution selection", () => {
  it("pins both lived records to the shared immutable executor and exact proven handoffs", () => {
    expect(PROD_V1_COMPATIBILITY).toEqual({
      profile: "systema.protocol-v1.prod-retained-reproduction.v1",
      claim: "compatibility-reproduction",
      rulesetHash: RETAINED_V1_EXECUTOR_HASH,
      recordGenesisHash: "1a5bbf1d05ba66b8852ef746654a907428f6ad29a7ad8ccb018bd7df17b52a0b",
      through: {
        seq: 3285,
        hash: "47b4362aed112b5ebf377ab312d523d419e35dc7bf5ceef2adaf496ca8eeef29",
        stateHashV: 2,
        stateHash: "a6b42005cb27b2defe730385d5dee1c3587c36ac5633ae8c2b46d6e541815d2a",
      },
    })
    expect(STAGING_V1_COMPATIBILITY).toMatchObject({
      rulesetHash: RETAINED_V1_EXECUTOR_HASH,
      recordGenesisHash: "8e6464aee7a9f9a0219618e41ac1f95574fe65657d50f3d9aca6d4672787f3c7",
      through: {
        seq: 80938,
        hash: "67af2f06582d57862925b1a1f9f0a8f99cde118b8d4e21836508bc51d4a61a44",
        stateHash: "5f9e79586f144477fcfc608691b718a0272a985a56e3bec0756e572d696a0f72",
      },
    })
  })

  it.each([PROD_V1_COMPATIBILITY, STAGING_V1_COMPATIBILITY])(
    "selects $profile only at its exact v1 head",
    async commitment => {
      const load = vi.fn(async hash => hash === RETAINED_V1_EXECUTOR_HASH ? functions : null)
      const selected = await createV1CompatibilityResolver(load)(selectedRecord(commitment))
      expect(load).toHaveBeenCalledExactlyOnceWith(RETAINED_V1_EXECUTOR_HASH)
      expect(selected).toMatchObject({ commitment })
      expect(selected?.initState).toBe(functions.initState)
    },
  )

  it("fails a known genesis closed before artifact loading when the handoff is absent or changed", async () => {
    const load = vi.fn(async () => functions)
    const resolve = createV1CompatibilityResolver(load)
    const missing = selectedRecord(PROD_V1_COMPATIBILITY).slice(0, -1)
    await expect(resolve(missing)).rejects.toThrow("does not reach its exact committed v1 handoff")
    const changed = selectedRecord(PROD_V1_COMPATIBILITY)
    changed[PROD_V1_COMPATIBILITY.through.seq] = {
      ...changed[PROD_V1_COMPATIBILITY.through.seq],
      hash: "f".repeat(64),
    }
    await expect(resolve(changed)).rejects.toThrow("does not reach its exact committed v1 handoff")
    expect(load).not.toHaveBeenCalled()
  })

  it("does not infer mutable current law for an unknown genesis", async () => {
    const load = vi.fn(async () => functions)
    const unknown = [{ hash: "e".repeat(64), seq: 0 }] as AnyEventEnvelope[]
    await expect(createV1CompatibilityResolver(load)(unknown)).resolves.toBeNull()
    expect(load).not.toHaveBeenCalled()
  })

  it("fails when the exact retained executor is absent or changed", async () => {
    await expect(createV1CompatibilityResolver(async () => null)(
      selectedRecord(PROD_V1_COMPATIBILITY),
    )).rejects.toThrow(`ruleset artifact unavailable: ${RETAINED_V1_EXECUTOR_HASH}`)

    const root = mkdtempSync(join(tmpdir(), "systema-v1-executor-tamper-"))
    cpSync(join(ROOT, "index.json"), join(root, "index.json"))
    cpSync(join(ROOT, RETAINED_V1_EXECUTOR_HASH), join(root, RETAINED_V1_EXECUTOR_HASH), {
      recursive: true,
    })
    const reducer = join(root, RETAINED_V1_EXECUTOR_HASH, "src", "core", "reducer.ts")
    writeFileSync(reducer, readFileSync(reducer, "utf8") + "\n// changed\n")
    await expect(createRetainedV1CompatibilityResolver(root)(
      selectedRecord(PROD_V1_COMPATIBILITY),
    )).rejects.toThrow("changed src/core/reducer.ts")
  })

  it("requires a complete explicit binding for a new realm and cannot override lived profiles", () => {
    expect(v1BootstrapCommitmentFromEnv({})).toBeNull()
    expect(() => v1BootstrapCommitmentFromEnv({
      SYSTEMA_V1_BOOTSTRAP_RULESET_HASH: "a".repeat(64),
    })).toThrow("bootstrap binding is incomplete")

    const complete = {
      SYSTEMA_V1_BOOTSTRAP_RULESET_HASH: "a".repeat(64),
      SYSTEMA_V1_BOOTSTRAP_GENESIS_HASH: "b".repeat(64),
      SYSTEMA_V1_BOOTSTRAP_THROUGH_SEQ: "42",
      SYSTEMA_V1_BOOTSTRAP_THROUGH_HASH: "c".repeat(64),
      SYSTEMA_V1_BOOTSTRAP_STATE_HASH: "d".repeat(64),
    }
    expect(v1BootstrapCommitmentFromEnv(complete)).toMatchObject({
      claim: "explicit-bootstrap",
      rulesetHash: "a".repeat(64),
      recordGenesisHash: "b".repeat(64),
      through: { seq: 42, hash: "c".repeat(64), stateHash: "d".repeat(64) },
    })
    expect(() => v1BootstrapCommitmentFromEnv({
      ...complete,
      SYSTEMA_V1_BOOTSTRAP_GENESIS_HASH: PROD_V1_COMPATIBILITY.recordGenesisHash,
    })).toThrow("cannot override a retained Systema compatibility profile")
  })

  it("keeps mixed replay and durable recovery free of a current-reducer fallback", () => {
    const mixed = readFileSync(join(__dirname, "..", "mixed-record.ts"), "utf8")
    const writer = readFileSync(join(__dirname, "..", "..", "record", "writer-v2.ts"), "utf8")
    expect(mixed).not.toContain('from "../core/reducer"')
    expect(writer).not.toContain('from "../core/reducer"')
    expect(mixed).toContain("v1Execution.evolveFactV1")
    expect(writer).toContain("execution.evolveFactV1")
  })
})
