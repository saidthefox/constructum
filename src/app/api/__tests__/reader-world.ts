import { LogSim } from "@/core/sequencer"
import type { Candidate, CoreState } from "@/core/types"
import { publicActStatus } from "@/lib/publicFold"

/**
 * A recorded world and a stand-in projection for the reader routes' tests.
 *
 * The fold is a real one (LogSim, event by event); the rows a reader asks PostgreSQL for are written beside it from the
 * same filings, and served by a small Prisma stand-in that understands the queries the readers make (equality, `in`,
 * `not`, `OR`, `select`, `include` with the relations they follow, `orderBy`, `take`). Every call is logged with its
 * arguments, so a test can say which queries a reader made, not only what it answered.
 *
 * Self-contained on purpose: it imports nothing the release 50 tree lacks, so the parity test that uses it can be run
 * against release 50 itself to make its snapshot (readers-release50.test.ts).
 */

export type Row = Record<string, unknown>
export type Tables = Record<string, Row[]>

type Relation = { model: string; key: string; one?: boolean }
const RELATIONS: Record<string, Record<string, Relation>> = {
  entry: {
    definitions: { model: "definition", key: "entryId" },
    edgesFrom: { model: "edge", key: "fromEntryId" },
    edgesTo: { model: "edge", key: "toEntryId" },
    labels: { model: "label", key: "entryId" },
  },
  definition: { entry: { model: "entry", key: "entryId", one: true } },
  edge: { from: { model: "entry", key: "fromEntryId", one: true }, to: { model: "entry", key: "toEntryId", one: true } },
  label: { entry: { model: "entry", key: "entryId", one: true } },
  contribution: { author: { model: "user", key: "authorUserId", one: true }, agent: { model: "agent", key: "authorAgentId", one: true } },
}

type Args = {
  where?: Row; select?: Row; include?: Row; orderBy?: Row | Row[]; take?: number
  _sum?: Row
}

const isPlain = (v: unknown): v is Row => v !== null && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v)
const same = (a: unknown, b: unknown) => a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b
const OPERATORS = ["in", "notIn", "not", "gt", "gte", "lt", "lte", "equals"]

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === "OR") return (v as Row[]).some(w => matches(row, w))
    if (k === "AND") return (v as Row[]).every(w => matches(row, w))
    if (v === undefined) return true
    if (isPlain(v)) {
      const keys = Object.keys(v)
      if (!keys.every(op => OPERATORS.includes(op))) throw new Error(`fake prisma: unsupported filter on ${k}: ${JSON.stringify(v)}`)
      const x = row[k]
      return keys.every(op => {
        const want = v[op]
        if (op === "in") return (want as unknown[]).some(w => same(x, w))
        if (op === "notIn") return !(want as unknown[]).some(w => same(x, w))
        if (op === "not") return !same(x, want)
        if (op === "equals") return same(x, want)
        const a = x instanceof Date ? x.getTime() : (x as number)
        const b = want instanceof Date ? want.getTime() : (want as number)
        return op === "gt" ? a > b : op === "gte" ? a >= b : op === "lt" ? a < b : a <= b
      })
    }
    return same(row[k], v)
  })
}

function ordered(rows: Row[], orderBy: Row | Row[] | undefined): Row[] {
  const keys = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []).flatMap(o => Object.entries(o))
  if (!keys.length) return rows
  return [...rows].sort((a, b) => {
    for (const [k, dir] of keys) {
      const x = a[k] instanceof Date ? (a[k] as Date).getTime() : a[k] as number | string
      const y = b[k] instanceof Date ? (b[k] as Date).getTime() : b[k] as number | string
      if (x === y) continue
      return (x < y ? -1 : 1) * (dir === "desc" ? -1 : 1)
    }
    return 0
  })
}

