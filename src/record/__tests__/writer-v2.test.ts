import { generateKeyPairSync, sign as edSign } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { commandSignaturePayloadV2, verifyEnvelopeChain } from "../../core/protocol"
import { stateHashOf } from "../../core/canonical"
import { PROTOCOL_V2_FROM_SEQ } from "../../core/activation"
import {
  LEGACY_PROTOCOL_V2_RULESET_HASH,
  PROTOCOL_V2_ACTIVE_RULESET,
  PROTOCOL_V2_RULESET_AUTHORIZATION_PROFILE,
} from "../../core/ruleset-policy"
import { LogSim } from "../../core/sequencer"
import { applyEvent, evolveV1, factualEvent, fold, initState } from "../../core/reducer"
import { decideV2 as workingDecideV2 } from "../../core/protocol-v2"
import type { CommandEnvelopeV2, EventEnvelope } from "../../core/types"
import { ed25519Verify, fingerprintOf, type ExecutionResolverV1 } from "../../core/verify"
import { createRetainedExecutionResolver } from "../../verifier/ruleset-resolver"
import { STAGING_SMELT_133187_COMPATIBILITY as TRANSITION_PROFILE } from "../../verifier/transition-compatibility"
import { stateToJson } from "../codec"
import { JsonlLog } from "../store"
import { DurableV2Writer, type DurableV2WriterConfig } from "../writer-v2"
import { ONE_FILING_NOT_OPEN, oneFilingDefinition } from "../../lib/oneFiling"

const T0 = "2027-01-01T00:00:00.000Z"
const RULESET = LEGACY_PROTOCOL_V2_RULESET_HASH
const NEXT_RULESET = "4504cc55b354ec2d6f834f8e938aa0fe2faa5c01f200445b80e48d4005e49a55"
const RULESETS = join(__dirname, "..", "..", "..", "rulesets")
const resolveRuleset = createRetainedExecutionResolver(RULESETS)

const resolveV1Execution: ExecutionResolverV1 = async events => {
  const firstV2 = events.findIndex(event => "protocol" in event && event.protocol === 2)
  const prefix = events.slice(0, firstV2 < 0 ? events.length : firstV2) as EventEnvelope[]
  const head = prefix.at(-1)!
  return {
    commitment: {
      profile: "test.protocol-v1.explicit-current.v1",
      claim: "explicit-bootstrap",
      rulesetHash: "1".repeat(64),
      recordGenesisHash: events[0].hash,
      through: {
        seq: head.seq,
        hash: head.hash,
        stateHashV: 2,
        stateHash: stateHashOf(fold(prefix).state),
      },
    },
    initState,
    admitFactV1: applyEvent,
    evolveFactV1: evolveV1,
  }
}

const openWriter = (cfg: Omit<DurableV2WriterConfig, "resolveRuleset" | "resolveV1Execution">) =>
  DurableV2Writer.open({ ...cfg, resolveRuleset, resolveV1Execution })

function fixture() {
  const pair = generateKeyPairSync("ed25519")
  const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")
  const actor = fingerprintOf(publicKey)
  const sim = new LogSim({
    ts: T0,
    keys: { court: "court", governance: actor, sequencer: "seq" },
    dials: { [PROTOCOL_V2_FROM_SEQ]: 1 },
    systemKeys: [{ fingerprint: actor, publicKey, label: "governance" }],
  })
  const dir = mkdtempSync(join(tmpdir(), "systema-v2-writer-"))
  const log = new JsonlLog(join(dir, "events.jsonl"))
  for (const event of sim.events) log.append(event)
  const verify = (command: CommandEnvelopeV2) =>
    command.actor === actor && ed25519Verify(publicKey, commandSignaturePayloadV2(command), command.sig)
  const signed = (id: string, payload: Record<string, unknown>, command = "SetDial"): CommandEnvelopeV2 => {
    const unsigned: Omit<CommandEnvelopeV2, "sig"> = {
      protocol: 2, id, command, v: 1, actor, payload,
    }
    return {
      ...unsigned,
      sig: edSign(null, Buffer.from(commandSignaturePayloadV2(unsigned)), pair.privateKey).toString("base64"),
    }
  }
  return { dir, signed, verify, sim }
}

function clock() {
  let time = Date.parse(T0)
  return () => new Date((time += 60_000)).toISOString()
}

