import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { a17SurfacesWorld } from "./a17-surfaces-world"
import type { Row, Tables } from "./reader-world"
import { nameNorm } from "@/core/names"
import type { ActState, CoreState } from "@/core/types"

/**
 * The label's tongue and flag (Amendment 17 Part M; Law 39; keeper's decision 37; CHECKLIST A6): with the amendment in
 * force every reader serves the canonical name with "lang": null, the key kept (GET /api/labels both ways, GET
 * /api/word/:word, GET /api/names and its resolver, GET /api/act/:id on a canonical label act), while a separately filed
 * label keeps the tongue it declared; orient's label move requires `lang` and states Law 39's tongue and refused codes,
 * its flag move reaches a label and names the flag; /api/schema's lang fields say so. With it not in force every one
 * reads as release 50's ("en").
 */

const h = vi.hoisted(() => ({ state: null as unknown, events: [] as unknown[], tables: {} as Record<string, unknown[]>, log: [] as string[], inForce: true }))

vi.mock("@/lib/recordRuntime", () => ({
  commandState: () => h.state,
  commandEvents: () => h.events,
  commandGenesisCutTs: () => "2026-10-01T00:00:00.000Z",
  commandGenesisState: () => h.state,
}))
vi.mock("@/lib/prisma", async () => {
  const { fakePrisma: fake } = await import("./reader-world")
  return { prisma: new Proxy({}, { get: (_, model: string) => (fake(h.tables as Tables, h.log) as Record<string, unknown>)[model] }) }
})
vi.mock("@/lib/auth", () => ({ getContributor: async () => null }))
vi.mock("@/lib/publicJudgments", () => ({
  publicJudgmentHistory: async (id: string, targetType: string) => ({ judgments: [], judgmentHistory: [], ruledAt: null, target: `${targetType}:${id}` }),
}))
vi.mock("@/lib/nextSeqDials", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/nextSeqDials")>()
  const { LEGACY_PROTOCOL_V2_RULESET_HASH } = await import("@/core/ruleset-policy")
  return { ...real, amendment17InForce: (state: never) => h.inForce && real.amendment17InForce(state, new Set([LEGACY_PROTOCOL_V2_RULESET_HASH])) }
})

const CANON = JSON.parse(readFileSync(join(process.cwd(), "src/lib/a17-canon.json"), "utf8"))

let ids: Record<string, string>
let shellName: string
beforeAll(() => {
  const made = a17SurfacesWorld()
  ids = made.ids
  // A canonical label act, as the genesis imported them (the core files none), and an accepted alias in Latin, beside the
  // world's own acts: the readers serve both from the fold and their rows.
  const state = structuredClone(made.state) as CoreState
  const tables = made.world.rows()
  const shell = state.acts[ids.shell]
  shellName = (tables.entry as Row[]).find(row => row.id === ids.shell)!.canonicalName as string
  const at = new Date(Date.parse(state.ts))
  const norm = nameNorm(state)
  const add = (id: string, text: string, lang: string, kind: "CANONICAL" | "ALIAS") => {
    const act: ActState = { id, kind: "LABEL", authorFp: shell.authorFp, status: "ACCEPTED", filedSeq: 0, contentHash: "", entryId: ids.shell, nameNorm: norm(text) }
    if (kind === "CANONICAL") act.canonical = true
    state.acts[id] = act
    state.names[norm(text)] = [...(state.names[norm(text)] ?? []), id]
    ;(tables.label as Row[]).push({ id, entryId: ids.shell, text, textNorm: norm(text), lang, kind, sense: null, status: "ACCEPTED", contentHash: null, createdAt: at })
  }
  add("label-canonical", "the-shell", "en", "CANONICAL")
  add("label-latin", "testa", "la", "ALIAS")
  for (const row of tables.label as Row[]) row.textNorm ??= state.acts[row.id as string].nameNorm
  h.state = state
  h.events = made.world.sim.events
  h.tables = tables
  vi.useFakeTimers({ now: new Date(Date.parse(state.ts) + 60_000), toFake: ["Date"] })
})
afterAll(() => { vi.useRealTimers() })
beforeEach(() => { h.inForce = true })