export function fakePrisma(tables: Tables, log: string[]) {
  const rowsOf = (model: string) => tables[model] ?? []
  const shape = (model: string, row: Row, args: Args): Row => {
    const related = (name: string, nested: unknown): unknown => {
      const rel = RELATIONS[model]?.[name]
      if (!rel) throw new Error(`fake prisma: no relation ${model}.${name}`)
      const sub = (isPlain(nested) ? nested : {}) as Args
      if (rel.one) {
        const target = rowsOf(rel.model).find(r => r.id === row[rel.key])
        return target ? shape(rel.model, target, sub) : null
      }
      const children = ordered(rowsOf(rel.model).filter(r => r[rel.key] === row.id && matches(r, sub.where)), sub.orderBy)
      return (sub.take === undefined ? children : children.slice(0, sub.take)).map(r => shape(rel.model, r, sub))
    }
    if (args.select) {
      const out: Row = {}
      for (const [k, v] of Object.entries(args.select)) {
        if (!v) continue
        out[k] = RELATIONS[model]?.[k] ? related(k, v) : row[k] ?? null
      }
      return out
    }
    const out: Row = { ...row }
    for (const [k, v] of Object.entries(args.include ?? {})) if (v) out[k] = related(k, v)
    return out
  }
  const query = (model: string, method: string) => async (args: Args = {}) => {
    log.push(`${model}.${method} ${JSON.stringify(args)}`)
    const hit = ordered(rowsOf(model).filter(r => matches(r, args.where)), args.orderBy)
    const taken = args.take === undefined ? hit : hit.slice(0, args.take)
    if (method === "findUnique" || method === "findFirst") return taken[0] ? shape(model, taken[0], args) : null
    if (method === "findMany") return taken.map(r => shape(model, r, args))
    if (method === "count") return hit.length
    if (method === "aggregate") {
      const sum: Row = {}
      for (const k of Object.keys(args._sum ?? {})) sum[k] = hit.length ? hit.reduce((s, r) => s + Number(r[k] ?? 0), 0) : null
      return { _sum: sum }
    }
    throw new Error(`fake prisma: ${model}.${method} is not served`)
  }
  return new Proxy({}, { get: (_, model: string) => new Proxy({}, { get: (_, method: string) => query(model, method) }) })
}

// ── a recorded world ────────────────────────────────────────────────────────

export const T0 = "2026-10-01T00:00:00.000Z"
export const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }
export const COIN = 100_000_000n
const DAY = 86_400_000
/** Production's dials since Amendment 16 (seq 19,946): payoff v2 and Amendment 16, Amendment 17 absent. */
export const AMENDMENT_16_DIALS = {
  PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0, SOFT_FORFEIT_PERMILLE: 500, REJECTION_DEBIT_MILLI: 1000,
  CHALLENGE_TTL_MS: 7 * DAY, AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24,
}
export const CARVE = "An operating-system kernel is the privileged program that mediates every process's access to the processor, memory and devices; it persists as maintained source and the system-call interface programs are written against."
export const TRAILER_A16 = "[formal: nucleus systematis | substrate: matter | horizon: generations | explicit: yes | epoch: 0.88]"
export const BODY_A16 = `${CARVE}\n${TRAILER_A16}`

const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate => ({ kind, v: 1, actor, payload, sig: "test" })

/**
 * The world: a LogSim with the genesis dials production started from, plus the texts and rows a projection would hold
 * for what was filed. `entry`, `define`, `edge` and `label` file and return the act's id; `rows()` writes the tables.
 */
