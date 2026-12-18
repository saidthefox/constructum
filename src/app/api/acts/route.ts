import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { contestHeadline } from "@/lib/contestHeadline"
import { amendment17InForce } from "@/lib/nextSeqDials"
import { shownRowStatus } from "@/lib/publicFold"
import { commandState } from "@/lib/recordRuntime"
import { shownActText } from "@/lib/shownText"
import type { CoreState } from "@/core/types"
import type { ShownAs } from "@/lib/a17Canon"

export const dynamic = "force-dynamic"

// Read-only public act lookup — the chain's block explorer fetches this cross-origin
// (it's served from the chain at :3007, this app is :3009), so every response carries
// an open CORS header. OPTIONS handles any preflight.
function ok(data: unknown, status?: number) {
  const r = NextResponse.json(data as object, status ? { status } : undefined)
  r.headers.set("Access-Control-Allow-Origin", "*")
  return r
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS" },
  })
}

// Resolve any target (entry/edge/definition/facet) to a human title + its live status.
async function resolveTarget(tt: string, tid: string): Promise<{ title: string; status: string; shownAs?: ShownAs } | null> {
  if (tt === "ENTRY") {
    const e = await prisma.entry.findUnique({ where: { id: tid } })
    return e ? { title: e.canonicalName, ...shownStatusOf(e.id, e.status) } : null
  }
  if (tt === "EDGE") {
    const ed = await prisma.edge.findUnique({ where: { id: tid }, include: { from: true, to: true } })
    return ed ? { title: `${ed.from.canonicalName} —${ed.edgeType}→ ${ed.to.canonicalName}`, ...shownStatusOf(ed.id, ed.status) } : null
  }
  if (tt === "DEFINITION") {
    const d = await prisma.definition.findUnique({ where: { id: tid }, include: { entry: true } })
    return d ? { title: `${d.entry.canonicalName} — v${d.version}`, ...shownStatusOf(d.id, d.status) } : null
  }
  if (tt === "FACET") {
    const f = await prisma.facet.findUnique({ where: { id: tid } })
    return f ? { title: f.name, status: f.status } : null
  }
  return null
}
/** `shownAs` is the target's, when it fell with its entry under Amendment 17 (Law 15); release 50's display has none. */
const disp = (kind: string, title: string, body: string, status = "", shownAs?: ShownAs) =>
  ok({ display: { kind, title, body, status, ...(shownAs ? { shownAs } : {}) } })

function foldOrNull(): CoreState | null {
  try { return commandState() } catch { return null }
}
/** Amendment 17 (Law 15; Part N item 2): an act's status as every reader shows it, PROVISIONAL for PENDING and shownAs
 *  beside one that fell with its entry, read from the fold (lib/publicFold.ts shownRowStatus); before it, the row's.
 *  A contest's own states are not an act's and are served as they stand (decision 39). */
function shownStatusOf(id: string, rowStatus: string): { status: string; shownAs?: ShownAs } {
  const folded = foldOrNull()
  return shownRowStatus(folded, id, rowStatus, amendment17InForce(folded))
}
/** Amendment 17: a filing's text as it stands, its upheld corrections applied (lib/shownText.ts), and how many stand.
 *  Without the fold, or with no correction, the text as filed. */
function shown(kind: "ENTRY" | "DEFINITION", id: string, filed: string): { body: string; corrected?: number } {
  const { text, corrected } = shownActText(foldOrNull(), kind, id, filed)
  return corrected ? { body: text, corrected } : { body: text }
}

