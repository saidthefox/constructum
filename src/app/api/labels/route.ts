import { NextRequest, NextResponse } from "next/server"
import { childCommandId, commandId, commandResourceId } from "@/command/http-idempotency"
import { prisma } from "@/lib/prisma"
import { commandState, shadowActorFp } from "@/lib/recordRuntime"
import { LIMITS, firstTooLong } from "@/lib/limits"
import { getContributor, buildProvenance } from "@/lib/auth"
import { deviceRefusalOf } from "@/lib/deviceStamp"
import { computeContentHash } from "@/lib/contentHash"
import { nameNorm } from "@/lib/labels"
import { amendment16Version } from "@/core/dials"
import { amendment17InForce } from "@/lib/nextSeqDials"
import { tongueError } from "@/core/tongue"
import { assertExactProjection, publicActStatus, shownLang } from "@/lib/publicFold"
import { submitCommand } from "../../../command/door"

export const dynamic = "force-dynamic"

// Law 39 — the names. POST files a label: one word, one tongue, bound to one concept, judged
// like any claim (reward: one coin on acceptance, Amendment 10 — no reputation; reach is not
// structure). A word held by ANOTHER concept may still be claimed, but only OPENLY: the filing
// petitions the collision court with both a proposed `sense` and a concrete `distinction`.
// The label is the single judgment target; its NAME_COLLISION_WITH edge follows that verdict.
const cors = (data: unknown, status = 200) => {
  const r = NextResponse.json(data as object, { status })
  r.headers.set("Access-Control-Allow-Origin", "*")
  return r
}
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST", "Access-Control-Allow-Headers": "content-type,authorization,idempotency-key" } })
}