const req = (path: string) => new NextRequest(`http://systema.test${path}`)
const json = async (response: Promise<Response>) => {
  const r = await response
  expect(r.status).toBe(200)
  return r.json()
}
/** Every lang each reader serves for the shell's names, keyed by the name. */
async function served() {
  const labels = await import("../labels/route")
  const word = await import("../word/[word]/route")
  const names = await import("../names/route")
  const act = await import("../act/[id]/route")
  const byEntry = await json(labels.GET(req(`/api/labels?entryId=${ids.shell}`)))
  const byText = async (text: string) => (await json(labels.GET(req(`/api/labels?text=${text}`)))).holders[0].lang
  const facet = async (text: string) => (await json(word.GET(req(`/api/word/${text}`), { params: Promise.resolve({ word: text }) }))).facets[0].lang
  const index = await json(names.GET(req("/api/names")))
  const resolved = async (text: string) => (await json(names.GET(req(`/api/names?resolve=${text}`)))).resolution.lang
  const actLang = async (id: string) => (await json(act.GET(req(`/api/act/${id}`), { params: Promise.resolve({ id }) }))).lang
  return {
    labelsByEntry: Object.fromEntries((byEntry.labels as Array<{ text: string; lang: string | null }>).map(l => [l.text, l.lang])),
    labelsByText: { [shellName]: await byText(shellName), "the-shell": await byText("the-shell"), testa: await byText("testa") },
    word: { [shellName]: await facet(shellName), "the-shell": await facet("the-shell"), testa: await facet("testa") },
    names: Object.fromEntries((index.names as Array<{ id: string; name: string; lang: string | null }>).filter(n => n.id === ids.shell).map(n => [n.name, n.lang])),
    resolve: { [shellName]: await resolved(shellName), testa: await resolved("testa") },
    act: { "the-shell": await actLang("label-canonical"), testa: await actLang("label-latin") },
  }
}

describe("the canonical name's tongue on the readers (Part M; decision 37)", () => {
  it("is served as null with the amendment in force, the key kept, and a filed label keeps its own", async () => {
    const got = await served()
    expect(got.labelsByEntry).toEqual({ [shellName]: null, "the-shell": null, testa: "la" })
    expect(got.labelsByText).toEqual({ [shellName]: null, "the-shell": null, testa: "la" })
    expect(got.word).toEqual({ [shellName]: null, "the-shell": null, testa: "la" })
    expect(got.names).toEqual({ [shellName]: null, testa: "la" })
    expect(got.resolve).toEqual({ [shellName]: null, testa: "la" })
    expect(got.act).toEqual({ "the-shell": null, testa: "la" })
  })
  it("is release 50's \"en\" with the amendment not in force", async () => {
    h.inForce = false
    const got = await served()
    expect(got.labelsByEntry).toEqual({ [shellName]: "en", "the-shell": "en", testa: "la" })
    expect(got.labelsByText).toEqual({ [shellName]: "en", "the-shell": "en", testa: "la" })
    expect(got.word).toEqual({ [shellName]: "en", "the-shell": "en", testa: "la" })
    expect(got.names).toEqual({ [shellName]: "en", testa: "la" })
    expect(got.resolve).toEqual({ [shellName]: "en", testa: "la" })
    expect(got.act).toEqual({ "the-shell": "en", testa: "la" })
  })
})

describe("orient's label and flag moves, and the contract's lang fields (Part M items 3 to 5)", () => {
  const moves = async () => {
    const { GET } = await import("../orient/route")
    const body = await json(GET(req("/api/orient")))
    return Object.fromEntries((body.moves as Array<{ id: string }>).map(m => [m.id, m])) as Record<string, Record<string, string>>
  }
  const contract = async () => {
    const { GET } = await import("../schema/route")
    return json(GET())
  }

  it("with the amendment in force: lang required, Law 39's tongue and refused codes, a label flagged like any act", async () => {
    const m = await moves()
    expect(m.file_label.call).toBe("POST /api/labels { entryId, text, lang, sense?, distinction? }")
    expect(m.file_label.law.endsWith(` ${CANON.labels.rule.text} ${CANON.labels.refusedCodes.text}`)).toBe(true)
    expect(m.flag_incoherent.law).toMatch(/^Use only for a still-PROVISIONAL entry, definition, edge or label that is malformed/)
    expect(m.flag_incoherent.law.endsWith(` ${CANON.labels.flagDraft.text}`)).toBe(true)
    const schema = await contract()
    expect(schema.entities.Label.fields.lang).toBe(`string — ${CANON.labels.field.text}. ${CANON.labels.canonicalName.text} So ${CANON.labels.canonicalNameServed.text}.`)
    expect(schema.entities.WordFacet.fields.lang).toContain("null for the canonical name")
  })
  it("with it not in force: release 50's moves and fields", async () => {
    h.inForce = false
    const m = await moves()
    expect(m.file_label.call).toBe("POST /api/labels { entryId, text, lang?, sense?, distinction? }")
    expect(m.file_label.law).toMatch(/There is one verdict and one market\.$/)
    expect(m.flag_incoherent.law).toMatch(/^Use only for a still-PROVISIONAL entry, definition, or edge that is malformed/)
    expect(m.flag_incoherent.law).not.toContain("label")
    const schema = await contract()
    expect(schema.entities.Label.fields.lang).toBe("string — BCP-47 language code, default en")
    expect(schema.entities.WordFacet.fields.lang).toBe("string — the language carried by the Label act")
  })
})
