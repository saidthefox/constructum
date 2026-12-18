import { createHash } from "node:crypto"

export interface RetainedStateColumn {
  name: string
  type: string
  collation: string | null
}

export interface RetainedStateTable {
  schema: "public"
  name: string
  columns: RetainedStateColumn[]
}

export interface RetainedStateSequence {
  schema: "public"
  name: string
  type: string
  start: string
  increment: string
  minimum: string
  maximum: string
  cache: string
  cycle: boolean
}

/**
 * Signed inventory and digest of every pre-migration application table, column, row, and
 * sequence. `_prisma_migrations` is deliberately excluded because deploying the reviewed
 * migration set must append to it; its executable bytes are bound by the release manifest.
 */
export interface RetainedStateBinding {
  format: "systema.retained-state.v1"
  sha256: string
  tables: RetainedStateTable[]
  sequences: RetainedStateSequence[]
}

export interface RetainedStateClient {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>
}

export interface RetainedStateAudit {
  clean: boolean
  code: "RETAINED_STATE_READY" | "RETAINED_STATE_INVALID"
  errors: string[]
  evidence: {
    expectedSha256: string
    actualSha256?: string
    tableCount: number
    sequenceCount: number
    rowCounts: Record<string, number>
  }
}

interface ColumnRow {
  schema_name: string
  table_name: string
  column_name: string
  column_type: string
  collation_name: string | null
  ordinal: number | bigint
}

interface SequenceRow {
  schema_name: string
  sequence_name: string
  sequence_type: string
  start_value: string | number | bigint
  increment_by: string | number | bigint
  min_value: string | number | bigint
  max_value: string | number | bigint
  cache_size: string | number | bigint
  cycle: boolean
}

