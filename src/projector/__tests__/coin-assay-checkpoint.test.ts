import {
  createHash,
  generateKeyPairSync,
  sign as edSign,
} from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { canonical, stateHashOf } from "../../core/canonical"
import {
  applyCoinEffects,
  BEDROCK_ATTESTATION_ID,
  initCoinAssay,
  type BedrockManifest,
  type CoinAssayState,
} from "../../core/coin-lots"
import { LogSim, sigPayload, type SubmitResult } from "../../core/sequencer"
import { applyEvent, evolveV1, initState } from "../../core/reducer"
import type { AnyEventEnvelope, Candidate, EventEnvelope } from "../../core/types"
import { fingerprintOf, realVerifier } from "../../core/verify"
import type { ExecutionResolverV1 } from "../../core/verify"
import {
  finishCoinAssayRecovery,
  loadCoinAssayCheckpoint,
  proveCoinAssayCheckpoint,
  rebuildCoinAssayWithProof,
  recoverCoinAssayEvent,
  writeCoinAssayCheckpoint,
} from "../coin-assay"

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex")
const T0 = "2026-01-01T00:00:00.000Z"

function keypair() {
  const pair = generateKeyPairSync("ed25519")
  const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")
  return {
    publicKey,
    fingerprint: fingerprintOf(publicKey),
    sign: (payload: string) => edSign(null, Buffer.from(payload), pair.privateKey).toString("base64"),
  }
}

type Keypair = ReturnType<typeof keypair>

function signed(kp: Keypair, kind: string, payload: Record<string, unknown>): Candidate {
  const candidate: Candidate = { kind, v: 1, actor: kp.fingerprint, payload, sig: "" }
  candidate.sig = kp.sign(sigPayload(candidate))
  return candidate
}

function manifest(genesis: AnyEventEnvelope): BedrockManifest {
  return {
    schema: "systema.bedrock-provenance.v1",
    rule: {
      lotCreation: "every positive archive block prints one lot",
      consumption: "LIFO",
      legacyAmountScale: { beforeBlock: 503, multiplier: "100000000" },
    },
    source: {
      archive: {
        verify: { valid: true, height: 1, entities: 0 },
        terminus: { block: 1, hash: "1".repeat(64), ts: genesis.ts },
      },
      genesisSnapshot: { ts: genesis.ts, bytes: 1, sha256: "2".repeat(64), stateHash: "3".repeat(64) },
      eventGenesis: { seq: 0, hash: genesis.hash, ts: genesis.ts },
    },
    seam: {
      archiveThrough: { block: 1, hash: "1".repeat(64), ts: genesis.ts },
      nextArchiveBlock: null,
      statement: "test seam",
    },
    entities: [],
    reconciliation: {
      entityCount: 0,
      lotCount: 0,
      archiveLotsBalanceBase: "0",
      importedGenesisBalanceBase: "0",
      deltaBase: "0",
    },
  }
}

interface Fixture {
  dir: string
  manifestPath: string
  events: AnyEventEnvelope[]
  finalState: LogSim["state"]
  assayAtCheckpoint: CoinAssayState
  checkpointHead: AnyEventEnvelope
  suffix: SubmitResult
  agentFp: string
}

