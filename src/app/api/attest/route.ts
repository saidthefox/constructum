import { NextRequest, NextResponse } from "next/server"
import { unstorableTextRefusal } from "@/lib/storableText"
import { createHash } from "node:crypto"
import { commandState, getFlipWriter, submitExternalCommandV2 } from "@/lib/recordRuntime"
import { sigPayload } from "@/core/sequencer"
import { ed25519Verify } from "@/core/verify"
import { LIMITS } from "@/core/limits"
import { attestationOf, liveAttester } from "@/core/attesters"
import { amendment16Version } from "@/core/dials"
import { CHAIN_TERMINUS_ACT_ID } from "@/core/canonical"
import { protocolForNextCommand } from "@/core/activation"
import { commandEnvelopeV2Error, commandSignaturePayloadV2 } from "@/core/protocol"
import type { CommandEnvelopeV2, CoreState } from "@/core/types"

/**
 * POST /api/attest — the guests' door (Amendment 1, as amended by Amendment 13).
 *
 * An outside system anchors a fact it owns. The kingdom does not judge whether the fact is
 * true; it binds record → signer → time, so that lying about it LATER is detectable. That was
 * the chain's job until 2026-08-18; the log holds it now, because the log is what the daily
 * World Chain checkpoint pins and the chain is no longer witnessed.
 *
 * THE SIGNATURE IS THE CALLER'S, NOT OURS. Every other door in this app signs custodially —
 * the app minted those keys, so it holds them. A guest's key belongs to the guest, which is
 * the entire point of an attestation: the signer must be the party making the claim, or the
 * record binds nothing. So the caller signs `kind|v|sha256(canonical payload)` with their own
 * key and sends the signature; this route VERIFIES it before the event is ever written, and
 * refuses anything it cannot check. A door that accepted unverified claims from outside would
 * be a worse notary than the chain it replaces.
 *
 * `publicKey` rides in the payload. The verifier already accepts a key it has never seen when
 * that key's fingerprint IS the actor (the self-registering case), so a guest needs no prior
 * ceremony here — its fingerprint on the archived chain is the same fingerprint, derived the
 * same way, and it keeps its identity across the move.
 *
 * `record` travels as the EXACT STRING the attester hashed, not as an object. Re-serializing
 * someone else's document is how you get a hash mismatch over nothing: Python's json.dumps puts
 * a space after every colon and JavaScript's JSON.stringify does not, so the same data hashes
 * two ways and neither party is wrong. The bytes are the artifact. Sending them verbatim means
 * the log carries precisely what the hash names, and any verifier re-hashes without guessing
 * whose serializer to imitate. (Caught by this door on its first real call, 2026-08-18.)
 *
 *   v1: POST { actId, actHash, publicKey, signature, record? }
 *   v2: POST { command: { protocol:2, id, command:"Attest", v:1, actor, payload, sig } }
 *   201 { ok, actId, actor, seq, ... }
 *   409 { error, existing? }                                // existing proves an idempotent retry
 *
 * Amendment 16 Part A (once in force): only governance or a governance-named attester may attest,
 * each attester's ids are its own, and a named attester records at most ATTESTATIONS_PER_DAY facts
 * per UTC day. The reducer enforces all three; this door only carries the refusal back.
 */
const fingerprintOf = (publicKeyB64: string) =>
  createHash("sha256").update(Buffer.from(publicKeyB64, "base64")).digest("hex")

const cors = (data: unknown, status = 200) => {
  const r = NextResponse.json(data as object, { status })
  r.headers.set("Access-Control-Allow-Origin", "*")
  return r
}
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST", "Access-Control-Allow-Headers": "content-type,idempotency-key" } })
}

/** Public signing-contract negotiation. Callers may roll this out before activation: an older
 * server returns 405 and they can keep using v1; this server names the exact recorded boundary. */
