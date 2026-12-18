import { createHash, timingSafeEqual } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { NextRequest, NextResponse } from "next/server"
import { canonical } from "@/core/canonical"
import { PROTOCOL_V2_ACTIVE_RULESET, protocolV2RulesetSelection } from "@/core/ruleset-policy"
import { HOUSE_AUTHORIZED_BIRTH_RULESETS } from "@/lib/houseBirthPolicy"
import { LINEAGE_BOUNDED_QUORUM_RULESETS } from "@/lib/foldedQuorum"
import { commandState, getFlipWriterStatus, governanceFp, protocolSubmit } from "@/lib/recordRuntime"

export const dynamic = "force-dynamic"

const SHA256 = /^[0-9a-f]{64}$/
const LAW_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/

/**
 * Rulesets this release can both run and describe truthfully: House-authorized births and the
 * Law 38c Lineage bounds. Selecting anything else would make the application disagree with the
 * record it serves.
 */
const SELECTABLE_RULESETS: readonly string[] = HOUSE_AUTHORIZED_BIRTH_RULESETS.filter(hash =>
  (LINEAGE_BOUNDED_QUORUM_RULESETS as readonly string[]).includes(hash))

type Dials = Record<string, number | string | boolean>
type CeremonyCommand =
  | { command: "SelectRuleset"; rulesetHash: string }
  | { command: "AnchorLaw"; lawId: string; docHash: string }
  | { command: "RatifyAmendment"; id: string; docHash: string; activationSeq: number; dials?: Dials }
  | { command: "DeclareAgentModel"; agentFp: string; modelFamily: string; modelVersion?: string; note?: string }
  | { command: "NameAttester"; fingerprint: string; publicKey: string; name: string }
  | { command: "RetireAttester"; fingerprint: string; reason?: string }