/** A fully signed v1 record whose governance rotates before committing the selected manifest. */
function fixture(commitSigner: "governance" | "outsider" = "governance"): Fixture {
  const originalGovernance = keypair()
  const governanceAtCommit = keypair()
  const court = keypair()
  const sequencer = keypair()
  const sim = new LogSim({
    ts: T0,
    keys: {
      court: court.fingerprint,
      governance: originalGovernance.fingerprint,
      sequencer: sequencer.fingerprint,
    },
    systemKeys: [
      { fingerprint: court.fingerprint, publicKey: court.publicKey, label: "court" },
      { fingerprint: originalGovernance.fingerprint, publicKey: originalGovernance.publicKey, label: "governance" },
      { fingerprint: sequencer.fingerprint, publicKey: sequencer.publicKey, label: "sequencer" },
    ],
  })
  ;(sim as unknown as { verifySig: (candidate: Candidate) => boolean }).verifySig = realVerifier(() => sim.state)

  const doc = manifest(sim.events[0])
  const manifestBytes = `${JSON.stringify(doc)}\n`
  const manifestHash = sha256(manifestBytes)
  const accepted: SubmitResult[] = []
  let minutes = 0
  const submit = (kp: Keypair, kind: string, payload: Record<string, unknown>): SubmitResult => {
    const at = new Date(Date.parse(T0) + (++minutes * 15 * 60_000)).toISOString()
    const result = sim.submit(signed(kp, kind, payload), at)
    expect(result.accepted, `${kind}: ${result.reason}`).toBe(true)
    accepted.push(result)
    return result
  }

  submit(originalGovernance, "KEY_EVENT", {
    role: "governance",
    fingerprint: governanceAtCommit.fingerprint,
  })
  const attester = commitSigner === "governance" ? governanceAtCommit : keypair()
  submit(attester, "ATTESTATION", {
    actId: BEDROCK_ATTESTATION_ID,
    actHash: manifestHash,
    publicKey: attester.publicKey,
  })
  const human = keypair()
  const agent = keypair()
  submit(human, "HOUSE_FOUNDED", {
    houseId: "house-1",
    label: "house",
    credentialHash: "credential-1",
    credentialKind: "uniqueness",
    publicKey: human.publicKey,
  })
  submit(agent, "AGENT_MINTED", {
    agentId: "agent-1",
    houseId: "house-1",
    label: "agent",
    modelFamily: "test",
    publicKey: agent.publicKey,
  })
  for (const index of [1, 2]) {
    submit(agent, "ACT_FILED", {
      actKind: "ENTRY",
      actId: `entry-${index}`,
      contentHash: `content-${index}`,
      name: `construct-${index}`,
      scope: "test scope",
    })
    submit(court, "COURT_RULING", { targetId: `entry-${index}`, ruling: "ACCEPTED" })
  }

  const assay = initCoinAssay(doc, manifestHash)
  for (const result of accepted) applyCoinEffects(assay, result.event!, result.outcome?.fx ?? [])
  const checkpointHead = sim.events.at(-1)!
  const assayAtCheckpoint = structuredClone(assay)
  const suffix = submit(sequencer, "TICK", {})

  const dir = mkdtempSync(join(tmpdir(), "systema-assay-checkpoint-"))
  const manifestPath = join(dir, "bedrock.json")
  writeFileSync(manifestPath, manifestBytes)
  return {
    dir,
    manifestPath,
    events: sim.events,
    finalState: sim.state,
    assayAtCheckpoint,
    checkpointHead,
    suffix,
    agentFp: agent.fingerprint,
  }
}

async function withFixture(
  run: (fixture: Fixture) => Promise<void>,
  commitSigner: "governance" | "outsider" = "governance",
): Promise<void> {
  const value = fixture(commitSigner)
  const priorManifest = process.env.BEDROCK_MANIFEST_PATH
  process.env.BEDROCK_MANIFEST_PATH = value.manifestPath
  try {
    await run(value)
  } finally {
    if (priorManifest === undefined) delete process.env.BEDROCK_MANIFEST_PATH
    else process.env.BEDROCK_MANIFEST_PATH = priorManifest
    rmSync(value.dir, { recursive: true, force: true })
  }
}

function rewriteAndRechecksum(path: string, mutate: (assay: Record<string, any>) => void): void {
  const checkpoint = JSON.parse(readFileSync(path, "utf8"))
  mutate(checkpoint.assay)
  checkpoint.assayHash = sha256(canonical(checkpoint.assay))
  writeFileSync(path, `${JSON.stringify(checkpoint)}\n`)
}

/** Explicit new-realm bootstrap used only by this synthetic signed-v1 fixture. */
const resolveFixtureV1: ExecutionResolverV1 = events => {
  const genesis = events[0] as EventEnvelope | undefined
  const head = events.at(-1) as EventEnvelope | undefined
  if (!genesis || !head || events.some(event => "protocol" in event)) return null
  const state = initState(genesis)
  for (const event of events.slice(1)) applyEvent(state, event as EventEnvelope)
  return {
    commitment: {
      profile: "systema.protocol-v1.coin-assay-test-bootstrap.v1",
      claim: "explicit-bootstrap",
      rulesetHash: "f".repeat(64),
      recordGenesisHash: genesis.hash,
      through: {
        seq: head.seq,
        hash: head.hash,
        stateHashV: 2,
        stateHash: stateHashOf(state),
      },
    },
    initState,
    admitFactV1: applyEvent,
    evolveFactV1: evolveV1,
  }
}