export async function GET() {
  const state = commandState()
  if (!state) return cors({ error: "the log is not open on this instance" }, 503)
  try {
    const protocol = protocolForNextCommand(state)
    return cors(protocol === 2 ? {
      protocol,
      request: "{ command: { protocol:2, id, command:'Attest', v:1, actor, payload, sig } }",
      signature: "systema.command.v2|sha256(canonical({protocol,id,command,v,actor,payload}))",
      idempotency: "command.id is actor-scoped; retry the byte-identical signed envelope",
    } : {
      protocol,
      request: "{ actId, actHash, publicKey, signature, record? }",
      signature: "ATTESTATION|1|sha256(canonical({actId,actHash,publicKey,record?}))",
      idempotency: "a duplicate 409 carries the folded signer, hash and sequence",
    })
  } catch (err) {
    return cors({ error: `protocol policy invalid: ${err instanceof Error ? err.message : String(err)}` }, 503)
  }
}

/**
 * Who may attest, asked at the door (2026-11-15 review). The core already refuses a signer that is neither
 * governance nor a named attester (Amendment 16, Part A), but a refusal the core decides is journaled with the
 * whole command, and this door takes a command signed by any key its caller made a minute ago: up to the body
 * ceiling per request, kept for good, from anyone who can reach the port. So the same question is asked here
 * first, of the same folded state, and a stranger is turned away before the writer hears of it. The core's own
 * check stays the rule; this one only refuses what the core would refuse, in the core's words. Before the
 * amendment's dial is recorded it refuses nothing. One exception, accepted: an exact retry of an attestation
 * already recorded, sent after its attester was retired, is refused here where the writer would replay the first
 * answer. The fact is on the record and reads from the log.
 */
function signerRefusal(state: CoreState, actor: string, actId: string): string | null {
  const governance = state.keys?.governance
  if (actId === CHAIN_TERMINUS_ACT_ID) return actor === governance ? null : "the archived Chain terminus is governance's voice alone"
  if (amendment16Version(state.dials ?? {}) < 1) return null
  if (actor === governance || liveAttester(state, actor)) return null
  return "only a named attester may attest (Amendment 16, Part A)"
}

function attestationPayload(body: Record<string, unknown>) {
  const { actId, actHash, publicKey, record } = body
  if (typeof actId !== "string" || !actId.trim()) return cors({ error: "actId is required — unique per fact (e.g. qm-draw-13); since Amendment 16, unique per attester" }, 400)
  if (typeof actHash !== "string" || !/^[0-9a-f]{64}$/.test(actHash)) return cors({ error: "actHash must be the sha256 hex digest of your record document" }, 400)
  if (typeof publicKey !== "string" || !publicKey) return cors({ error: "publicKey is required — the key your signature verifies under" }, 400)

  // The record, if carried, must actually BE the thing the hash names. Anchoring a hash beside
  // a document that does not produce it is the one lie this door can catch for free.
  if (record !== undefined) {
    if (typeof record !== "string") {
      return cors({ error: "record must be the exact STRING you hashed (send your serialized document verbatim, not a re-parsed object — serializers disagree about whitespace and the bytes are the artifact)" }, 400)
    }
    const bytes = Buffer.byteLength(record, "utf8")
    if (bytes > LIMITS.ATTESTATION_RECORD) {
      return cors({ error: `record is ${bytes} bytes; the limit is ${LIMITS.ATTESTATION_RECORD}. Anchor the hash alone and serve the document yourself — a clipped record hashes to nothing.` }, 413)
    }
    const derived = createHash("sha256").update(record).digest("hex")
    if (derived !== actHash) {
      return cors({ error: `the record you sent hashes to ${derived}, not the actHash you claim (${actHash}). Send the exact bytes you hashed, byte for byte.` }, 400)
    }
  }

  const actor = fingerprintOf(publicKey)
  const payload: Record<string, unknown> = { actId: actId.trim(), actHash, publicKey, ...(record !== undefined ? { record } : {}) }
  return { actor, payload, record }
}