function authorized(request: NextRequest): boolean {
  const tier = process.env.SYSTEMA_ENVIRONMENT
  const expectedIssuer = tier === "production" ? "systema" : tier === "staging" ? "systema-test" : null
  if (!expectedIssuer || process.env.SYSTEMA_ISS !== expectedIssuer) return false
  const path = process.env.GOVERNANCE_CEREMONY_TOKEN_FILE
  if (!path) return false
  let expected: Buffer
  try {
    expected = Buffer.from(readFileSync(path, "utf8").trim(), "utf8")
  } catch {
    return false
  }
  const authorization = request.headers.get("authorization") ?? ""
  const supplied = Buffer.from(authorization.startsWith("Bearer ") ? authorization.slice(7) : "", "utf8")
  return expected.length >= 32 && supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

function parseCommand(body: Record<string, unknown>): CeremonyCommand | string {
  if (body.command === "SelectRuleset") {
    const rulesetHash = body.rulesetHash
    if (typeof rulesetHash !== "string" || !SHA256.test(rulesetHash)) return "rulesetHash must be a lowercase SHA-256"
    if (!SELECTABLE_RULESETS.includes(rulesetHash)) return "this release cannot select that ruleset"
    if (!existsSync(join(process.cwd(), "rulesets", rulesetHash, "manifest.json"))) {
      return "the selected ruleset is not retained in this release"
    }
    return { command: "SelectRuleset", rulesetHash }
  }
  if (body.command === "AnchorLaw") {
    const { lawId, docHash } = body
    if (typeof lawId !== "string" || !LAW_ID.test(lawId)) return "lawId must be a short identifier"
    if (typeof docHash !== "string" || !SHA256.test(docHash)) return "docHash must be a lowercase SHA-256"
    return { command: "AnchorLaw", lawId, docHash }
  }
  if (body.command === "RatifyAmendment") {
    const { id, docHash, activationSeq, dials } = body
    if (typeof id !== "string" || !LAW_ID.test(id)) return "id must be a short identifier"
    if (typeof docHash !== "string" || !SHA256.test(docHash)) return "docHash must be a lowercase SHA-256"
    if (!Number.isSafeInteger(activationSeq) || (activationSeq as number) < 1) return "activationSeq must be a positive safe integer"
    if (dials !== undefined) {
      if (!dials || typeof dials !== "object" || Array.isArray(dials)) return "dials must be an object"
      for (const [key, value] of Object.entries(dials as Record<string, unknown>)) {
        if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(key)) return `dial name ${JSON.stringify(key)} is malformed`
        if (typeof value !== "number" && typeof value !== "string" && typeof value !== "boolean") return `dial ${key} must be a scalar`
      }
    }
    return {
      command: "RatifyAmendment", id, docHash, activationSeq: activationSeq as number,
      ...(dials !== undefined ? { dials: dials as Dials } : {}),
    }
  }
  if (body.command === "DeclareAgentModel") {
    // Amendment 16 Part H. The door checks only the shape it must carry; the reducer judges the
    // declaration (the agent exists, the amendment is in force, the text is plain and bounded).
    const { agentFp, modelFamily, modelVersion, note } = body
    if (typeof agentFp !== "string" || !SHA256.test(agentFp)) return "agentFp must be an agent's lowercase fingerprint"
    if (typeof modelFamily !== "string" || !modelFamily) return "modelFamily is required"
    if (modelVersion !== undefined && typeof modelVersion !== "string") return "modelVersion must be a string"
    if (note !== undefined && typeof note !== "string") return "note must be a string"
    return {
      command: "DeclareAgentModel", agentFp, modelFamily,
      ...(modelVersion !== undefined ? { modelVersion } : {}),
      ...(note !== undefined ? { note } : {}),
    }
  }
  if (body.command === "NameAttester" || body.command === "RetireAttester") {
    // Amendment 16 Part A. Shape only; the reducer judges the key, the name and the registry.
    const { fingerprint, publicKey, name, reason } = body
    if (typeof fingerprint !== "string" || !SHA256.test(fingerprint)) return "fingerprint must be a lowercase SHA-256 key fingerprint"
    if (body.command === "RetireAttester") {
      if (reason !== undefined && typeof reason !== "string") return "reason must be a string"
      return { command: "RetireAttester", fingerprint, ...(reason !== undefined ? { reason } : {}) }
    }
    if (typeof publicKey !== "string" || !publicKey) return "publicKey is required"
    if (typeof name !== "string" || !name) return "name is required"
    return { command: "NameAttester", fingerprint, publicKey, name }
  }
  return "command must be SelectRuleset, AnchorLaw, RatifyAmendment, DeclareAgentModel, NameAttester or RetireAttester"
}

function parseHead(value: unknown): { seq: number; hash: string } | null {
  if (!value || typeof value !== "object") return null
  const { seq, hash } = value as Record<string, unknown>
  return Number.isSafeInteger(seq) && (seq as number) >= 0 && typeof hash === "string" && SHA256.test(hash)
    ? { seq: seq as number, hash }
    : null
}

/**
 * Private, token-bound door for the governance acts of a release cutover: selecting the
 * protocol-v2 ruleset, anchoring an approved law hash, ratifying an approved amendment (whose
 * dials change only at its future activation sequence — the reducer refuses anything else), and,
 * once Amendment 16 is in force, naming or retiring an attester (Part A) and declaring an agent's
 * model (Part H). Mount the token only for the stopped
 * maintenance window. Every request names the exact record head it was reviewed against, so a
 * captured request cannot be replayed after the record moves (including by resubmitting it once it
 * has been accepted). `preview` shows the exact fact and request digest before anything is signed.
 */
