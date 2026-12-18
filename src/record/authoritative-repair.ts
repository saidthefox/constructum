import { createHash } from "node:crypto"
import { canonical } from "../core/canonical"
import {
  AUTHORITATIVE_GENESIS_IMMUTABLE,
  AUTHORITATIVE_PARITY_SPECS,
  pairedComparedFields,
  type AuthoritativeProjectionName,
  type AuthoritativeProjectionRows,
  type ProjectionRow,
} from "./authoritative-projection"
import type { ProjectionCommitmentSource } from "./projection-commitment"

/**
 * Stopped-cut repair of record-owned projection columns that the pre-release projector left stale
 * or never wrote. It plans from the same fold-vs-row pairing as the shadow diff and writes only
 * values the record determines: scalar columns directly, and prose/JSON columns from the exact
 * source behind the expected commitment. Anything outside the explicit allowlist below, and every
 * live row the record does not back, is reported as blocked rather than guessed at or deleted.
 */

type Cast = "timestamp" | "bigint" | "int" | "float" | "boolean" | "text" | "jsonb"

interface FieldRule {
  column: string
  cast: Cast
  /** The value is a commitment; write the recorded source instead. */
  source?: ProjectionCommitmentSource["type"]
}

const FIELDS: Record<string, FieldRule> = {
  createdAt: { column: "created_at", cast: "timestamp" },
  releasedAt: { column: "released_at", cast: "timestamp" },
  heldBase: { column: "held_base", cast: "bigint" },
  authorFp: { column: "author_fp", cast: "text" },
  released: { column: "released", cast: "boolean" },
  contentHash: { column: "content_hash", cast: "text" },
  version: { column: "version", cast: "int" },
  successorId: { column: "successor_id", cast: "text" },
  weight: { column: "weight", cast: "float" },
  provenanceCommitment: { column: "provenance", cast: "jsonb", source: "json" },
  reasoningCommitment: { column: "reasoning", cast: "text", source: "text" },
  status: { column: "status", cast: "text" },
  authorUserId: { column: "author_user_id", cast: "text" },
  authorAgentId: { column: "author_agent_id", cast: "text" },
  authorFingerprint: { column: "author_fingerprint", cast: "text" },
  humanResets: { column: "human_resets", cast: "int" },
}

interface FamilyRule {
  table: string
  fields: readonly string[]
  /** Live-row fields and their SQL columns that identify exactly one row. */
  locator: readonly (readonly [field: string, column: string, cast: Cast])[]
  insert?: (expected: ProjectionRow, sources: ReadonlyMap<string, ProjectionCommitmentSource>) => Record<string, SqlValue> | string
}