export async function POST(request: NextRequest) {
  const state = commandState()
  if (!state) return cors({ error: "the log is not open on this instance" }, 503)

  const body = await request.json().catch(() => ({})) as Record<string, unknown>
  let protocol: 1 | 2
  try {
    protocol = protocolForNextCommand(state)
  } catch (err) {
    return cors({ error: `protocol policy invalid: ${err instanceof Error ? err.message : String(err)}` }, 503)
  }
  if (protocol === 2) return postV2(body, state)

  const writer = getFlipWriter()
  if (!writer) return cors({ error: "the v1 log writer is not open on this instance" }, 503)

  const { signature } = body
  if (typeof signature !== "string" || !signature) return cors({ error: "signature is required — you sign your own attestation" }, 400)
  const checked = attestationPayload(body)
  if (checked instanceof NextResponse) return checked
  const { actor, payload, record } = checked
  const stranger = signerRefusal(state, actor, String(payload.actId))
  if (stranger) return cors({ error: stranger }, 403)

  // Verify BEFORE writing, then let the enforcing sequencer verify the same bytes again. Keeping
  // the route check gives a precise 401 to the guest; keeping the sequencer check means no caller
  // can bypass signature law by reaching the writer through some other door.
  if (!ed25519Verify(String(payload.publicKey), sigPayload({ kind: "ATTESTATION", v: 1, actor, payload, sig: "" } as never), signature)) {
    return cors({ error: "signature does not verify under that publicKey — sign `ATTESTATION|1|sha256(canonical payload)`" }, 401)
  }

  // The protocol-2 door refuses this inside submitExternalCommandV2; the retained protocol-1 path
  // reaches the writer directly, so it refuses here (lib/storableText.ts).
  const unstorable = unstorableTextRefusal(payload)
  if (unstorable) return cors({ error: unstorable }, 400)
  const r = await writer.submit({ kind: "ATTESTATION", v: 1, actor, payload, sig: signature })
  if (!r.accepted) {
    // A retry that lost its first 201 must be reconcilable without weakening global actId
    // uniqueness. Return the reducer's stored identity for THIS duplicate only; callers can then
    // accept a 409 iff signer + hash are exactly what they originally sent. A conflicting caller
    // learns no record bytes, and no other reducer refusal is dressed up as idempotent success.
    // Since Amendment 16 an id is the attester's own, so look up this attester's fact first.
    const existing = attestationOf(writer.state, actor, String(payload.actId)) ?? writer.state.attestations[String(payload.actId)]
    if (existing && r.reason === `already anchored: ${payload.actId}`) {
      return cors({
        error: r.reason,
        existing: {
          actId: payload.actId,
          actor: existing.fp,
          actHash: existing.actHash,
          seq: existing.atSeq,
          inline: existing.inline,
        },
      }, 409)
    }
    return cors({ error: r.reason }, 409)
  }
  return cors({
    ok: true, actId: payload.actId, actor, seq: r.event?.seq,
    recorded: record !== undefined ? "hash and record" : "hash only",
    note: "anchored on the event log; the daily World Chain checkpoint pins the log's state",
  }, 201)
}

async function postV2(body: Record<string, unknown>, state: CoreState) {
  const candidate = body.command
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return cors({
      error: "protocol v2 requires a caller-signed command envelope in `command`; legacy fact signatures are no longer accepted",
    }, 400)
  }
  const command = candidate as CommandEnvelopeV2
  const shape = commandEnvelopeV2Error(command)
  if (shape) return cors({ error: shape }, 400)
  if (command.command !== "Attest" || command.v !== 1) {
    return cors({ error: "this door accepts only an Attest command at schema version 1" }, 400)
  }
  const checked = attestationPayload(command.payload)
  if (checked instanceof NextResponse) return checked
  if (checked.actor !== command.actor) {
    return cors({ error: "command actor must be the sha256 fingerprint of payload.publicKey" }, 400)
  }
  const stranger = signerRefusal(state, command.actor, String(command.payload.actId)) // the id as signed: what the core reads
  if (stranger) return cors({ error: stranger }, 403)
  if (!ed25519Verify(String(command.payload.publicKey), commandSignaturePayloadV2(command), command.sig)) {
    return cors({ error: "signature does not verify under that publicKey — sign the documented systema.command.v2 payload" }, 401)
  }

  try {
    const result = await submitExternalCommandV2(command)
    if (!result.accepted) return cors({ error: result.reason, replayed: result.replayed }, 409)
    const event = result.events[result.events.length - 1]
    return cors({
      ok: true,
      actId: checked.payload.actId,
      actor: command.actor,
      seq: event?.seq,
      replayed: result.replayed,
      recorded: checked.record !== undefined ? "hash and record" : "hash only",
      note: "anchored from the guest's signed v2 intent; the daily World Chain checkpoint pins the log's state",
    }, 201)
  } catch (err) {
    return cors({ error: `v2 attestation failed closed: ${err instanceof Error ? err.message : String(err)}` }, 503)
  }
}