export function recordedWorld(dials: Record<string, number | string | boolean> = {}) {
  const sim = new LogSim({ ts: T0, keys: KEYS, dials: { A7_ACTIVE: false, CONTEST_AGENTS_OPEN: true, HUMAN_RESET_LIMIT: 1, CHALLENGE_REBASE_ACTIVE: true, ...dials } })
  let nowMs = Date.parse(T0)
  const clock = (plusMs = 0) => { nowMs += 60_000 + plusMs; return new Date(nowMs).toISOString() }
  const created = new Map<string, Date>()
  const texts = new Map<string, Row>()
  const contributions: Row[] = []
  const must = (c: Candidate, plusMs = 0) => {
    const ts = clock(plusMs)
    const r = sim.submit(c, ts)
    if (!r.accepted) throw new Error(`${c.kind}: ${r.reason}`)
    return { ...r, ts }
  }
  const tick = (plusMs = 0) => {
    const r = sim.tick(clock(plusMs))
    if (!r.accepted) throw new Error(`TICK: ${r.reason}`)
  }
  const activate = (id: string, amendmentDials: Record<string, number | string | boolean>) => {
    must(cand("AMENDMENT_RATIFIED", KEYS.governance, { id, docHash: "d".repeat(64), activationSeq: sim.state.seq + 2, dials: amendmentDials }))
    tick()
  }
  let n = 0
  const agents: Row[] = []
  const users: Row[] = []
  const agent = (label: string) => {
    n++
    must(cand("HOUSE_FOUNDED", `fp-h${n}`, { houseId: `h${n}`, label: `house-${n}`, credentialHash: `cred-${n}`, credentialKind: "uniqueness", publicKey: "pk" }))
    must(cand("AGENT_MINTED", `fp-a${n}`, { agentId: `a${n}`, houseId: `h${n}`, label, modelFamily: "test", publicKey: "pk" }))
    agents.push({ id: `a${n}`, label, modelFamily: "test", repRaw: 0, totalSubmitted: 0, totalAccepted: 0, fp: `fp-a${n}` })
    return `fp-a${n}`
  }
  const user = (label: string) => {
    n++
    must(cand("HOUSE_FOUNDED", `fp-uh${n}`, { houseId: `uh${n}`, label: `house-of-${label}`, credentialHash: `cred-u${n}`, credentialKind: "uniqueness", publicKey: "pk" }))
    must(cand("ENTITY_REGISTERED", `fp-u${n}`, { entityType: "user", entityId: `u${n}`, label, publicKey: "pk", houseId: `uh${n}` }))
    users.push({ id: `u${n}`, displayName: label, repRaw: 0, fp: `fp-u${n}` })
    return `fp-u${n}`
  }
  const ownerOf = (fp: string) => {
    const actor = sim.state.actors[fp]
    return actor?.entityType === "agent" ? { authorAgentId: actor.entityId, authorUserId: null } : { authorAgentId: null, authorUserId: actor?.entityId ?? null }
  }
  let acts = 0
  const file = (fp: string, actType: string, payload: Record<string, unknown>, text: Row) => {
    acts++
    const id = `${String(payload.actKind).toLowerCase()}-${acts}`
    const r = must(cand("ACT_FILED", fp, { ...payload, actId: id, contentHash: `ch-${id}` }))
    created.set(id, new Date(r.ts))
    texts.set(id, text)
    contributions.push({ id: `contribution-${id}`, actType, actId: id, ...ownerOf(fp), createdAt: new Date(r.ts) })
    return id
  }
  const entry = (fp: string, name: string, scope: string, extra: Record<string, unknown> = {}) =>
    file(fp, "NEW_ENTRY", { actKind: "ENTRY", name, scope, ...extra }, { canonicalName: name, scopeJustification: scope })
  /** Amendment 17 Part K: an entry filed with its first definition, one filing. Returns the entry's id; the
   *  definition's is `<id>-def`. (Release 50's door refuses it; its snapshot never files one.) */
  const filing = (fp: string, name: string, scope: string, body: string) => {
    acts++
    const id = `entry-${acts}`
    const def = `${id}-def`
    const r = must(cand("ACT_FILED", fp, {
      actKind: "ENTRY", actId: id, contentHash: `ch-${id}`, name, scope, definition: { actId: def, contentHash: `ch-${def}`, body },
    }))
    const filed: Array<[string, string, Row]> = [[id, "NEW_ENTRY", { canonicalName: name, scopeJustification: scope }], [def, "DEFINITION", { entryId: id, body }]]
    for (const [actId, actType, text] of filed) {
      created.set(actId, new Date(r.ts))
      texts.set(actId, text)
      contributions.push({ id: `contribution-${actId}`, actType, actId, ...ownerOf(fp), createdAt: new Date(r.ts) })
    }
    return id
  }
  const define = (fp: string, entryId: string, body: string) =>
    file(fp, "DEFINITION", { actKind: "DEFINITION", entryId, body }, { entryId, body })
  const edge = (fp: string, fromEntryId: string, toEntryId: string, edgeType: string, note: string) =>
    file(fp, "EDGE", { actKind: "EDGE", fromEntryId, toEntryId, edgeType, note }, { fromEntryId, toEntryId, edgeType, note })
  const label = (fp: string, entryId: string, text: string) =>
    file(fp, "LABEL", { actKind: "LABEL", entryId, text, lang: "en" }, { entryId, text, lang: "en" })
  const rule = (targetId: string, ruling: string, targetType?: string) =>
    must(cand("COURT_RULING", KEYS.court, { targetId, ruling, ...(targetType ? { targetType } : {}) }))
  const attest = (fp: string, targetType: string, targetId: string, coins: bigint) =>
    must(cand("STAKE_PLACED", fp, { targetType, targetId, side: "ATTEST", amountBase: (coins * COIN).toString() }))
  const challengeRows = new Map<string, Row>()
  const raidRows = new Map<string, Row>()
  /** A contest: a challenge, or a raid on an act another player attested; returns the screen's id. */
  const contest = (fp: string, payload: Record<string, unknown>) => {
    const before = new Set([...Object.keys(sim.state.challenges), ...Object.keys(sim.state.raids)])
    const r = must(cand("CONTEST_FILED", fp, payload))
    const id = [...Object.keys(sim.state.challenges), ...Object.keys(sim.state.raids)].find(k => !before.has(k))
    if (!id) return null // a raid joined
    if (sim.state.challenges[id]) challengeRows.set(id, { payload, createdAt: new Date(r.ts) })
    else raidRows.set(id, { createdAt: new Date(r.ts) })
    return id
  }

  /** The projection's rows for the world as it stands, as the projector would have written them. */
  const rows = (): Tables => {
    const s = sim.state
    const status = (id: string) => publicActStatus(s.acts[id])
    const resolvedAt = new Map<string, Date>()
    for (const e of sim.events) {
      if (e.kind === "COURT_RULING" && typeof e.payload.targetId === "string") resolvedAt.set(e.payload.targetId, new Date(e.ts))
    }
    const of = (kind: string) => Object.values(s.acts).filter(a => a.kind === kind && texts.has(a.id))
    return {
      entry: of("ENTRY").map(a => ({
        id: a.id, ...texts.get(a.id), status: status(a.id), referent: a.referent ?? "THING", contentHash: a.contentHash, createdAt: created.get(a.id),
      })),
      definition: of("DEFINITION").map(a => ({
        id: a.id, ...texts.get(a.id), version: a.version ?? 1, provenance: {}, status: status(a.id), contentHash: a.contentHash, createdAt: created.get(a.id),
      })),
      edge: of("EDGE").map(a => ({ id: a.id, ...texts.get(a.id), status: status(a.id), contentHash: a.contentHash, createdAt: created.get(a.id) })),
      label: of("LABEL").map(a => ({
        id: a.id, ...texts.get(a.id), kind: "ALIAS", sense: null, status: status(a.id), contentHash: a.contentHash, createdAt: created.get(a.id),
      })),
      challenge: [...challengeRows].map(([id, { payload, createdAt }]) => {
        const c = s.challenges[id]
        const p = payload as Record<string, unknown>
        return {
          id, targetType: c.targetType, targetId: c.targetId, challengeType: p.defect ?? "OUT_OF_SCOPE", reasoning: p.reasoning,
          proposedReplacement: null, mode: c.mode, replacementSpec: c.replacementSpec ?? null, successorId: c.successorId ?? null,
          provenance: {}, status: c.status, resolution: null, contentHash: null, createdAt,
          resolvedAt: c.status === "PENDING" ? null : resolvedAt.get(id) ?? null, humanResets: 0, parkedAt: null,
          ...ownerOf(c.authorFp), authorFingerprint: c.authorFp,
        }
      }),
      raid: [...raidRows].map(([id, { createdAt }]) => {
        const r = s.raids[id]
        return { id, targetType: r.targetType, targetId: r.targetId, status: r.status, openedByFp: r.openedByFp, createdAt, humanResets: 0, parkedAt: null }
      }),
      contribution: contributions,
      judgeVote: [],
      agent: agents.map(({ fp: _fp, ...a }) => a),
      user: users.map(({ fp: _fp, ...u }) => u),
      chainKey: [...agents.map(a => ({ fingerprint: a.fp, ownerType: "agent", ownerId: a.id })), ...users.map(u => ({ fingerprint: u.fp, ownerType: "user", ownerId: u.id }))],
      apiKey: [],
    }
  }
  return { sim, must, tick, activate, agent, user, entry, filing, define, edge, label, rule, attest, contest, rows, clock }
}

