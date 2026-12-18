import { describe, expect, it } from "vitest"
import {
  auditRetainedState,
  captureRetainedState,
  type RetainedStateClient,
} from "../retained-state"

type Column = {
  schema_name: string
  table_name: string
  column_name: string
  column_type: string
  collation_name: string | null
  ordinal: number
}

class FakeDatabase implements RetainedStateClient {
  columns: Column[] = [
    { schema_name: "public", table_name: "Legacy", column_name: "id", column_type: "text", collation_name: "pg_catalog.default", ordinal: 1 },
    { schema_name: "public", table_name: "Legacy", column_name: "value", column_type: "integer", collation_name: null, ordinal: 2 },
  ]
  tableRows: Record<string, string[]> = { "public.Legacy": ['["a", 0]', '["b", null]'] }
  sequenceRows: Array<Record<string, unknown>> = []
  sequenceState: Record<string, { last_value: string; is_called: boolean }> = {}

  async $queryRawUnsafe<T>(query: string): Promise<T> {
    if (query.includes("pg_catalog.pg_attribute")) return this.columns as T
    if (query.includes("pg_catalog.pg_sequence")) return this.sequenceRows as T
    if (query.includes("CROSS JOIN")) {
      const match = /CROSS JOIN "([^"]+)"\."([^"]+)"/.exec(query)
      if (!match) throw new Error("table query is malformed")
      return (this.tableRows[`${match[1]}.${match[2]}`] ?? []).map(value => ({ value })) as T
    }
    if (query.includes("SELECT last_value::text")) {
      const match = /FROM "([^"]+)"\."([^"]+)"/.exec(query)
      if (!match) throw new Error("sequence query is malformed")
      const state = this.sequenceState[`${match[1]}.${match[2]}`]
      return (state ? [state] : []) as T
    }
    throw new Error(`unexpected query: ${query}`)
  }
}

describe("exact retained baseline state", () => {
  it("accepts row reordering but rejects a changed retained value", async () => {
    const database = new FakeDatabase()
    const binding = await captureRetainedState(database)
    database.tableRows["public.Legacy"].reverse()
    await expect(auditRetainedState(database, binding, "before-migrations")).resolves.toMatchObject({
      clean: true,
      code: "RETAINED_STATE_READY",
      evidence: { rowCounts: { "public.Legacy": 2 } },
    })

    database.tableRows["public.Legacy"][0] = '["b", 1]'
    await expect(auditRetainedState(database, binding, "before-migrations")).resolves.toMatchObject({
      clean: false,
      errors: ["retained-state value digest does not match the signed baseline"],
    })
  })

  it("allows migration additions only after the pre-migration inventory was proved", async () => {
    const database = new FakeDatabase()
    const binding = await captureRetainedState(database)
    database.columns.push(
      { schema_name: "public", table_name: "Legacy", column_name: "added", column_type: "text", collation_name: "pg_catalog.default", ordinal: 3 },
      { schema_name: "public", table_name: "NewTable", column_name: "id", column_type: "text", collation_name: "pg_catalog.default", ordinal: 1 },
    )
    database.tableRows["public.NewTable"] = ['["new"]']

    const before = await auditRetainedState(database, binding, "before-migrations")
    expect(before.clean).toBe(false)
    expect(before.errors).toEqual(expect.arrayContaining([
      "unsigned baseline table is present: public.NewTable",
      "unsigned or reordered baseline columns are present: public.Legacy",
    ]))
    await expect(auditRetainedState(database, binding, "after-migrations")).resolves.toMatchObject({ clean: true })
  })

  it("fails on a dropped column or changed type", async () => {
    const database = new FakeDatabase()
    const binding = await captureRetainedState(database)

    database.columns = database.columns
      .filter(column => column.column_name !== "value")
      .map(column => ({ ...column, column_type: "character varying" }))
    const verdict = await auditRetainedState(database, binding, "after-migrations")
    expect(verdict.clean).toBe(false)
    expect(verdict.errors).toEqual(expect.arrayContaining([
      "retained column type changed: public.Legacy.id (text -> character varying)",
      "retained column is missing: public.Legacy.value",
    ]))
  })

  it("fails when a retained text column's collation changes", async () => {
    const database = new FakeDatabase()
    const binding = await captureRetainedState(database)
    database.columns[0].collation_name = "pg_catalog.C"

    await expect(auditRetainedState(database, binding, "after-migrations")).resolves.toMatchObject({
      clean: false,
      errors: [
        "retained column collation changed: public.Legacy.id (pg_catalog.default -> pg_catalog.C)",
      ],
    })
  })

  it("fails on a retained sequence reset", async () => {
    const database = new FakeDatabase()
    database.sequenceRows = [{
      schema_name: "public", sequence_name: "Legacy_id_seq", sequence_type: "bigint",
      start_value: "1", increment_by: "1", min_value: "1", max_value: "9223372036854775807",
      cache_size: "1", cycle: false,
    }]
    database.sequenceState["public.Legacy_id_seq"] = { last_value: "9", is_called: true }
    const binding = await captureRetainedState(database)
    database.sequenceState["public.Legacy_id_seq"] = { last_value: "1", is_called: false }
    await expect(auditRetainedState(database, binding, "after-migrations")).resolves.toMatchObject({
      clean: false,
      errors: ["retained-state value digest does not match the signed baseline"],
    })
  })
})