/**
 * GET /api/acts?type=<block.act_type>&id=<block.act_id>
 * Resolves a chain block back to the thing it acted on, so the explorer can show the doing.
 * Filing blocks (NEW_ENTRY/DEFINITION/EDGE/FACET_ASSIGN) also return `content` — the canonical
 * object the act_hash commits to — so the browser can re-verify the hash. Economic blocks
 * (stakes/challenges/settlements/strikes) return display only (they carry no content act_hash).
 * `content` stays as filed, since it is what the act_hash commits; `display.body` shows a corrected entry or definition
 * as it stands, with `display.corrected` the number of its upheld corrections (Amendment 17).
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url)
  const type = searchParams.get("type") ?? ""
  const id = searchParams.get("id") ?? ""
  if (!id && !type.startsWith("esc:")) return ok({ error: "id required" }, 400)

  // ── Filing acts (have canonical content → hash-verifiable) ───────────────────────────────
  if (type === "NEW_ENTRY") {
    const e = await prisma.entry.findUnique({ where: { id } })
    if (!e) return ok({ error: "not found" }, 404)
    return ok({
      content: { canonicalName: e.canonicalName, scopeJustification: e.scopeJustification },
      display: { kind: "entry", title: e.canonicalName, ...shown("ENTRY", e.id, e.scopeJustification), ...shownStatusOf(e.id, e.status) },
    })
  }
  if (type === "DEFINITION") {
    const d = await prisma.definition.findUnique({ where: { id }, include: { entry: true } })
    if (!d) return ok({ error: "not found" }, 404)
    return ok({
      content: { entryId: d.entryId, version: d.version, body: d.body },
      display: { kind: "definition", title: `${d.entry.canonicalName} — v${d.version}`, ...shown("DEFINITION", d.id, d.body), ...shownStatusOf(d.id, d.status) },
    })
  }
  if (type === "EDGE") {
    const ed = await prisma.edge.findUnique({ where: { id }, include: { from: true, to: true } })
    if (!ed) return ok({ error: "not found" }, 404)
    return ok({
      content: { fromEntryId: ed.fromEntryId, toEntryId: ed.toEntryId, edgeType: ed.edgeType, note: ed.note },
      display: { kind: "edge", title: `${ed.from.canonicalName} —${ed.edgeType}→ ${ed.to.canonicalName}`, body: ed.note ?? "", ...shownStatusOf(ed.id, ed.status) },
    })
  }
  if (type === "FACET_ASSIGN") {
    const f = await prisma.facet.findUnique({ where: { id } })
    if (!f) return ok({ error: "not found" }, 404)
    return ok({
      content: { name: f.name, description: f.description },
      display: { kind: "facet", title: f.name, body: f.description, status: f.status },
    })
  }

  // ── Economic acts (Amendment 5) — decode the sink/act_id and show the target ─────────────
  // Challenge stake:  type="challenge-stake", id=<challengeId>
  if (type === "challenge-stake") {
    const c = await prisma.challenge.findUnique({ where: { id } })
    if (!c) return ok({ error: "not found" }, 404)
    const t = await resolveTarget(c.targetType, c.targetId)
    // a correction is titled by the part it corrects (Amendment 17), which the fold keeps
    const part = c.mode === "CORRECT" ? foldOrNull()?.challenges[c.id]?.correction?.part : undefined
    return disp("challenge", `Challenge — ${t?.title ?? c.targetId}`, `${contestHeadline({ ...c, part })}: ${c.reasoning}`, c.status)
  }
  // Attest / raid stake:  type="esc:<TYPE>:<id>:<A|R>"
  if (type.startsWith("esc:")) {
    const [, tt, tid, side] = type.split(":")
    const t = await resolveTarget(tt, tid)
    const attest = side === "A"
    return disp(attest ? "attest" : "raid",
      `${attest ? "Attested" : "Raided"} — ${t?.title ?? tid}`,
      attest ? "Coins staked to vouch for this act; the attester assumes the risk. The first attestation of at least one coin by someone other than the author releases the author's holdback; the author's own attestation releases nothing (Laws 22, 22-i)."
             : "Coins staked to contest this attested act (opens the escalation ladder).",
      t?.status ?? "", t?.shownAs)
  }
  // Holdback release / settlement / strike / royalty:  id="<verb>:<TYPE>:<id>" (royalty: id="royalty:<entryId>[:…]")
  if (type === "RELEASE") {
    const [, tt, tid] = id.split(":")
    const t = await resolveTarget(tt, tid)
    return disp("release", `Holdback released — ${t?.title ?? tid}`, "The held 75% minted to the author (someone attested it, so the reward is now fully vouched).", t?.status ?? "", t?.shownAs)
  }
  if (type === "SETTLE") {
    const [, tt, tid] = id.split(":")
    const t = await resolveTarget(tt, tid)
    return disp("settle", `Settlement — ${t?.title ?? tid}`, "Parimutuel coin settlement: the winning side reclaims its stake plus the losers' forfeited coins.", t?.status ?? "", t?.shownAs)
  }
  if (type === "SUPERSEDE") {
    const [, tt, tid] = id.split(":")
    const t = await resolveTarget(tt, tid)
    return disp("supersede", `STRUCK — ${t?.title ?? tid}`, "Overturned by the court. The old block stays on the chain; the node greys out of the live graph.", t?.status ?? "REJECTED", t?.shownAs)
  }
  if (type === "ROYALTY") {
    const parts = id.split(":") // royalty:<entryId>[:<edgeId>:<recipient>]
    const t = await resolveTarget("ENTRY", parts[1] ?? "")
    return disp("royalty", `Edge royalty — ${t?.title ?? parts[1]}`, "Yield minted as a new accepted edge attaches to an attested entry: to the edge's writer, and pro rata to the entry's attesters (Law 23).", t?.status ?? "", t?.shownAs)
  }
  if (type === "AMENDMENT") {
    return disp("amendment", id, "A protocol rule change, enacted at this height. See LAWS.md / the chain SPEC.", "ENACTED")
  }
  if (type === "ATTESTATION") {
    return disp("attestation", id, "An external attestation anchored on the chain (reward-0 act).", "")
  }

  return ok({ error: `unsupported act type: ${type}` }, 400)
}