describe("the durable protocol-v2 writer", () => {
  it("requires an explicit record-bound v1 executor instead of falling back to current source", async () => {
    const { dir, verify } = fixture()
    await expect(DurableV2Writer.open({
      dir,
      resolveRuleset,
      resolveV1Execution: async () => null,
      verifyCommand: verify,
    })).rejects.toThrow("protocol-v1 retained execution unavailable for this record")
  })

  it("rejects a retained v1 executor whose committed handoff state is not reproduced", async () => {
    const { dir, verify } = fixture()
    await expect(DurableV2Writer.open({
      dir,
      resolveRuleset,
      resolveV1Execution: async events => {
        const selected = await resolveV1Execution(events)
        return selected && {
          ...selected,
          commitment: {
            ...selected.commitment,
            through: { ...selected.commitment.through, stateHash: "f".repeat(64) },
          },
        }
      },
      verifyCommand: verify,
    })).rejects.toThrow("does not match committed")
  })

  it("rejects an unverified exact-selector envelope before either retained artifact can load", async () => {
    const dir = mkdtempSync(join(tmpdir(), "systema-v2-writer-wire-first-"))
    const genesis = {
      seq: 0,
      ts: "2026-08-15T14:35:13.629Z",
      kind: "GENESIS",
      v: 1,
      actor: "shadow:governance",
      payload: {
        keys: { court: "shadow:court", governance: "shadow:governance", sequencer: "shadow:sequencer" },
        stateHash: "70ca5b32369f956592f46ac45bf6ed613429549b8fee337ae253fb3744c10a6a",
      },
      sig: "genesis",
      prev: "0".repeat(64),
      entityPrev: null,
      hash: TRANSITION_PROFILE.recordGenesisHash,
    }
    const unverified = {
      protocol: 2,
      seq: TRANSITION_PROFILE.eventSeq,
      ts: "2026-09-10T04:26:58.600Z",
      kind: TRANSITION_PROFILE.eventKind,
      v: 1,
      actor: "tampered",
      payload: { claimTo: TRANSITION_PROFILE.claimTo },
      cause: {
        command: {},
        eventIndex: 0,
        rulesetHash: TRANSITION_PROFILE.causeRulesetHash,
      },
      prev: genesis.hash,
      entityPrev: null,
      hash: TRANSITION_PROFILE.eventHash,
    }
    writeFileSync(
      join(dir, "events.jsonl"),
      `${JSON.stringify(genesis)}\n${JSON.stringify(unverified)}\n`,
    )
    const injectedResolver = vi.fn(async () => {
      throw new Error("an invalid wire record must not reach retained execution")
    })
    const injectedV1Resolver = vi.fn(async () => {
      throw new Error("an invalid wire record must not reach retained v1 execution")
    })

    await expect(DurableV2Writer.open({
      dir,
      resolveRuleset: injectedResolver,
      resolveV1Execution: injectedV1Resolver,
      verifyCommand: () => true,
    })).rejects.toThrow("invalid record at seq")
    expect(injectedResolver).not.toHaveBeenCalled()
    expect(injectedV1Resolver).not.toHaveBeenCalled()
  })

  it("recovers a snapshot-genesis record from its sidecar when obsolete checkpoints are ignored", async () => {
    const base = fixture()
    const snapshotSim = new LogSim({ ts: T0, snapshot: base.sim.state })
    const dir = mkdtempSync(join(tmpdir(), "systema-v2-snapshot-writer-"))
    const log = new JsonlLog(join(dir, "events.jsonl"))
    for (const event of snapshotSim.events) log.append(event)
    writeFileSync(join(dir, "genesis-state.json"), stateToJson(base.sim.state))

    const snapshotV1Execution: ExecutionResolverV1 = async events => {
      const firstV2 = events.findIndex(event => "protocol" in event && event.protocol === 2)
      const prefix = events.slice(0, firstV2 < 0 ? events.length : firstV2) as EventEnvelope[]
      const head = prefix.at(-1)!
      return {
        commitment: {
          profile: "test.protocol-v1.explicit-current.v1",
          claim: "explicit-bootstrap",
          rulesetHash: "1".repeat(64),
          recordGenesisHash: events[0].hash,
          through: { seq: head.seq, hash: head.hash, stateHashV: 2, stateHash: stateHashOf(fold(prefix, base.sim.state).state) },
        },
        initState,
        admitFactV1: applyEvent,
        evolveFactV1: evolveV1,
      }
    }
    const openSnapshotWriter = (cfg: Omit<DurableV2WriterConfig, "resolveRuleset" | "resolveV1Execution">) =>
      DurableV2Writer.open({ ...cfg, resolveRuleset, resolveV1Execution: snapshotV1Execution })

    const first = await openSnapshotWriter({ dir, verifyCommand: base.verify, clock: clock(), snapshot: base.sim.state })
    expect((await first.submit(base.signed("snapshot-dial", { key: "SNAPSHOT_RECOVERY", value: true }))).accepted).toBe(true)
    const expected = stateHashOf(first.state)

    // Production's checkpoints predate the release format and are ignored, forcing a refold from
    // genesis. The checkpoint-first boot path supplies no snapshot of its own.
    rmSync(join(dir, "v1-handoff-checkpoint.json"), { force: true })
    rmSync(join(dir, "v2-recovery-checkpoint.json"), { force: true })
    const reopened = await openSnapshotWriter({ dir, verifyCommand: base.verify, clock: clock() })
    expect(stateHashOf(reopened.state)).toBe(expected)
    expect(reopened.state.dials.SNAPSHOT_RECOVERY).toBe(true)

    rmSync(join(dir, "v1-handoff-checkpoint.json"), { force: true })
    rmSync(join(dir, "v2-recovery-checkpoint.json"), { force: true })
    rmSync(join(dir, "genesis-state.json"))
    await expect(openSnapshotWriter({ dir, verifyCommand: base.verify, clock: clock() }))
      .rejects.toThrow("snapshot genesis sidecar is absent")
  })

  it("hands off the idle v1 fold without parsing or refolding the record", async () => {
    const { dir, signed, verify, sim } = fixture()
    const load = vi.spyOn(JsonlLog.prototype, "load")
    const writer = await openWriter({
      dir,
      verifyCommand: verify,
      clock: clock(),
      v1Handoff: { events: sim.events, state: sim.state },
    })
    expect(load).not.toHaveBeenCalled()
    load.mockRestore()
    expect(DurableV2Writer.hasV1HandoffCheckpoint(dir)).toBe(true)

    expect((await writer.submit(signed("handoff", { key: "V2_HANDOFF", value: true }))).accepted).toBe(true)
    expect(writer.state.dials.V2_HANDOFF).toBe(true)
    expect(sim.state.seq).toBe(0) // v2 evolves its clone, never the historical writer's state
  })

  it("refuses the shortcut once v2 decision recovery exists", async () => {
    const { dir, signed, verify, sim } = fixture()
    const first = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect((await first.submit(signed("receipt-exists", {}))).accepted).toBe(false)

    await expect(openWriter({
      dir,
      verifyCommand: verify,
      clock: clock(),
      v1Handoff: { events: sim.events, state: sim.state },
    })).rejects.toThrow("v1 handoff cannot replace v2 decision-receipt recovery")
  })

  it("refuses a handoff state that does not name the supplied head", async () => {
    const { dir, verify, sim } = fixture()
    await expect(openWriter({
      dir,
      verifyCommand: verify,
      clock: clock(),
      v1Handoff: { events: sim.events, state: { ...sim.state, seq: sim.state.seq + 1 } },
    })).rejects.toThrow("v1 handoff state does not name its record head")
  })

  it("projects each durable fact inside the serial submission", async () => {
    const { dir, signed, verify } = fixture()
    const projected: number[] = []
    const writer = await openWriter({
      dir, verifyCommand: verify, clock: clock(),
      projectAccepted: async (event, outcome, state) => {
        expect(outcome.accepted).toBe(true)
        expect(state.seq).toBe(event.seq)
        projected.push(event.seq)
      },
    })
    const result = await writer.submit(signed("projected", { key: "V2_PROJECTED", value: true }))
    expect(result).toMatchObject({ accepted: true, replayed: false })
    expect(projected).toEqual([1])
  })

  it("keeps a fact durable and halts when its projection fails", async () => {
    const { dir, signed, verify } = fixture()
    const command = signed("projection-gap", { key: "V2_PROJECTION_GAP", value: true })
    const writer = await openWriter({
      dir, verifyCommand: verify, clock: clock(),
      projectAccepted: async () => { throw new Error("database unavailable") },
    })
    const result = await writer.submit(command)
    expect(result).toMatchObject({ accepted: true, projectionError: "database unavailable" })
    expect(writer.halted).toContain("projection failed at seq 1")
    expect(readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n")).toHaveLength(2)
    expect(readFileSync(join(dir, "projection-gaps.jsonl"), "utf8")).toContain('"seq":1')

    const recovered = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect(recovered.state.dials.V2_PROJECTION_GAP).toBe(true)
    expect(await recovered.submit(command)).toMatchObject({ accepted: true, replayed: true })
  })

  it("persists an accepted decision and returns its original fact after restart", async () => {
    const { dir, signed, verify } = fixture()
    const command = signed("durable-1", { key: "V2_DURABLE", value: 7 })
    const firstWriter = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    const first = await firstWriter.submit(command)
    expect(first).toMatchObject({ accepted: true, replayed: false })
    expect(first.events).toHaveLength(1)
    expect(firstWriter.state.dials.V2_DURABLE).toBe(7)

    const restarted = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    const retry = await restarted.submit(command)
    expect(retry).toMatchObject({ accepted: true, replayed: true })
    expect(retry.events).toEqual(first.events)
    expect(restarted.state.dials.V2_DURABLE).toBe(7)
    expect(verifyEnvelopeChain([...restarted.events])).toMatchObject({ valid: true, events: 2 })
    expect(DurableV2Writer.hasV1HandoffCheckpoint(dir)).toBe(true)

    const conflict = await restarted.submit(signed("durable-1", { key: "V2_DURABLE", value: 8 }))
    expect(conflict).toMatchObject({ accepted: false, replayed: true, events: [] })
    expect(conflict.reason).toContain("idempotency key")
  })

  it("uses each retained execution's transition for both submission and recovery", async () => {
    const { dir, signed, verify } = fixture()
    let transitions = 0
    const resolveWithHistoricalTransition: DurableV2WriterConfig["resolveRuleset"] = async hash => {
      const retained = await resolveRuleset(hash)
      if (!retained) return null
      return {
        ...retained,
        evolveFactV2: (state, event) => {
          transitions++
          const outcome = retained.evolveFactV2(state, event)
          state.dials.RETAINED_WRITER_TRANSITION = "artifact-specific"
          return outcome
        },
      }
    }
    const command = signed("retained-writer-transition", { key: "RECORDED_VALUE", value: 1 })
    const writer = await DurableV2Writer.open({
      dir, resolveRuleset: resolveWithHistoricalTransition,
      resolveV1Execution,
      verifyCommand: verify, clock: clock(),
    })
    expect((await writer.submit(command)).accepted).toBe(true)
    expect(writer.state.dials.RETAINED_WRITER_TRANSITION).toBe("artifact-specific")

    const restarted = await DurableV2Writer.open({
      dir, resolveRuleset: resolveWithHistoricalTransition,
      resolveV1Execution,
      verifyCommand: verify, clock: clock(),
    })
    expect(restarted.state.dials.RETAINED_WRITER_TRANSITION).toBe("artifact-specific")
    expect(transitions).toBe(2)
  })

  it("bounds restart proof at a state-and-journal recovery checkpoint", async () => {
    const { dir, signed, verify } = fixture()
    const first = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    const command = signed("bounded-recovery", { key: "BOUNDED_RECOVERY", value: 1 })
    expect((await first.submit(command)).accepted).toBe(true)
    await first.checkpointRecovery()
    expect(JSON.parse(readFileSync(join(dir, "v2-recovery-checkpoint.json"), "utf8"))).toMatchObject({
      version: 5,
      commandAuthProfile: "systema.command-auth.ed25519-spki-sha256.v2",
      rulesetAuthorizationProfile: PROTOCOL_V2_RULESET_AUTHORIZATION_PROFILE,
      activeRuleset: { rulesetHash: RULESET, source: "legacy-fallback" },
      transitionSemantics: "systema.retained-transition.cause-plus-closed-compatibility.v1",
      transitionCompatibilities: [],
      v1Execution: expect.objectContaining({
        profile: "test.protocol-v1.explicit-current.v1",
        claim: "explicit-bootstrap",
      }),
    })

    const checked = vi.fn(verify)
    const restarted = await openWriter({ dir, verifyCommand: checked, clock: clock() })
    expect(checked).not.toHaveBeenCalled()
    expect(restarted.state.dials.BOUNDED_RECOVERY).toBe(1)
    expect(await restarted.submit(command)).toMatchObject({ accepted: true, replayed: true })
  })

  it.each([1, 2, 3, 4])("treats v%i recovery checkpoints as stale and performs a full retained proof", async version => {
    const { dir, signed, verify } = fixture()
    const writer = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect((await writer.submit(signed(`legacy-cache-v${version}`, { key: "LEGACY_CACHE", value: version }))).accepted).toBe(true)
    await writer.checkpointRecovery()

    const checkpointPath = join(dir, "v2-recovery-checkpoint.json")
    const checkpoint = JSON.parse(readFileSync(checkpointPath, "utf8")) as Record<string, unknown>
    checkpoint.version = version
    if (version === 1) delete checkpoint.transitionSemantics
    delete checkpoint.transitionCompatibilities
    writeFileSync(checkpointPath, JSON.stringify(checkpoint) + "\n")

    const checked = vi.fn(verify)
    const restarted = await openWriter({ dir, verifyCommand: checked, clock: clock() })
    expect(checked).toHaveBeenCalledTimes(1)
    expect(restarted.state.dials.LEGACY_CACHE).toBe(version)
  })

  it("refuses a v5 recovery checkpoint that omits its exact transition compatibility roster", async () => {
    const { dir, signed, verify } = fixture()
    const writer = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect((await writer.submit(signed("compatibility-roster-cache", {
      key: "COMPATIBILITY_ROSTER_CACHE", value: 1,
    }))).accepted).toBe(true)
    await writer.checkpointRecovery()

    const checkpointPath = join(dir, "v2-recovery-checkpoint.json")
    const checkpoint = JSON.parse(readFileSync(checkpointPath, "utf8")) as Record<string, unknown>
    delete checkpoint.transitionCompatibilities
    writeFileSync(checkpointPath, JSON.stringify(checkpoint) + "\n")

    await expect(openWriter({ dir, verifyCommand: verify, clock: clock() }))
      .rejects.toThrow("unsupported v2 recovery checkpoint")
  })

  it("refuses a recovery checkpoint that does not bind the frozen command-auth profile", async () => {
    const { dir, signed, verify } = fixture()
    const writer = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect((await writer.submit(signed("auth-profile-cache", { key: "AUTH_PROFILE_CACHE", value: 1 }))).accepted).toBe(true)
    await writer.checkpointRecovery()

    const checkpointPath = join(dir, "v2-recovery-checkpoint.json")
    const checkpoint = JSON.parse(readFileSync(checkpointPath, "utf8")) as Record<string, unknown>
    checkpoint.commandAuthProfile = "systema.command-auth.weakened.v2"
    writeFileSync(checkpointPath, JSON.stringify(checkpoint) + "\n")

    await expect(openWriter({ dir, verifyCommand: verify, clock: clock() }))
      .rejects.toThrow("unsupported v2 recovery checkpoint")
  })

  it("refuses a v5 recovery checkpoint that omits prospective ruleset authorization", async () => {
    const { dir, signed, verify } = fixture()
    const writer = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect((await writer.submit(signed("ruleset-policy-cache", { key: "RULESET_POLICY_CACHE", value: 1 }))).accepted).toBe(true)
    await writer.checkpointRecovery()

    const checkpointPath = join(dir, "v2-recovery-checkpoint.json")
    const checkpoint = JSON.parse(readFileSync(checkpointPath, "utf8")) as Record<string, unknown>
    delete checkpoint.rulesetAuthorizationProfile
    writeFileSync(checkpointPath, JSON.stringify(checkpoint) + "\n")

    await expect(openWriter({ dir, verifyCommand: verify, clock: clock() }))
      .rejects.toThrow("unsupported v2 recovery checkpoint")
  })

  it("fully proves only the decision-journal suffix after a recovery checkpoint", async () => {
    const { dir, signed, verify } = fixture()
    const writer = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect((await writer.submit(signed("checkpoint-prefix", { key: "CHECKPOINT_PREFIX", value: 1 }))).accepted).toBe(true)
    await writer.checkpointRecovery()
    expect((await writer.submit(signed("checkpoint-suffix", { key: "CHECKPOINT_SUFFIX", value: 2 }))).accepted).toBe(true)

    const checked = vi.fn(verify)
    const restarted = await openWriter({ dir, verifyCommand: checked, clock: clock() })
    expect(checked).toHaveBeenCalledTimes(1)
    expect(restarted.state.dials).toMatchObject({ CHECKPOINT_PREFIX: 1, CHECKPOINT_SUFFIX: 2 })
  })

  it("falls back to full proof when a derived projection is behind the recovery cut", async () => {
    const { dir, signed, verify } = fixture()
    const writer = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect((await writer.submit(signed("coupled-behind", { key: "COUPLED_BEHIND", value: 1 }))).accepted).toBe(true)
    await writer.checkpointRecovery()

    const checked = vi.fn(verify)
    const restarted = await openWriter({
      dir,
      verifyCommand: checked,
      clock: clock(),
      recoveryCheckpointMaxSeq: 0,
    })
    expect(checked).toHaveBeenCalledTimes(1)
    expect(restarted.state.dials.COUPLED_BEHIND).toBe(1)
  })

  it("fails closed when a recovery checkpoint or its journal prefix is altered", async () => {
    const { dir, signed, verify } = fixture()
    const writer = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect((await writer.submit(signed("recovery-tamper", { key: "RECOVERY_TAMPER", value: true }))).accepted).toBe(true)
    await writer.checkpointRecovery()

    const checkpointPath = join(dir, "v2-recovery-checkpoint.json")
    const checkpoint = JSON.parse(readFileSync(checkpointPath, "utf8")) as { stateHash: string }
    checkpoint.stateHash = "0".repeat(64)
    writeFileSync(checkpointPath, JSON.stringify(checkpoint) + "\n")
    await expect(openWriter({ dir, verifyCommand: verify, clock: clock() }))
      .rejects.toThrow("v2 recovery checkpoint hash mismatch")

    await writer.checkpointRecovery()
    const journalPath = join(dir, "v2-decisions.jsonl")
    const receipt = JSON.parse(readFileSync(journalPath, "utf8")) as { reason?: string }
    receipt.reason = "altered"
    writeFileSync(journalPath, JSON.stringify(receipt) + "\n")
    await expect(openWriter({ dir, verifyCommand: verify, clock: clock() }))
      .rejects.toThrow("v2 recovery checkpoint journal")
  })

  it("feeds accepted facts to a derived projection during receipt recovery", async () => {
    const { dir, signed, verify } = fixture()
    const writer = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect((await writer.submit(signed("recover-projection", { key: "RECOVER_PROJECTION", value: true }))).accepted).toBe(true)

    const recovered: number[] = []
    await openWriter({
      dir,
      verifyCommand: verify,
      clock: clock(),
      recoverAccepted: async event => {
        await Promise.resolve()
        recovered.push(event.seq)
      },
    })
    expect(recovered).toEqual([1])
  })

  it("fails closed when the activation-boundary restart cache is altered", async () => {
    const { dir, signed, verify, sim } = fixture()
    const writer = await openWriter({
      dir,
      verifyCommand: verify,
      clock: clock(),
      v1Handoff: { events: sim.events, state: sim.state },
    })
    expect((await writer.submit(signed("checkpoint-tamper", { key: "CACHE_PROOF", value: true }))).accepted).toBe(true)

    const path = join(dir, "v1-handoff-checkpoint.json")
    const checkpoint = JSON.parse(readFileSync(path, "utf8")) as { stateHash: string }
    checkpoint.stateHash = "0".repeat(64)
    writeFileSync(path, JSON.stringify(checkpoint) + "\n")
    await expect(openWriter({ dir, verifyCommand: verify, clock: clock() }))
      .rejects.toThrow("v1 handoff checkpoint state hash mismatch")
  })

  it("ignores a pre-executor v1 cache, replays retained bytes, and upgrades the cache", async () => {
    const { dir, verify } = fixture()
    await openWriter({ dir, verifyCommand: verify })
    const path = join(dir, "v1-handoff-checkpoint.json")
    const stale = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
    stale.version = 1
    delete stale.v1Execution
    writeFileSync(path, JSON.stringify(stale) + "\n")

    const initialized = vi.fn(initState)
    await DurableV2Writer.open({
      dir,
      resolveRuleset,
      resolveV1Execution: async events => {
        const selected = await resolveV1Execution(events)
        return selected && { ...selected, initState: initialized }
      },
      verifyCommand: verify,
    })
    expect(initialized).toHaveBeenCalledTimes(1)
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
      version: 2,
      v1Execution: { profile: "test.protocol-v1.explicit-current.v1" },
    })
  })

  it("binds the v2 recovery cache to the exact retained v1 execution profile", async () => {
    const { dir, signed, verify } = fixture()
    const writer = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect((await writer.submit(signed("v1-profile-cache", { key: "V1_PROFILE_CACHE", value: 1 }))).accepted).toBe(true)
    await writer.checkpointRecovery()

    const path = join(dir, "v2-recovery-checkpoint.json")
    const checkpoint = JSON.parse(readFileSync(path, "utf8")) as {
      v1Execution: { profile: string }
    }
    checkpoint.v1Execution.profile = "wrong.v1.profile"
    writeFileSync(path, JSON.stringify(checkpoint) + "\n")
    await expect(openWriter({ dir, verifyCommand: verify })).rejects.toThrow(
      "unsupported v2 recovery checkpoint",
    )
  })

  it("recovers a prepared decision after a crash before the canonical append", async () => {
    const { dir, signed, verify } = fixture()
    const command = signed("crash-gap", { key: "V2_RECOVERED", value: true })
    const crashing = await openWriter({
      dir,
      verifyCommand: verify,
      clock: clock(),
      afterPrepare: () => { throw new Error("simulated process death") },
    })
    const interrupted = await crashing.submit(command)
    expect(interrupted.accepted).toBe(false)
    expect(crashing.halted).toContain("simulated process death")
    expect(readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n")).toHaveLength(1)
    expect(readFileSync(join(dir, "v2-decisions.jsonl"), "utf8").trim().split("\n")).toHaveLength(1)

    const recovered = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect(recovered.events).toHaveLength(2)
    expect(recovered.state.dials.V2_RECOVERED).toBe(true)
    expect(verifyEnvelopeChain([...recovered.events])).toMatchObject({ valid: true, events: 2 })
    expect(await recovered.submit(command)).toMatchObject({ accepted: true, replayed: true })
  })

  it("refuses the one filing whole and free, never halting, until it is open (Amendment 17 Part K item 8; decision 43)", async () => {
    const { dir, signed, verify } = fixture()
    const oneCall = (id: string) => signed(id, {
      actKind: "ENTRY", actId: `e-${id}`, contentHash: "c", name: "one-filing", scope: "s",
      definition: { actId: `d-${id}`, contentHash: "d", body: "carves" },
    }, "FileAct")
    // stand-ins for the retained Amendment 17 ruleset: selected or not, its amendment is not in force here
    for (const oneFilingRulesets of [undefined, new Set<string>(), new Set([RULESET]), new Set([NEXT_RULESET])]) {
      const writer = await openWriter({ dir, verifyCommand: verify, clock: clock(), ...(oneFilingRulesets ? { oneFilingRulesets } : {}) })
      const result = await writer.submit(oneCall(`one-${[...oneFilingRulesets ?? ["default"]].join()}`))
      expect(result).toMatchObject({ accepted: false, reason: ONE_FILING_NOT_OPEN, facts: [], events: [], replayed: false })
      expect(writer.halted).toBeFalsy()
    }
    expect(readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n")).toHaveLength(1)
  })

  it("with the gate open, appends the one filing as one fact, journals it, recovers it by re-deciding, and projects it (Part K item 8)", async () => {
    // A stand-in for the retained Amendment 17 ruleset: the working core (src/core) under a hash of its own. The
    // realm runs Amendments 16 and 17 from genesis, with one agent, and governance selects the stand-in.
    const STANDIN = "a17".padEnd(64, "0")
    const working = {
      decideV2: workingDecideV2,
      evolveFactV2: (state: Parameters<typeof evolveV1>[0], event: Parameters<typeof factualEvent>[0]) => evolveV1(state, factualEvent(event)),
    }
    const resolve = (hash: string) => hash === STANDIN ? working : resolveRuleset(hash)
    const pair = generateKeyPairSync("ed25519")
    const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")
    const gov = fingerprintOf(publicKey)
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: gov, sequencer: "seq" },
      dials: {
        [PROTOCOL_V2_FROM_SEQ]: 3,
        PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0, SOFT_FORFEIT_PERMILLE: 500, REJECTION_DEBIT_MILLI: 1000, CHALLENGE_TTL_MS: 604_800_000,
        AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24,
        AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000,
      },
      systemKeys: [{ fingerprint: gov, publicKey, label: "governance" }],
    })
    const agent = "fp-agent"
    for (const [kind, actor, payload] of [
      ["HOUSE_FOUNDED", "fp-house", { houseId: "h1", label: "house-1", credentialHash: "cred-1", credentialKind: "uniqueness", publicKey: "pk" }],
      ["AGENT_MINTED", agent, { agentId: "a1", houseId: "h1", label: "agent-1", modelFamily: "test", publicKey: "pk" }],
    ] as const) {
      expect(sim.submit({ kind, v: 1, actor, payload: { ...payload }, sig: "t" }, T0).accepted).toBe(true)
    }
    const dir = mkdtempSync(join(tmpdir(), "systema-v2-writer-one-filing-"))
    const log = new JsonlLog(join(dir, "events.jsonl"))
    for (const event of sim.events) log.append(event)
    const verify = (command: CommandEnvelopeV2) => command.actor === agent
      ? command.sig === "agent-fixture"
      : command.actor === gov && ed25519Verify(publicKey, commandSignaturePayloadV2(command), command.sig)
    const govSigned = (id: string, payload: Record<string, unknown>): CommandEnvelopeV2 => {
      const unsigned: Omit<CommandEnvelopeV2, "sig"> = { protocol: 2, id, command: "SetDial", v: 1, actor: gov, payload }
      return { ...unsigned, sig: edSign(null, Buffer.from(commandSignaturePayloadV2(unsigned)), pair.privateKey).toString("base64") }
    }
    const body = "An operating-system kernel is the privileged program that mediates every process's access to the processor; it persists as maintained source.\n" +
      "e.g.: the Linux kernel; XNU\n[formal: nucleus systematis | substrate: matter | horizon: generations | explicit: yes]"
    const oneCall: CommandEnvelopeV2 = {
      protocol: 2, id: "one-call", command: "FileAct", v: 1, actor: agent, sig: "agent-fixture",
      payload: { actKind: "ENTRY", actId: "e1", contentHash: "c", name: "kernel-construct", scope: "s", definition: { actId: "d1", contentHash: "dc", body, version: 1 } },
    }
    const projected: string[] = []
    const shared = clock() // one sequencer clock across the restarts
    const cfg = (extra: Partial<DurableV2WriterConfig> = {}) => DurableV2Writer.open({
      dir, verifyCommand: verify, clock: shared, resolveRuleset: resolve, resolveV1Execution, oneFilingRulesets: new Set([STANDIN]),
      ...extra,
    })

    const writer = await cfg()
    // until the record selects the ruleset that carries it, the call is refused whole and free
    expect(await writer.submit({ ...oneCall, id: "too-early" })).toMatchObject({ accepted: false, reason: ONE_FILING_NOT_OPEN, events: [] })
    expect((await writer.submit(govSigned("select", { key: PROTOCOL_V2_ACTIVE_RULESET, value: STANDIN }))).accepted).toBe(true)
    const lines = () => readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n")
    const before = lines().length

    // the call, open: a crash after the receipt is journaled and before the append, then recovery re-decides it
    const crashing = await cfg({ afterPrepare: () => { throw new Error("simulated process death") } })
    expect((await crashing.submit(oneCall)).accepted).toBe(false)
    expect(crashing.halted).toContain("simulated process death")
    expect(lines()).toHaveLength(before)
    const receipts = readFileSync(join(dir, "v2-decisions.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l) as { identity: string; events: unknown[]; rulesetHash: string })
    expect(receipts.at(-1)).toMatchObject({ rulesetHash: STANDIN, accepted: true })
    expect(receipts.at(-1)!.events).toHaveLength(1)

    const recovered = await cfg({
      projectAccepted: async (event, _outcome, state) => {
        projected.push(`${event.kind}:${String(event.payload.actId)}`)
        const definition = oneFilingDefinition(state, String(event.payload.actId), event.payload)
        if (definition) projected.push(`DEFINITION:${definition.id}`)
      },
    })
    expect(lines()).toHaveLength(before + 1) // one fact: the entry, carrying its definition
    const fact = recovered.events.at(-1)!
    expect(fact).toMatchObject({ kind: "ACT_FILED", payload: { actKind: "ENTRY", actId: "e1", definition: { actId: "d1" } } })
    expect("cause" in fact && fact.cause.rulesetHash).toBe(STANDIN)
    expect(recovered.state.acts.e1).toMatchObject({ status: "PROVISIONAL", filingDefinitionId: "d1" })
    expect(recovered.state.acts.d1).toMatchObject({ kind: "DEFINITION", filingParentId: "e1", version: 1 })
    expect(verifyEnvelopeChain([...recovered.events])).toMatchObject({ valid: true })
    // the same call again is the recorded receipt, not a second filing
    expect(await recovered.submit(oneCall)).toMatchObject({ accepted: true, replayed: true })
    expect(lines()).toHaveLength(before + 1)

    // a second one call through the open gate: appended, then projected as two rows from its one fact
    const second = await recovered.submit({ ...oneCall, id: "second", payload: { ...oneCall.payload, actId: "e2", name: "second-construct", definition: { actId: "d2", contentHash: "dc2", body, version: 1 } } })
    expect(second).toMatchObject({ accepted: true, replayed: false })
    expect(second.events).toHaveLength(1)
    expect(projected).toEqual(["ACT_FILED:e2", "DEFINITION:d2"])
    expect(recovered.halted).toBeFalsy()
    expect(stateHashOf((await cfg()).state)).toBe(stateHashOf(recovered.state))
  })

  it("durably reserves an authenticated free rejection without adding a canonical fact", async () => {
    const { dir, signed, verify } = fixture()
    const invalid = signed("free-rejection", {})
    const writer = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    const first = await writer.submit(invalid)
    expect(first).toMatchObject({ accepted: false, replayed: false, events: [] })
    expect(readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n")).toHaveLength(1)

    const restarted = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect(await restarted.submit(invalid)).toMatchObject({ accepted: false, replayed: true, events: [] })
    const conflict = await restarted.submit(signed("free-rejection", { key: "LATER", value: 1 }))
    expect(conflict).toMatchObject({ accepted: false, replayed: true, events: [] })
    expect(conflict.reason).toContain("idempotency key")
  })

  it("uses the fallback for the policy fact, then the recorded retained artifact for the next decision and recovery", async () => {
    const { dir, signed, verify } = fixture()
    const writer = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    const activation = await writer.submit(signed("record-ruleset", {
      key: PROTOCOL_V2_ACTIVE_RULESET,
      value: NEXT_RULESET,
    }))
    expect(activation).toMatchObject({ accepted: true, replayed: false })
    expect(activation.events[0].cause.rulesetHash).toBe(RULESET)
    expect(writer.state.dials[PROTOCOL_V2_ACTIVE_RULESET]).toBe(NEXT_RULESET)

    const next = await writer.submit(signed("next-ruleset", { key: "NEXT_RULESET_FACT", value: 2 }))
    expect(next).toMatchObject({ accepted: true, replayed: false })
    expect(next.events[0].cause.rulesetHash).toBe(NEXT_RULESET)

    const receipts = readFileSync(join(dir, "v2-decisions.jsonl"), "utf8").trim().split("\n")
      .map(line => JSON.parse(line) as { rulesetHash: string })
    expect(receipts.map(receipt => receipt.rulesetHash)).toEqual([RULESET, NEXT_RULESET])

    const restarted = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect(restarted.state.dials[PROTOCOL_V2_ACTIVE_RULESET]).toBe(NEXT_RULESET)
    expect(restarted.state.dials.NEXT_RULESET_FACT).toBe(2)
  })

  it("fails closed before journaling or appending a policy whose exact target is unavailable", async () => {
    const { dir, signed, verify } = fixture()
    const writer = await DurableV2Writer.open({
      dir,
      verifyCommand: verify,
      clock: clock(),
      resolveRuleset: hash => hash === RULESET ? resolveRuleset(hash) : null,
      resolveV1Execution,
    })
    const missing = "b".repeat(64)
    const result = await writer.submit(signed("missing-ruleset", {
      key: PROTOCOL_V2_ACTIVE_RULESET,
      value: missing,
    }))
    expect(result.accepted).toBe(false)
    expect(result.reason).toContain(`prospective active ruleset ${missing} is unavailable`)
    expect(readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n")).toHaveLength(1)
    expect(() => readFileSync(join(dir, "v2-decisions.jsonl"), "utf8")).toThrow()
  })

  it("stops a stale process before it can write a competing receipt", async () => {
    const { dir, signed, verify } = fixture()
    const first = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    const stale = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect((await first.submit(signed("winner", { key: "WINNER", value: 1 }))).accepted).toBe(true)

    const refused = await stale.submit(signed("stale", { key: "STALE", value: 1 }))
    expect(refused.accepted).toBe(false)
    expect(stale.halted).toContain("disk head moved")
    expect(readFileSync(join(dir, "v2-decisions.jsonl"), "utf8").trim().split("\n")).toHaveLength(1)

    const restarted = await openWriter({ dir, verifyCommand: verify, clock: clock() })
    expect(restarted.state.dials.WINNER).toBe(1)
    expect(restarted.state.dials.STALE).toBeUndefined()
  })
})
