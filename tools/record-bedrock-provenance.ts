#!/usr/bin/env tsx
/** Governance-commit the canonical bedrock manifest after its exact reconciliation passes. */
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { BEDROCK_ATTESTATION_ID, BEDROCK_SCHEMA, sumBedrockLots, type BedrockManifest } from "../src/core/coin-lots"
import { commandSignaturePayloadV2 } from "../src/core/protocol"
import type { AnyEventEnvelope, CommandEnvelopeV2 } from "../src/core/types"
import { signPayload } from "../src/lib/chain"
import { stateFromJson } from "../src/record/codec"
import { replayMixedRecord } from "../src/verifier/mixed-record"

const RECORD_PATH = resolve(process.cwd(), "records/systema-bedrock-provenance-v1.json")

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main() {
  const bytes = readFileSync(RECORD_PATH)
  const manifest = JSON.parse(bytes.toString("utf8")) as BedrockManifest
  const actHash = createHash("sha256").update(bytes).digest("hex")
  if (manifest.schema !== BEDROCK_SCHEMA || manifest.reconciliation.deltaBase !== "0") {
    throw new Error("bedrock manifest is not exactly reconciled v1")
  }
  if (manifest.seam.archiveThrough.block !== 24409) throw new Error("bedrock manifest does not name the proven block 24409 seam")
  const total = manifest.entities.reduce((sum, entity) => sum + sumBedrockLots(entity.lots), 0n)
  if (total.toString() !== manifest.reconciliation.archiveLotsBalanceBase ||
      total.toString() !== manifest.reconciliation.importedGenesisBalanceBase) {
    throw new Error("bedrock embedded lots do not reproduce the reconciliation total")
  }

  console.log(JSON.stringify({
    actId: BEDROCK_ATTESTATION_ID,
    actHash,
    bytes: bytes.length,
    seamBlock: manifest.seam.archiveThrough.block,
    lots: manifest.reconciliation.lotCount,
    balanceBase: manifest.reconciliation.archiveLotsBalanceBase,
    deltaBase: manifest.reconciliation.deltaBase,
  }, null, 2))
  if (!process.argv.includes("--emit")) {
    console.log("dry run only; emission requires --emit and --confirm-governance-fp <current fold fingerprint>")
    return
  }

  const confirmedFp = arg("--confirm-governance-fp")
  if (!confirmedFp) throw new Error("--emit requires --confirm-governance-fp")
  const { prisma } = await import("../src/lib/prisma")
  try {
    // Reconstruct the current office from the immutable record without trying to open a second
    // writer process (the running app correctly owns the only writer lease).
    const shadowDir = process.env.SHADOW_LOG_DIR || "/shadow"
    const events = readFileSync(join(shadowDir, "events.jsonl"), "utf8").trim().split("\n")
      .map(line => JSON.parse(line) as AnyEventEnvelope)
    const snapshot = stateFromJson(readFileSync(join(shadowDir, "genesis-state.json"), "utf8"))
    const state = (await replayMixedRecord(events, {
      snapshot,
      rulesetRoot: join(__dirname, "..", "rulesets"),
    })).state
    if (state.keys.governance !== confirmedFp) {
      throw new Error(`current governance fingerprint is ${state.keys.governance}, not the confirmed value`)
    }
    if (state.attestations[BEDROCK_ATTESTATION_ID]) {
      const prior = state.attestations[BEDROCK_ATTESTATION_ID]
      if (prior.actHash !== actHash) throw new Error(`bedrock id already commits a different hash ${prior.actHash}`)
      console.log(JSON.stringify({ emitted: false, alreadyCommitted: true, seq: prior.atSeq, actId: BEDROCK_ATTESTATION_ID, actHash }, null, 2))
      return
    }
    const key = await prisma.chainKey.findFirst({ where: { fingerprint: confirmedFp }, select: { publicKey: true, privateKey: true } })
    if (!key?.publicKey || !key.privateKey) throw new Error("the current governance office has no local signing key")
    // The 5.7 MB artifact is served and independently hashed; carrying it inline would exceed
    // the constitutional attestation-record limit and duplicate the publication bytes.
    const payload = {
      actId: BEDROCK_ATTESTATION_ID,
      actHash,
      publicKey: key.publicKey,
    }
    const unsigned: Omit<CommandEnvelopeV2, "sig"> = {
      protocol: 2,
      id: `bedrock:${actHash}`,
      command: "Attest",
      v: 1,
      actor: confirmedFp,
      payload,
    }
    const command: CommandEnvelopeV2 = {
      ...unsigned,
      sig: signPayload(key.privateKey, commandSignaturePayloadV2(unsigned)),
    }
    const attestUrl = arg("--attest-url") ?? "http://127.0.0.1:3000/api/attest"
    const contract = await fetch(attestUrl, { signal: AbortSignal.timeout(20_000) })
    if (!contract.ok) throw new Error(`attestation negotiation failed: HTTP ${contract.status}`)
    const announced = await contract.json() as { protocol?: number }
    if (announced.protocol !== 2) throw new Error(`attestation door announced protocol ${announced.protocol}, not 2`)
    const response = await fetch(attestUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command }),
      signal: AbortSignal.timeout(60_000),
    })
    const result = await response.json() as { ok?: boolean; seq?: number; error?: string; existing?: { actor?: string; actHash?: string; seq?: number } }
    if (response.status === 409 && result.existing?.actor === confirmedFp && result.existing.actHash === actHash) {
      console.log(JSON.stringify({ emitted: false, alreadyCommitted: true, seq: result.existing.seq, actId: BEDROCK_ATTESTATION_ID, actHash }, null, 2))
      return
    }
    if (!response.ok || !result.ok) throw new Error(`bedrock attestation refused: ${result.error ?? `HTTP ${response.status}`}`)
    console.log(JSON.stringify({ emitted: true, seq: result.seq, actId: BEDROCK_ATTESTATION_ID, actHash }, null, 2))
  } finally {
    await prisma.$disconnect()
  }
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(2) })