describe("coin assay restart checkpoint", () => {
  it("rebuilds the complete prefix before advancing a checkpoint over its canonical suffix", async () => {
    await withFixture(async f => {
      const checkpointPath = join(f.dir, "coin-assay-checkpoint.json")
      writeCoinAssayCheckpoint(checkpointPath, f.assayAtCheckpoint, f.checkpointHead)
      const loaded = loadCoinAssayCheckpoint(f.dir)!
      expect(() => loaded.assay).toThrow("has not been proved")
      expect(() => recoverCoinAssayEvent(loaded, f.suffix.event!, f.suffix.outcome!, f.finalState))
        .toThrow("has not been proved")

      const proof = await proveCoinAssayCheckpoint(loaded, f.events, undefined, undefined, {
        resolveV1Execution: resolveFixtureV1,
      })
      expect(proof.bedrockCommitment.governanceAtCommit).toBe(f.events[2].actor)
      recoverCoinAssayEvent(loaded, f.suffix.event!, f.suffix.outcome!, f.finalState)
      finishCoinAssayRecovery(loaded, f.events, f.finalState)
      expect(loaded.assay.throughSeq).toBe(f.suffix.event!.seq)
    })
  })

  it("rejects altered bytes whose stale self-checksum was not updated", async () => {
    await withFixture(async f => {
      const checkpointPath = join(f.dir, "coin-assay-checkpoint.json")
      writeCoinAssayCheckpoint(checkpointPath, f.assayAtCheckpoint, f.checkpointHead)
      const checkpoint = JSON.parse(readFileSync(checkpointPath, "utf8"))
      checkpoint.assay.stacks[f.agentFp][0].remainingBase = "1"
      writeFileSync(checkpointPath, `${JSON.stringify(checkpoint)}\n`)
      expect(() => loadCoinAssayCheckpoint(f.dir)).toThrow("checkpoint hash mismatch")
    })
  })

  it("does not let a later commitment authenticate an older checkpoint prefix", async () => {
    await withFixture(async f => {
      const manifestBytes = readFileSync(f.manifestPath, "utf8")
      const preCommitAssay = initCoinAssay(
        JSON.parse(manifestBytes) as BedrockManifest,
        sha256(manifestBytes),
      )
      // Seq 1 rotates governance and has no coin effects. The matching commitment is seq 2,
      // deliberately outside this otherwise exact checkpoint prefix.
      applyCoinEffects(preCommitAssay, f.events[1], [])
      const checkpointPath = join(f.dir, "coin-assay-checkpoint.json")
      writeCoinAssayCheckpoint(checkpointPath, preCommitAssay, f.events[1])
      const loaded = loadCoinAssayCheckpoint(f.dir)!

      await expect(proveCoinAssayCheckpoint(loaded, f.events, undefined, undefined, {
        resolveV1Execution: resolveFixtureV1,
      }))
        .rejects.toThrow("does not contain the governance bedrock manifest commitment")
    })
  })

  for (const [name, mutate] of [
    ["lot amounts", (assay: Record<string, any>, fp: string) => {
      const [first, second] = assay.stacks[fp]
      first.remainingBase = (BigInt(first.remainingBase) - 1n).toString()
      second.remainingBase = (BigInt(second.remainingBase) + 1n).toString()
      second.printedBase = (BigInt(second.printedBase) + 1n).toString()
    }],
    ["event reason", (assay: Record<string, any>, fp: string) => {
      assay.stacks[fp][0].origin.reason = "COUNTERFEIT_REASON"
    }],
    ["lot order", (assay: Record<string, any>, fp: string) => {
      assay.stacks[fp] = [...assay.stacks[fp]].reverse()
    }],
  ] as const) {
    it(`rejects re-checksummed tampering with ${name}`, async () => {
      await withFixture(async f => {
        const checkpointPath = join(f.dir, "coin-assay-checkpoint.json")
        writeCoinAssayCheckpoint(checkpointPath, f.assayAtCheckpoint, f.checkpointHead)
        rewriteAndRechecksum(checkpointPath, assay => mutate(assay, f.agentFp))
        const loaded = loadCoinAssayCheckpoint(f.dir)!
        await expect(proveCoinAssayCheckpoint(loaded, f.events, undefined, undefined, {
          resolveV1Execution: resolveFixtureV1,
        }))
          .rejects.toThrow("does not equal deterministic prefix reconstruction")
      })
    })
  }
})

describe("governance bedrock commitment", () => {
  it("fails when the selected manifest has no exact record commitment", async () => {
    await withFixture(async f => {
      const withoutCommitment = [f.events[0]]
      await expect(rebuildCoinAssayWithProof(withoutCommitment, undefined, undefined, {
        resolveV1Execution: resolveFixtureV1,
      }))
        .rejects.toThrow("does not contain the governance bedrock manifest commitment")
    })
  })

  it("binds governance at the commitment event, not the genesis or final office", async () => {
    await withFixture(async f => {
      const proof = await rebuildCoinAssayWithProof(f.events, undefined, undefined, {
        resolveV1Execution: resolveFixtureV1,
      })
      expect(proof?.bedrockCommitment).toMatchObject({
        attestationSeq: 2,
        governanceAtCommit: f.events[2].actor,
      })
      expect(f.events[1].actor).not.toBe(f.events[2].actor)
    })
  })

  it("rejects an otherwise valid commitment signed by a non-governance actor", async () => {
    await withFixture(async f => {
      await expect(rebuildCoinAssayWithProof(f.events, undefined, undefined, {
        resolveV1Execution: resolveFixtureV1,
      }))
        .rejects.toThrow("was not made by the governance key at commit")
    }, "outsider")
  })
})