// No correction entry, here or among the deferred, on purpose: the projector writes every column of that table from the
// record from its first row, so a difference is a projector defect to investigate, and the plan reports it blocked.
export const REPAIRABLE_FAMILIES: Partial<Record<AuthoritativeProjectionName, FamilyRule>> = {
  entry: { table: `"Entry"`, fields: ["contentHash", "createdAt"], locator: [["id", "id", "text"]] },
  definition: {
    table: `"Definition"`,
    fields: ["version", "provenanceCommitment", "contentHash", "createdAt"],
    locator: [["id", "id", "text"]],
  },
  edge: { table: `"Edge"`, fields: ["provenanceCommitment", "contentHash", "createdAt"], locator: [["id", "id", "text"]] },
  label: { table: "label", fields: ["contentHash", "createdAt"], locator: [["id", "id", "text"]] },
  challenge: {
    table: `"Challenge"`,
    fields: ["contentHash", "successorId", "humanResets", "createdAt", "authorUserId", "authorAgentId", "authorFingerprint"],
    locator: [["id", "id", "text"]],
  },
  holdback: {
    table: "holdback",
    fields: ["heldBase", "authorFp", "released", "createdAt", "releasedAt"],
    locator: [["targetType", "target_type", "text"], ["targetId", "target_id", "text"]],
    insert: expected => ({
      id: { value: deterministicId("hb", ["holdback", expected.targetType, expected.targetId]), cast: "text" },
      target_type: { value: expected.targetType, cast: "text" },
      target_id: { value: expected.targetId, cast: "text" },
      held_base: { value: expected.heldBase, cast: "bigint" },
      author_fp: { value: expected.authorFp, cast: "text" },
      released: { value: expected.released, cast: "boolean" },
      created_at: { value: expected.createdAt, cast: "timestamp" },
      released_at: { value: expected.releasedAt ?? null, cast: "timestamp" },
    }),
  },
  coherenceFlag: {
    table: "coherence_flag",
    fields: ["weight", "reasoningCommitment", "status", "createdAt"],
    locator: [["targetType", "target_type", "text"], ["targetId", "target_id", "text"], ["agentId", "agent_id", "text"], ["userId", "user_id", "text"]],
  },
  contribution: {
    table: `"Contribution"`,
    fields: ["contentHash", "provenanceCommitment", "createdAt"],
    locator: [
      ["actType", "act_type", "text"], ["actId", "act_id", "text"], ["authorFingerprint", "author_fingerprint", "text"],
      ["authorAgentId", "author_agent_id", "text"], ["authorUserId", "author_user_id", "text"],
      ["createdAt", "created_at", "timestamp"], ["contentHash", "content_hash", "text"],
    ],
    insert: (expected, sources) => {
      const provenance = sources.get(String(expected.provenanceCommitment))
      if (!provenance || provenance.type !== "json") return "contribution provenance source is unavailable"
      return {
        id: { value: deterministicId("ct", ["contribution", expected.actType, expected.actId, expected.authorFingerprint, expected.createdAt]), cast: "text" },
        act_type: { value: expected.actType, cast: "text", enumType: `"ActType"` },
        act_id: { value: expected.actId, cast: "text" },
        provenance: { value: JSON.stringify(provenance.json), cast: "jsonb" },
        content_hash: { value: expected.contentHash ?? null, cast: "text" },
        created_at: { value: expected.createdAt, cast: "timestamp" },
        author_user_id: { value: expected.authorUserId ?? null, cast: "text" },
        author_agent_id: { value: expected.authorAgentId ?? null, cast: "text" },
        author_fingerprint: { value: expected.authorFingerprint ?? null, cast: "text" },
      }
    },
  },
  judgeVote: {
    table: "judge_vote",
    fields: ["createdAt"],
    locator: [["targetType", "target_type", "text"], ["targetId", "target_id", "text"], ["agentId", "agent_id", "text"], ["userId", "user_id", "text"]],
  },
  stake: {
    table: "stake",
    fields: ["createdAt"],
    locator: [
      ["targetType", "target_type", "text"], ["targetId", "target_id", "text"], ["actor", "fingerprint", "text"],
      ["side", "side", "text"], ["amount", "amount", "text"], ["createdAt", "created_at", "timestamp"],
    ],
  },
  lineage: { table: "lineage", fields: ["createdAt"], locator: [["id", "id", "text"]] },
  agent: { table: `"Agent"`, fields: ["createdAt"], locator: [["id", "id", "text"]] },
}

/** Families with their own dedicated stopped-cut ceremony. */
export const DEFERRED_FAMILIES: Partial<Record<AuthoritativeProjectionName, string>> = {
  judgeVoteRevision: "repaired by repair:vote-revisions",
}

export interface SqlValue {
  value: unknown
  cast: Cast
  enumType?: string
}

export interface RepairUpdate {
  family: AuthoritativeProjectionName
  key: string
  where: Record<string, SqlValue>
  set: Record<string, SqlValue>
  fields: string[]
}

export interface RepairInsert {
  family: AuthoritativeProjectionName
  key: string
  values: Record<string, SqlValue>
}

export interface RepairDelete {
  family: AuthoritativeProjectionName
  key: string
  where: Record<string, SqlValue>
  reason: string
}

export interface RepairBlocked {
  family: AuthoritativeProjectionName
  key: string
  reason: string
}

export interface AuthoritativeRepairPlan {
  schema: "systema.authoritative-projection-repair-plan.v2"
  updates: RepairUpdate[]
  inserts: RepairInsert[]
  deletes: RepairDelete[]
  blocked: RepairBlocked[]
  deferred: Record<string, { liveRows: number; expectedRows: number; reason: string }>
  counts: Record<string, number>
  digest: string
}

