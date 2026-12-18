/**
 * A stateful in-memory stand-in for the projector's Prisma client, for tests that project a whole world event by event:
 * rows by id, simple equality filters (operators such as `in` / `not` / `gt` match everything). Unlike a Proxy that
 * answers `count: 1` to every write, it refuses a duplicate id on create, and updateMany reports the rows it really
 * touched — so a projector that writes a row twice, or updates one that was never written, fails here as in Postgres.
 * Pass a projected world's `tables` to open the same rows again.
 */
export function memoryDb(tables: Record<string, Map<string, Record<string, unknown>>> = {}) {
  let auto = 0
  const table = (name: string) => (tables[name] ??= new Map())
  const isOperator = (v: object) => ["in", "not", "gt", "gte", "lt", "lte", "notIn", "contains", "startsWith"].some(k => k in v)
  const flat = (where: Record<string, unknown> = {}): Array<[string, unknown]> =>
    Object.entries(where).flatMap(([k, v]) =>
      v !== null && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v) && !isOperator(v as object)
        ? flat(v as Record<string, unknown>)
        : ([[k, v]] as Array<[string, unknown]>))
  const matches = (row: Record<string, unknown>, where: Record<string, unknown> = {}) =>
    flat(where).every(([k, v]) => {
      if (v instanceof Date) return (row[k] as Date | undefined)?.getTime?.() === v.getTime()
      if (v !== null && typeof v === "object") return true
      return row[k] === v
    })
  // a column never written reads back null, as Postgres returns it (a create that omits an optional column)
  const read = (row: Record<string, unknown> | null | undefined) => row
    ? new Proxy(row, { get: (r, k) => (typeof k === "string" && !(k in r) && k !== "then" && k !== "toJSON" ? null : r[k as string]) })
    : null
  const find = (name: string, where?: Record<string, unknown>) =>
    where?.id !== undefined ? table(name).get(String(where.id)) ?? null : [...table(name).values()].find(r => matches(r, where)) ?? null
  type Args = { where?: Record<string, unknown>; data?: Record<string, unknown>; create?: Record<string, unknown>; update?: Record<string, unknown> }
  const db = new Proxy({}, {
    get: (_, name: string) => new Proxy({}, {
      get: (_, method: string) => async (args: Args = {}) => {
        const rows = table(name)
        if (method === "create") {
          const id = String(args.data!.id ?? `auto-${++auto}`)
          if (rows.has(id)) throw new Error(`${name}.create: duplicate id ${id}`)
          rows.set(id, { ...args.data, id })
          return rows.get(id)
        }
        if (method === "findUnique" || method === "findFirst") return read(find(name, args.where))
        if (method === "findMany") return [...rows.values()].filter(r => matches(r, args.where)).map(read)
        if (method === "count") return [...rows.values()].filter(r => matches(r, args.where)).length
        if (method === "updateMany") {
          const hit = [...rows.values()].filter(r => matches(r, args.where))
          for (const r of hit) Object.assign(r, args.data)
          return { count: hit.length }
        }
        if (method === "update") {
          const row = find(name, args.where)
          if (!row) throw new Error(`${name}.update: no row for ${JSON.stringify(args.where)}`)
          return Object.assign(row, args.data)
        }
        if (method === "upsert") {
          const row = find(name, args.where)
          if (row) return Object.assign(row, args.update)
          const id = String(args.create!.id ?? `auto-${++auto}`)
          rows.set(id, { ...args.create, id })
          return rows.get(id)
        }
        if (method === "deleteMany") return { count: 0 }
        if (method === "aggregate") return { _sum: {} }
        return { count: 1 }
      },
    }),
  })
  return { db, tables }
}