export type ReaderWorld = ReturnType<typeof recordedWorld>

/** A world with every kind of record a reader shows and no correction: the dials production had before Amendment 17. */
export function release50World(): { world: ReaderWorld; ids: Record<string, string>; state: CoreState } {
  const w = recordedWorld()
  w.activate("amendment-16", AMENDMENT_16_DIALS)
  const author = w.agent("Author")
  const backer = w.agent("Backer")
  const contester = w.user("Contester")
  // standing for the contester and the backer: accepted filings pay coins
  for (let i = 0; i < 20; i++) {
    const own = w.entry(contester, `contester-construct-${i}`, "made by people to persist")
    w.rule(own, "ACCEPTED")
  }
  for (let i = 0; i < 6; i++) {
    const theirs = w.entry(backer, `backer-construct-${i}`, "made by people to persist")
    w.rule(theirs, "ACCEPTED")
  }
  const kernel = w.entry(author, "operating-system-kernel", "People made the kernel so programs share one machine; its maintainers keep it.", { referent: "CONCEPT" })
  w.rule(kernel, "ACCEPTED")
  const kernelDef = w.define(author, kernel, BODY_A16)
  w.rule(kernelDef, "ACCEPTED")
  const shell = w.entry(author, "unix-shell", "A command interpreter people wrote and still maintain.")
  w.rule(shell, "ACCEPTED")
  const shellDef = w.define(author, shell, BODY_A16.replace("privileged program", "program people type commands into"))
  w.rule(shellDef, "ACCEPTED")
  const pipe = w.edge(author, shell, kernel, "DEPENDS_ON", "remove the kernel and the shell stops operating")
  w.rule(pipe, "ACCEPTED")
  const alias = w.label(author, shell, "command-shell")
  // a label is the quorum's to judge, never the court's: it stays provisional here
  // attested by another player, and raided
  w.attest(backer, "ENTRY", kernel, 2n)
  const raid = w.contest(contester, { targetType: "ENTRY", targetId: kernel, defect: "OUT_OF_SCOPE", reasoning: "scope: not made", coinsBase: COIN.toString() })!
  // a live challenge on a definition, and one on an entry
  const replace = w.contest(contester, {
    targetType: "DEFINITION", targetId: shellDef, defect: "PARAMETER_GAP", reasoning: "carving: no persistence", mode: "REPLACE",
    replacementSpec: { body: BODY_A16.replace("privileged program", "interactive program") },
  })!
  const doomed = w.entry(author, "doomed-construct", "made")
  w.rule(doomed, "ACCEPTED")
  const strike = w.contest(contester, { targetType: "ENTRY", targetId: doomed, defect: "OUT_OF_SCOPE", reasoning: "scope: natural", mode: "STRIKE" })!
  // a concluded challenge: upheld and struck; another dismissed
  const gone = w.entry(author, "gone-construct", "made")
  w.rule(gone, "ACCEPTED")
  const upheld = w.contest(contester, { targetType: "ENTRY", targetId: gone, defect: "OUT_OF_SCOPE", reasoning: "scope: natural", mode: "STRIKE" })!
  w.rule(upheld, "ACCEPTED", "CHALLENGE")
  const dismissed = w.contest(contester, { targetType: "EDGE", targetId: pipe, defect: "MISCLASSIFICATION", reasoning: "edge direction: reversed", mode: "STRIKE" })!
  w.rule(dismissed, "REJECTED", "CHALLENGE")
  // the judge queue: a provisional entry with its definition
  const fresh = w.entry(author, "fresh-construct", "A thing people made last week.")
  const freshDef = w.define(author, fresh, BODY_A16.replace("privileged program", "new program"))
  return {
    world: w, state: w.sim.state,
    ids: { author, backer, contester, kernel, kernelDef, shell, shellDef, pipe, alias, raid, replace, doomed, strike, gone, upheld, dismissed, fresh, freshDef },
  }
}