export async function POST(request: NextRequest) {
  if (!authorized(request)) return NextResponse.json({ error: "not found" }, { status: 404 })
  const body = await request.json().catch(() => null) as Record<string, unknown> | null
  if (!body || typeof body !== "object") return NextResponse.json({ error: "JSON object required" }, { status: 400 })
  const mode = body.mode
  if (mode !== "preview" && mode !== "submit") {
    return NextResponse.json({ error: "mode must be preview or submit" }, { status: 400 })
  }
  const command = parseCommand(body)
  if (typeof command === "string") return NextResponse.json({ error: command }, { status: 400 })
  const expectHead = parseHead(body.expectHead)
  if (!expectHead) return NextResponse.json({ error: "expectHead {seq, hash} is required" }, { status: 400 })

  const status = getFlipWriterStatus()
  const state = commandState()
  if (!status || !state) return NextResponse.json({ error: "canonical writer is unavailable" }, { status: 503 })
  if (status.halted) return NextResponse.json({ error: `canonical writer is halted: ${status.halted}` }, { status: 503 })
  if (status.seq !== expectHead.seq || status.hash !== expectHead.hash) {
    return NextResponse.json({
      error: "the record head moved; review the request again against the current head",
      head: { seq: status.seq, hash: status.hash },
    }, { status: 409 })
  }

  const actor = governanceFp()
  const fact = command.command === "SelectRuleset"
    ? { kind: "DIAL_SET", payload: { key: PROTOCOL_V2_ACTIVE_RULESET, value: command.rulesetHash } as Record<string, unknown> }
    : command.command === "AnchorLaw"
      ? { kind: "LAW_ANCHORED", payload: { lawId: command.lawId, docHash: command.docHash } as Record<string, unknown> }
      : command.command === "NameAttester"
        ? { kind: "ATTESTER_NAMED", payload: { fingerprint: command.fingerprint, publicKey: command.publicKey, name: command.name } as Record<string, unknown> }
      : command.command === "RetireAttester"
        ? {
            kind: "ATTESTER_RETIRED",
            payload: { fingerprint: command.fingerprint, ...(command.reason !== undefined ? { reason: command.reason } : {}) } as Record<string, unknown>,
          }
      : command.command === "DeclareAgentModel"
        ? {
            kind: "AGENT_MODEL_DECLARED",
            payload: {
              agentFp: command.agentFp, modelFamily: command.modelFamily,
              ...(command.modelVersion !== undefined ? { modelVersion: command.modelVersion } : {}),
              ...(command.note !== undefined ? { note: command.note } : {}),
            } as Record<string, unknown>,
          }
        : {
          kind: "AMENDMENT_RATIFIED",
          payload: {
            id: command.id, docHash: command.docHash, activationSeq: command.activationSeq,
            ...(command.dials !== undefined ? { dials: command.dials } : {}),
          } as Record<string, unknown>,
        }
  if (command.command === "RatifyAmendment" && command.activationSeq <= expectHead.seq + 1) {
    // The reducer refuses this too; failing at the door keeps a stale request from spending a
    // signature on a fact the record would reject.
    return NextResponse.json({ error: "activationSeq must lie beyond the reviewed head", head: expectHead }, { status: 400 })
  }
  if (command.command === "SelectRuleset") {
    const current = protocolV2RulesetSelection(state)
    if (current.rulesetHash === command.rulesetHash) {
      return NextResponse.json({ error: "that ruleset is already selected", current }, { status: 409 })
    }
  }
  const requestDigest = createHash("sha256")
    .update(canonical({ schema: "systema.governance-ceremony.v1", ...fact, actor, expectHead }))
    .digest("hex")
  const commandId = `governance-ceremony:${requestDigest}`
  const preview = { mode, actor, kind: fact.kind, payload: fact.payload, expectHead, commandId, requestDigest }
  if (mode === "preview") return NextResponse.json(preview)

  const result = await protocolSubmit(fact.kind, actor, fact.payload, commandId)
  const after = getFlipWriterStatus()
  return NextResponse.json({
    ...preview,
    accepted: result.accepted,
    ...(result.reason !== undefined ? { reason: result.reason } : {}),
    ...(result.seq !== undefined ? { seq: result.seq } : {}),
    ...(after ? { head: { seq: after.seq, hash: after.hash } } : {}),
  }, { status: result.accepted ? 201 : 409 })
}