function deterministicId(prefix: string, parts: unknown[]): string {
  return `${prefix}_${createHash("sha256").update(canonical(parts)).digest("hex").slice(0, 24)}`
}

const tuple = (row: ProjectionRow, fields: readonly string[]): string =>
  JSON.stringify(fields.map(field => {
    const value = row[field]
    return value === undefined ? ["undefined"] : value === null ? ["null"] : [typeof value, value]
  }))


const differing = (live: ProjectionRow, expected: ProjectionRow, fields: readonly string[]): string[] =>
  fields.filter(field => tuple(live, [field]) !== tuple(expected, [field]))

const createdAtOrder = (a: ProjectionRow, b: ProjectionRow): number =>
  String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")) || tuple(a, Object.keys(a).sort()).localeCompare(tuple(b, Object.keys(b).sort()))

function bump(counts: Record<string, number>, key: string, by = 1): void {
  counts[key] = (counts[key] ?? 0) + by
}

/**
 * Pair live and expected rows exactly as the shadow diff does (natural-key groups, exact matches
 * first, then remaining rows in created order) and turn every remaining difference into an explicit
 * action. The plan is deterministic, so an operator reviews its digest before applying it.
 */
export interface AuthoritativeRepairOptions {
  /**
   * Keeper decision 2026-09-15: event-era `VOTE` contributions that no fact backs were written by
   * the pre-flip app beside dual-written vote changes. Their prose lives in the recorded
   * `VOTE_CAST`, and the record's form of a vote change is the judgment-revision history, so the
   * reviewed plan deletes them. Every other unbacked row stays blocked.
   */
  deleteUnbackedVoteContributions?: boolean
}