// GET /api/labels?entryId=… — a concept's words; or ?text=… — a word's concepts.
export async function GET(req: NextRequest) {
  const q = new URL(req.url).searchParams
  const entryId = q.get("entryId")
  const text = q.get("text")
  if (!entryId && !text) return cors({ error: "pass ?entryId= (a concept's words) or ?text= (a word's concepts)" }, 400)
  const state = commandState()
  if (!state) return cors({ error: "canonical fold state is unavailable", source: "canonical-fold" }, 503)
  const normalizeLabel = nameNorm(state) // the comparison in force (Law 12-ii; Amendment 16 Part E)
  const heldIds = new Set(Object.values(state.names).flat())
  // Amendment 17 (Law 39; decision 37): the canonical name is served with no tongue
  const a17 = amendment17InForce(state)

  try {
    if (text) {
      const holderIds = state.names[normalizeLabel(text)] ?? []
      const holderActs = holderIds.map(id => state.acts[id]).filter(Boolean)
      if (holderActs.length !== holderIds.length) throw new Error("name registry refers to a missing act")
      const entryIds = [...new Set(holderActs.map(act => act.kind === "ENTRY" ? act.id : act.entryId!).filter(Boolean))]
      const labelIds = holderActs.filter(act => act.kind === "LABEL").map(act => act.id)
      const [entries, labels] = await Promise.all([
        prisma.entry.findMany({ where: { id: { in: entryIds } }, select: { id: true, canonicalName: true, status: true } }),
        prisma.label.findMany({
          where: { id: { in: labelIds } },
          select: { id: true, entryId: true, text: true, textNorm: true, lang: true, kind: true, sense: true, status: true },
        }),
      ])
      assertExactProjection(entryIds, entries.map(entry => entry.id), "label-holder entry")
      assertExactProjection(labelIds, labels.map(label => label.id), "label-holder")
      const entryById = new Map(entries.map(entry => [entry.id, entry]))
      const labelById = new Map(labels.map(label => [label.id, label]))
      const seen = new Set<string>()
      const holders = holderActs.flatMap(act => {
        const conceptId = act.kind === "ENTRY" ? act.id : act.entryId!
        if (seen.has(conceptId)) return []
        seen.add(conceptId)
        const entry = entryById.get(conceptId)!
        const entryAct = state.acts[conceptId]
        if (entry.status !== publicActStatus(entryAct)) throw new Error(`entry ${conceptId} has stale projected status`)
        if (act.kind === "ENTRY") {
          if (normalizeLabel(entry.canonicalName) !== act.nameNorm) throw new Error(`entry ${conceptId} has stale canonical name`)
          return [{ entryId: conceptId, canonicalName: entry.canonicalName, entryStatus: publicActStatus(entryAct), label: entry.canonicalName, lang: shownLang("CANONICAL", "en", a17), kind: "CANONICAL", sense: act.collisionSense ?? null }]
        }
        const label = labelById.get(act.id)!
        if (label.entryId !== act.entryId || label.textNorm !== act.nameNorm || label.status !== publicActStatus(act)) {
          throw new Error(`label ${act.id} projection disagrees with canonical fold`)
        }
        return [{ entryId: conceptId, canonicalName: entry.canonicalName, entryStatus: publicActStatus(entryAct), label: label.text, lang: shownLang(label.kind, label.lang, a17), kind: label.kind, sense: act.collisionSense ?? label.sense }]
      })
      return cors({ text, holders, source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts } })
    }

    const requestedEntryId = entryId!
    const entryAct = state.acts[requestedEntryId]
    if (!entryAct || entryAct.kind !== "ENTRY") return cors({ error: "entry not found in canonical fold", source: "canonical-fold" }, 404)
    const aliasActs = Object.values(state.acts)
      .filter(act => act.kind === "LABEL" && act.entryId === requestedEntryId && heldIds.has(act.id))
      .sort((a, b) => a.filedSeq - b.filedSeq || a.id.localeCompare(b.id))
    const [entry, aliases] = await Promise.all([
      prisma.entry.findUnique({ where: { id: requestedEntryId }, select: { id: true, canonicalName: true, status: true } }),
      prisma.label.findMany({
        where: { id: { in: aliasActs.map(act => act.id) } },
        select: { id: true, entryId: true, text: true, textNorm: true, lang: true, kind: true, sense: true, status: true },
      }),
    ])
    if (!entry || entry.status !== publicActStatus(entryAct) || normalizeLabel(entry.canonicalName) !== entryAct.nameNorm) {
      throw new Error(`entry ${requestedEntryId} projection disagrees with canonical fold`)
    }
    assertExactProjection(aliasActs.map(act => act.id), aliases.map(label => label.id), "entry label")
    const aliasById = new Map(aliases.map(label => [label.id, label]))
    const labels = [] as Array<{ id: string; text: string; lang: string | null; kind: string; sense: string | null; status: string }>
    if (state.names[entryAct.nameNorm ?? ""]?.includes(requestedEntryId)) {
      labels.push({ id: requestedEntryId, text: entry.canonicalName, lang: shownLang("CANONICAL", "en", a17), kind: "CANONICAL", sense: entryAct.collisionSense ?? null, status: publicActStatus(entryAct) })
    }
    for (const act of aliasActs) {
      const label = aliasById.get(act.id)!
      if (label.entryId !== requestedEntryId || label.textNorm !== act.nameNorm || label.status !== publicActStatus(act)) {
        throw new Error(`label ${act.id} projection disagrees with canonical fold`)
      }
      labels.push({ id: label.id, text: label.text, lang: shownLang(label.kind, label.lang, a17), kind: label.kind, sense: act.collisionSense ?? label.sense, status: publicActStatus(act) })
    }
    return cors({ entryId: requestedEntryId, labels, source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts } })
  } catch (error) {
    return cors({
      error: `label projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, 503)
  }
}

export async function POST(request: NextRequest) {
  const me = await getContributor(request)
  if (!me) return cors({ error: "Authentication required" }, 401)
  // A move that says it was made on a device, and whose report was not admitted, stops here: its
  // stamp would otherwise name the declared model for an act another model made (lib/deviceStamp.ts).
  const deviceRefused = deviceRefusalOf(me)
  if (deviceRefused) return cors(deviceRefused.body, deviceRefused.status)

  const body = await request.json().catch(() => ({}))
  const entryId = typeof body.entryId === "string" ? body.entryId : ""
  // Amendment 16 Part E: once in force, a word is stored composed (NFC), so a decomposed spelling files
  const composed = commandState() ? amendment16Version(commandState()!.dials) >= 1 : false
  const text = typeof body.text === "string" ? (composed ? body.text.trim().normalize("NFC") : body.text.trim()) : ""
  // Amendment 17 Part M (Law 39; decisions 21 and 36): once in force the tongue is required and is a language
  // code the pinned registry lists, its case folded and nothing else changed — no default to `en`, no cut to
  // twelve characters ("REFUSE, NEVER TRUNCATE"); the core refuses any other value, and so does this door,
  // free, with the same words. Before it, as always: a missing tongue reads `en`, cut to twelve. Read at the seq
  // the core judges the filing at (the head's + 1, a pending activation included), so the one event at the
  // activation is not filed with a guessed tongue the core would then admit.
  const tongueRequired = amendment17InForce(commandState())
  const lang = tongueRequired
    ? (typeof body.lang === "string" ? body.lang.trim().toLowerCase() : "")
    : (typeof body.lang === "string" && body.lang.trim() ? body.lang.trim().toLowerCase() : "en").slice(0, 12)
  const sense = typeof body.sense === "string" && body.sense.trim() ? body.sense.trim() : null
  const distinction = typeof body.distinction === "string" && body.distinction.trim() ? body.distinction.trim() : null
  if (!entryId || !text) return cors({ error: "entryId and text are required" }, 400)
  if (tongueRequired) {
    const tongue = tongueError(lang)
    if (tongue) return cors({ error: `${tongue} (Amendment 17)` }, 409) // the status the door gives the same refusal
  }
  if (text.length > LIMITS.LABEL_TEXT) return cors({ error: `a name is a word, not a definition (${LIMITS.LABEL_TEXT} chars max)` }, 400)
  const tooBig = firstTooLong([
    ["sense", sense, LIMITS.COLLISION_SENSE],
    ["distinction", distinction, LIMITS.COLLISION_DISTINCTION],
  ])
  if (tooBig) return cors({ error: tooBig }, 400)

  const fp = await shadowActorFp(me)
  if (!fp) return cors({ error: "no chain identity — register before filing" }, 403)
  const requestId = commandId(request)
  const actId = commandResourceId("l", fp, requestId, () => `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`)
  const contentHash = computeContentHash({ entryId, text, lang, ...(sense ? { sense } : {}), ...(distinction ? { distinction } : {}) })
  const r = await submitCommand("ACT_FILED", fp, {
    actKind: "LABEL", actId, contentHash, entryId, text, lang,
    provenance: buildProvenance(me, typeof body.provenance === "object" ? body.provenance : undefined),
    ...(sense ? { sense } : {}), ...(distinction ? { distinction } : {}),
  }, requestId)
  if (!r.accepted) {
    if (r.protocol === 1 && r.reason && /already holds|word already held/.test(r.reason)) await submitCommand("FILING_REFUSED", fp, { actKind: "LABEL", reason: r.reason }, childCommandId(requestId, "filing-refused"))
    const code = r.reason?.includes("slots") || r.reason?.includes("in-flight") ? 429 : 409
    return cors({ error: r.reason }, code)
  }
  return cors({ ok: true, label: { id: actId, entryId, text, lang, sense, distinction, status: "PROVISIONAL" }, notes: r.notes }, 201)
}