const SHA256 = /^[0-9a-f]{64}$/
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex")
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`
const lexical = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0
const tableKey = (table: Pick<RetainedStateTable, "schema" | "name">) => `${table.schema}.${table.name}`
const sequenceKey = (sequence: Pick<RetainedStateSequence, "schema" | "name">) =>
  `${sequence.schema}.${sequence.name}`

function compareNamed(
  left: { schema: string; name: string },
  right: { schema: string; name: string },
): number {
  return lexical(left.schema, right.schema) || lexical(left.name, right.name)
}

export function validateRetainedStateBinding(value: unknown): string[] {
  const errors: string[] = []
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return ["retained-state binding is missing"]
  }
  const binding = value as Partial<RetainedStateBinding>
  if (binding.format !== "systema.retained-state.v1") errors.push("retained-state format is unsupported")
  if (typeof binding.sha256 !== "string" || !SHA256.test(binding.sha256)) {
    errors.push("retained-state digest is invalid")
  }
  if (!Array.isArray(binding.tables) || binding.tables.length === 0) {
    errors.push("retained-state table inventory is empty or invalid")
  } else {
    const names = new Set<string>()
    let previous = ""
    for (const table of binding.tables) {
      if (!table || table.schema !== "public" || !IDENTIFIER.test(table.name) || table.name === "_prisma_migrations") {
        errors.push("retained-state table inventory contains an invalid table")
        continue
      }
      const key = tableKey(table)
      if (names.has(key)) errors.push(`retained-state table is duplicated: ${key}`)
      if (previous && lexical(previous, key) >= 0) errors.push("retained-state tables must be uniquely sorted")
      names.add(key)
      previous = key
      if (!Array.isArray(table.columns) || table.columns.length === 0) {
        errors.push(`retained-state table has no columns: ${key}`)
        continue
      }
      const columns = new Set<string>()
      for (const column of table.columns) {
        if (!column || !IDENTIFIER.test(column.name) || typeof column.type !== "string" || !column.type.trim() ||
          (column.collation !== null && (typeof column.collation !== "string" || !column.collation.trim()))) {
          errors.push(`retained-state table has an invalid column: ${key}`)
        } else if (columns.has(column.name)) {
          errors.push(`retained-state column is duplicated: ${key}.${column.name}`)
        }
        if (column && typeof column.name === "string") columns.add(column.name)
      }
    }
  }
  if (!Array.isArray(binding.sequences)) {
    errors.push("retained-state sequence inventory is invalid")
  } else {
    const names = new Set<string>()
    let previous = ""
    for (const sequence of binding.sequences) {
      const numeric = [sequence?.start, sequence?.increment, sequence?.minimum, sequence?.maximum, sequence?.cache]
      if (!sequence || sequence.schema !== "public" || !IDENTIFIER.test(sequence.name) ||
        typeof sequence.type !== "string" || !sequence.type.trim() ||
        numeric.some(item => typeof item !== "string" || !/^-?[0-9]+$/.test(item)) ||
        typeof sequence.cycle !== "boolean") {
        errors.push("retained-state sequence inventory contains an invalid sequence")
        continue
      }
      const key = sequenceKey(sequence)
      if (names.has(key)) errors.push(`retained-state sequence is duplicated: ${key}`)
      if (previous && lexical(previous, key) >= 0) errors.push("retained-state sequences must be uniquely sorted")
      names.add(key)
      previous = key
    }
  }
  return errors
}

export async function discoverRetainedStateInventory(
  client: RetainedStateClient,
): Promise<Pick<RetainedStateBinding, "format" | "tables" | "sequences">> {
  const columns = await client.$queryRawUnsafe<ColumnRow[]>(`
    SELECT n.nspname AS schema_name,
           c.relname AS table_name,
           a.attname AS column_name,
           pg_catalog.format_type(a.atttypid, a.atttypmod) AS column_type,
           CASE WHEN a.attcollation = 0 THEN NULL
             ELSE cn.nspname || '.' || co.collname
           END AS collation_name,
           a.attnum AS ordinal
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid
    LEFT JOIN pg_catalog.pg_collation AS co ON co.oid = a.attcollation
    LEFT JOIN pg_catalog.pg_namespace AS cn ON cn.oid = co.collnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND c.relname <> '_prisma_migrations'
      AND a.attnum > 0
      AND NOT a.attisdropped
    ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C", a.attnum
  `)
  const tables: RetainedStateTable[] = []
  for (const row of columns) {
    const key = `${row.schema_name}.${row.table_name}`
    let table = tables.at(-1)
    if (!table || tableKey(table) !== key) {
      if (row.schema_name !== "public") throw new Error(`unexpected retained schema ${row.schema_name}`)
      table = { schema: "public", name: row.table_name, columns: [] }
      tables.push(table)
    }
    table.columns.push({ name: row.column_name, type: row.column_type, collation: row.collation_name })
  }
  tables.sort(compareNamed)

  const sequenceRows = await client.$queryRawUnsafe<SequenceRow[]>(`
    SELECT n.nspname AS schema_name,
           c.relname AS sequence_name,
           pg_catalog.format_type(s.seqtypid, NULL::integer) AS sequence_type,
           s.seqstart::text AS start_value,
           s.seqincrement::text AS increment_by,
           s.seqmin::text AS min_value,
           s.seqmax::text AS max_value,
           s.seqcache::text AS cache_size,
           s.seqcycle AS cycle
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_sequence AS s ON s.seqrelid = c.oid
    WHERE n.nspname = 'public' AND c.relkind = 'S'
    ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C"
  `)
  const sequences: RetainedStateSequence[] = sequenceRows.map((row): RetainedStateSequence => ({
    schema: "public",
    name: row.sequence_name,
    type: row.sequence_type,
    start: String(row.start_value),
    increment: String(row.increment_by),
    minimum: String(row.min_value),
    maximum: String(row.max_value),
    cache: String(row.cache_size),
    cycle: row.cycle,
  })).sort(compareNamed)
  return { format: "systema.retained-state.v1", tables, sequences }
}

async function stateDigest(
  client: RetainedStateClient,
  inventory: Pick<RetainedStateBinding, "format" | "tables" | "sequences">,
): Promise<{ sha256: string; rowCounts: Record<string, number> }> {
  const payload: {
    format: RetainedStateBinding["format"]
    tables: Array<RetainedStateTable & { rows: string[] }>
    sequences: Array<RetainedStateSequence & { lastValue: string; isCalled: boolean }>
  } = { format: inventory.format, tables: [], sequences: [] }
  const rowCounts: Record<string, number> = {}
  for (const table of inventory.tables) {
    const expressions = table.columns.map(column => `to_jsonb("retained_row".${quote(column.name)})`).join(", ")
    const rows = await client.$queryRawUnsafe<Array<{ value: string }>>(
      `WITH canonical_settings AS MATERIALIZED (
         SELECT set_config('TimeZone', 'UTC', true),
                set_config('DateStyle', 'ISO, YMD', true),
                set_config('IntervalStyle', 'iso_8601', true),
                set_config('extra_float_digits', '3', true),
                set_config('bytea_output', 'hex', true)
       )
       SELECT jsonb_build_array(${expressions})::text AS value
       FROM canonical_settings
       CROSS JOIN ${quote(table.schema)}.${quote(table.name)} AS "retained_row"`,
    )
    const values = rows.map(row => row.value).sort(lexical)
    rowCounts[tableKey(table)] = values.length
    payload.tables.push({ ...table, rows: values })
  }
  for (const sequence of inventory.sequences) {
    const rows = await client.$queryRawUnsafe<Array<{ last_value: string | number | bigint; is_called: boolean }>>(
      `SELECT last_value::text AS last_value, is_called FROM ${quote(sequence.schema)}.${quote(sequence.name)}`,
    )
    if (rows.length !== 1) throw new Error(`cannot read retained sequence ${sequenceKey(sequence)}`)
    payload.sequences.push({
      ...sequence,
      lastValue: String(rows[0].last_value),
      isCalled: rows[0].is_called,
    })
  }
  return { sha256: sha256(JSON.stringify(payload)), rowCounts }
}

export async function captureRetainedState(client: RetainedStateClient): Promise<RetainedStateBinding> {
  const inventory = await discoverRetainedStateInventory(client)
  const digest = await stateDigest(client, inventory)
  return { ...inventory, sha256: digest.sha256 }
}

/** Verify exact baseline values before or after applying the release's migrations. */
export async function auditRetainedState(
  client: RetainedStateClient,
  binding: RetainedStateBinding,
  phase: "before-migrations" | "after-migrations",
): Promise<RetainedStateAudit> {
  const errors = validateRetainedStateBinding(binding)
  let actualSha256: string | undefined
  let rowCounts: Record<string, number> = {}
  try {
    const actual = await discoverRetainedStateInventory(client)
    const expectedTables = new Map(binding.tables.map(table => [tableKey(table), table]))
    const actualTables = new Map(actual.tables.map(table => [tableKey(table), table]))
    for (const [key, expected] of expectedTables) {
      const found = actualTables.get(key)
      if (!found) errors.push(`retained table is missing: ${key}`)
      else for (const column of expected.columns) {
        const actualColumn = found.columns.find(item => item.name === column.name)
        if (!actualColumn) errors.push(`retained column is missing: ${key}.${column.name}`)
        else if (actualColumn.type !== column.type) {
          errors.push(`retained column type changed: ${key}.${column.name} (${column.type} -> ${actualColumn.type})`)
        } else if (actualColumn.collation !== column.collation) {
          errors.push(
            `retained column collation changed: ${key}.${column.name} ` +
            `(${String(column.collation)} -> ${String(actualColumn.collation)})`,
          )
        }
      }
    }
    const expectedSequences = new Map(binding.sequences.map(sequence => [sequenceKey(sequence), sequence]))
    const actualSequences = new Map(actual.sequences.map(sequence => [sequenceKey(sequence), sequence]))
    for (const [key, expected] of expectedSequences) {
      const found = actualSequences.get(key)
      if (!found) errors.push(`retained sequence is missing: ${key}`)
      else if (JSON.stringify(found) !== JSON.stringify(expected)) {
        errors.push(`retained sequence definition changed: ${key}`)
      }
    }
    if (phase === "before-migrations") {
      for (const key of actualTables.keys()) if (!expectedTables.has(key)) errors.push(`unsigned baseline table is present: ${key}`)
      for (const key of actualSequences.keys()) if (!expectedSequences.has(key)) errors.push(`unsigned baseline sequence is present: ${key}`)
      for (const [key, expected] of expectedTables) {
        const found = actualTables.get(key)
        if (found && JSON.stringify(found.columns) !== JSON.stringify(expected.columns)) {
          errors.push(`unsigned or reordered baseline columns are present: ${key}`)
        }
      }
    }
    if (errors.length === 0) {
      const digest = await stateDigest(client, binding)
      actualSha256 = digest.sha256
      rowCounts = digest.rowCounts
      if (actualSha256 !== binding.sha256) errors.push("retained-state value digest does not match the signed baseline")
    }
  } catch (error) {
    errors.push(`cannot audit retained state: ${error instanceof Error ? error.message : String(error)}`)
  }
  return {
    clean: errors.length === 0,
    code: errors.length === 0 ? "RETAINED_STATE_READY" : "RETAINED_STATE_INVALID",
    errors,
    evidence: {
      expectedSha256: binding.sha256,
      actualSha256,
      tableCount: binding.tables.length,
      sequenceCount: binding.sequences.length,
      rowCounts,
    },
  }
}