export function planAuthoritativeRepair(
  live: AuthoritativeProjectionRows,
  expected: AuthoritativeProjectionRows,
  sources: ReadonlyMap<string, ProjectionCommitmentSource>,
  genesisTs: Date,
  options: AuthoritativeRepairOptions = {},
): AuthoritativeRepairPlan {
  if (!Number.isFinite(genesisTs.getTime())) throw new Error("authoritative repair genesis time is invalid")
  const updates: RepairUpdate[] = []
  const inserts: RepairInsert[] = []
  const deletes: RepairDelete[] = []
  const blocked: RepairBlocked[] = []
  const deferred: AuthoritativeRepairPlan["deferred"] = {}
  const counts: Record<string, number> = {}

  for (const name of Object.keys(AUTHORITATIVE_PARITY_SPECS) as AuthoritativeProjectionName[]) {
    const spec = AUTHORITATIVE_PARITY_SPECS[name]
    const groups = (rows: ProjectionRow[]) => {
      const map = new Map<string, ProjectionRow[]>()
      for (const row of rows) map.set(tuple(row, spec.naturalKey), [...(map.get(tuple(row, spec.naturalKey)) ?? []), row])
      return map
    }
    const liveGroups = groups(live[name])
    const expectedGroups = groups(expected[name])
    const keys = [...new Set([...liveGroups.keys(), ...expectedGroups.keys()])].sort()
    if (DEFERRED_FAMILIES[name]) {
      let differs = false
      for (const key of keys) {
        const a = (liveGroups.get(key) ?? []).map(row => tuple(row, spec.compared)).sort()
        const b = (expectedGroups.get(key) ?? []).map(row => tuple(row, spec.compared)).sort()
        if (JSON.stringify(a) !== JSON.stringify(b)) { differs = true; break }
      }
      if (differs) {
        deferred[name] = { liveRows: live[name].length, expectedRows: expected[name].length, reason: DEFERRED_FAMILIES[name]! }
      }
      continue
    }
    const rule = REPAIRABLE_FAMILIES[name]

    for (const key of keys) {
      const observed = [...(liveGroups.get(key) ?? [])].sort(createdAtOrder)
      const required = [...(expectedGroups.get(key) ?? [])]
      const ordered = [
        ...required.filter(row => row._snapshot !== true),
        ...required.filter(row => row._snapshot === true),
      ].sort((a, b) => Number(a._snapshot === true) - Number(b._snapshot === true) || createdAtOrder(a, b))
      const unmatched: ProjectionRow[] = []
      for (const row of ordered) {
        const index = observed.findIndex(candidate => differing(candidate, row, pairedComparedFields(name, candidate, row, genesisTs)).length === 0)
        if (index >= 0) observed.splice(index, 1)
        else unmatched.push(row)
      }
      for (const row of unmatched) {
        const liveRow = observed.shift()
        if (!liveRow) {
          if (!rule?.insert) {
            blocked.push({ family: name, key, reason: "record-backed row is absent and this family has no reviewed insert" })
            bump(counts, `${name}.blocked.missing`)
            continue
          }
          const values = rule.insert(row, sources)
          if (typeof values === "string") {
            blocked.push({ family: name, key, reason: values })
            bump(counts, `${name}.blocked.missing`)
            continue
          }
          inserts.push({ family: name, key, values })
          bump(counts, `${name}.insert`)
          continue
        }
        const fields = differing(liveRow, row, pairedComparedFields(name, liveRow, row, genesisTs))
        // Genesis-era history is sealed evidence the record cannot re-derive: lifecycle columns of
        // a pre-genesis row may follow the fold, but its immutable bytes are never rewritten.
        const sealed = typeof liveRow.createdAt === "string" && new Date(liveRow.createdAt) < genesisTs
          ? fields.filter(field => AUTHORITATIVE_GENESIS_IMMUTABLE[name].includes(field))
          : []
        if (sealed.length) {
          blocked.push({ family: name, key, reason: `pre-genesis immutable column difference: ${sealed.join(", ")}` })
          bump(counts, `${name}.blocked.genesis`)
          continue
        }
        const unsupported = fields.filter(field => !rule?.fields.includes(field))
        if (!rule || unsupported.length) {
          blocked.push({ family: name, key, reason: `unreviewed column difference: ${(unsupported.length ? unsupported : fields).join(", ")}` })
          bump(counts, `${name}.blocked.columns`)
          continue
        }
        const set: Record<string, SqlValue> = {}
        let refusal: string | null = null
        for (const field of fields) {
          const fieldRule = FIELDS[field]
          if (fieldRule.source) {
            const source = sources.get(String(row[field]))
            if (!source || source.type !== fieldRule.source || source.field !== fieldRule.column) {
              refusal = `${field} source is unavailable`
              break
            }
            set[fieldRule.column] = {
              value: source.type === "json" ? (source.value === null ? null : JSON.stringify(source.json)) : source.value,
              cast: fieldRule.cast,
            }
          } else {
            set[fieldRule.column] = { value: row[field] ?? null, cast: fieldRule.cast }
          }
          bump(counts, `${name}.update.${field}`)
        }
        if (refusal) {
          blocked.push({ family: name, key, reason: refusal })
          bump(counts, `${name}.blocked.source`)
          continue
        }
        const where: Record<string, SqlValue> = {}
        for (const [field, column, cast] of rule.locator) where[column] = { value: liveRow[field] ?? null, cast }
        updates.push({ family: name, key, where, set, fields })
      }
      for (const liveRow of observed) {
        if (name === "contribution" && options.deleteUnbackedVoteContributions && rule &&
            liveRow.actType === "VOTE" && typeof liveRow.createdAt === "string" &&
            new Date(liveRow.createdAt) >= genesisTs) {
          const where: Record<string, SqlValue> = {}
          for (const [field, column, cast] of rule.locator) where[column] = { value: liveRow[field] ?? null, cast }
          deletes.push({ family: name, key, where, reason: "event-era VOTE contribution not backed by the record" })
          bump(counts, `${name}.delete.unbackedVote`)
          continue
        }
        blocked.push({ family: name, key, reason: "live row is not backed by the record at this cut" })
        bump(counts, `${name}.blocked.unbacked`)
      }
    }
  }

  const body = { schema: "systema.authoritative-projection-repair-plan.v2" as const, updates, inserts, deletes, blocked, deferred, counts }
  return { ...body, digest: createHash("sha256").update(canonical(body)).digest("hex") }
}

const castSql = (placeholder: string, value: SqlValue): string => {
  switch (value.cast) {
    case "timestamp": return `(${placeholder}::timestamptz AT TIME ZONE 'UTC')`
    case "bigint": return `${placeholder}::bigint`
    case "int": return `${placeholder}::int`
    case "float": return `${placeholder}::double precision`
    case "boolean": return `${placeholder}::boolean`
    case "jsonb": return `${placeholder}::jsonb`
    case "text": return value.enumType ? `${placeholder}::text::${value.enumType}` : `${placeholder}::text`
  }
}

const paramValue = (value: SqlValue): unknown =>
  value.value === null || value.value === undefined ? null
    : value.cast === "boolean" ? Boolean(value.value)
      : String(value.value)

export interface SqlExecutor {
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>
}

/** Apply a reviewed plan. Every statement must affect exactly one row, or the whole transaction fails. */
export async function applyAuthoritativeRepair(tx: SqlExecutor, plan: AuthoritativeRepairPlan): Promise<void> {
  // Definition versions are unique per entry, so corrected versions may swap between rows. Park
  // every changing version at a distinct temporary value before writing any final version.
  let parked = 0
  for (const update of plan.updates) {
    if (update.family !== "definition" || !update.set.version) continue
    parked++
    const affected = await tx.$executeRawUnsafe(
      `UPDATE "Definition" SET "version" = $1::int WHERE "id"::text = $2::text`,
      String(-1_000_000 - parked), String(update.where.id.value),
    )
    if (affected !== 1) throw new Error(`definition version parking for ${update.key} affected ${affected} rows`)
  }
  for (const update of plan.updates) {
    const table = REPAIRABLE_FAMILIES[update.family]?.table
    if (!table) throw new Error(`no repair table for ${update.family}`)
    const params: unknown[] = []
    const next = (value: SqlValue) => { params.push(paramValue(value)); return castSql(`$${params.length}`, value) }
    const assignments = Object.entries(update.set).map(([column, value]) => `"${column}" = ${next(value)}`)
    const conditions = Object.entries(update.where).map(([column, value]) =>
      value.value === null || value.value === undefined
        ? `"${column}" IS NULL`
        : value.cast === "text" ? `"${column}"::text = ${next({ ...value, enumType: undefined })}` : `"${column}" = ${next(value)}`)
    const affected = await tx.$executeRawUnsafe(`UPDATE ${table} SET ${assignments.join(", ")} WHERE ${conditions.join(" AND ")}`, ...params)
    if (affected !== 1) throw new Error(`${update.family} update for ${update.key} affected ${affected} rows; expected exactly one`)
  }
  for (const insert of plan.inserts) {
    const table = REPAIRABLE_FAMILIES[insert.family]?.table
    if (!table) throw new Error(`no repair table for ${insert.family}`)
    const columns = Object.keys(insert.values)
    const params: unknown[] = []
    const placeholders = columns.map(column => {
      params.push(paramValue(insert.values[column]))
      return castSql(`$${params.length}`, insert.values[column])
    })
    const affected = await tx.$executeRawUnsafe(
      `INSERT INTO ${table} (${columns.map(column => `"${column}"`).join(", ")}) VALUES (${placeholders.join(", ")})`,
      ...params,
    )
    if (affected !== 1) throw new Error(`${insert.family} insert for ${insert.key} affected ${affected} rows`)
  }
  for (const removal of plan.deletes) {
    const table = REPAIRABLE_FAMILIES[removal.family]?.table
    if (!table) throw new Error(`no repair table for ${removal.family}`)
    const params: unknown[] = []
    const conditions = Object.entries(removal.where).map(([column, value]) => {
      if (value.value === null || value.value === undefined) return `"${column}" IS NULL`
      params.push(paramValue(value))
      return value.cast === "text"
        ? `"${column}"::text = ${castSql(`$${params.length}`, { ...value, enumType: undefined })}`
        : `"${column}" = ${castSql(`$${params.length}`, value)}`
    })
    const affected = await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE ${conditions.join(" AND ")}`, ...params)
    if (affected !== 1) throw new Error(`${removal.family} delete for ${removal.key} affected ${affected} rows; expected exactly one`)
  }
}
