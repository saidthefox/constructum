/**
 * Text the database can hold.
 *
 * The record is JSON, where U+0000 and a lone surrogate are legal. PostgreSQL is not: it refuses
 * U+0000 in a text column (SQLSTATE 22021) and in jsonb (22P05), and Prisma's engine refuses a
 * string that is not well-formed Unicode before it reaches the database. An event carrying either
 * was accepted, appended, and then could not be projected: the writer halted, and every boot
 * replayed the same event and exited (security pass, 2026-12-14, finding A1).
 *
 * Two guards, neither in `src/core/` (the reducer is not made stricter, so replay is untouched):
 *  - the command door refuses such a payload before it is signed (`unstorableTextPath`);
 *  - the projector writes such text with U+FFFD in place of what the database cannot hold
 *    (`storableValue`), so an event already in a record can never halt it.
 */

// No `u` flag: these match UTF-16 code units, which is what "lone surrogate" means.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/** Deeper than any honest command; a bound so a hostile nesting is a refusal, not a stack overflow. */
export const MAX_PAYLOAD_DEPTH = 64

export const isStorableText = (text: string): boolean => !text.includes("\u0000") && !LONE_SURROGATE.test(text)

/** The same text with U+FFFD wherever the database would refuse it. Storable text is returned as is. */
export const storableText = (text: string): string => (isStorableText(text) ? text : text.replace(UNSTORABLE, "\uFFFD"))

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== "object") return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export type UnstorableText = { path: string; why: "text" | "depth" }

/**
 * Where a JSON value carries text the database cannot hold; null when it carries none. Keys count:
 * a jsonb key is text too. Nesting past MAX_PAYLOAD_DEPTH is reported as its own reason, so the
 * caller refuses instead of recursing without bound.
 */
export function findUnstorableText(value: unknown, path = "payload", depth = 0): UnstorableText | null {
  if (typeof value === "string") return isStorableText(value) ? null : { path, why: "text" }
  if (value === null || typeof value !== "object") return null
  if (depth >= MAX_PAYLOAD_DEPTH) return { path, why: "depth" }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const found = findUnstorableText(value[i], `${path}[${i}]`, depth + 1)
      if (found) return found
    }
    return null
  }
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    // The path never echoes an offending key: it would carry the very character being refused.
    if (!isStorableText(key)) return { path: `a key of ${path}`, why: "text" }
    const found = findUnstorableText(inner, `${path}.${key}`, depth + 1)
    if (found) return found
  }
  return null
}

/** The refusal the door gives, or null. Says where, never echoes the text. */
export function unstorableTextRefusal(payload: unknown, id?: string): string | null {
  const found = findUnstorableText(payload)
    ?? (typeof id === "string" && !isStorableText(id) ? { path: "the idempotency key", why: "text" as const } : null)
  if (!found) return null
  return found.why === "depth"
    ? `the command is nested deeper than ${MAX_PAYLOAD_DEPTH} levels at ${found.path}`
    : `text the record's database cannot hold at ${found.path}: remove the NUL character (U+0000) or the unpaired surrogate and send it again`
}

/**
 * A copy of a database argument with every string (and key) made storable. Only arrays and plain
 * objects are walked; dates, buffers, bigints, decimals and Prisma's own sentinels pass through
 * untouched. Returns the same reference when nothing needed changing.
 */
export function storableValue<T>(value: T): T {
  if (typeof value === "string") return storableText(value) as T
  if (Array.isArray(value)) {
    let out: unknown[] | null = null
    for (let i = 0; i < value.length; i++) {
      const inner = storableValue(value[i])
      if (inner !== value[i] && !out) out = value.slice(0, i)
      if (out) out.push(inner)
    }
    return (out ?? value) as T
  }
  if (!isPlainObject(value)) return value
  let changed = false
  const out: Record<string, unknown> = Object.getPrototypeOf(value) === null ? Object.create(null) : {}
  for (const [key, inner] of Object.entries(value)) {
    const cleanKey = storableText(key)
    const cleanInner = storableValue(inner)
    if (cleanKey !== key || cleanInner !== inner) changed = true
    out[cleanKey] = cleanInner
  }
  return (changed ? out : value) as T
}

const wrappedDbs = new WeakSet<object>()

/**
 * A database client whose model writes and reads receive storable arguments. Wraps the model
 * delegates (`db.entry.create(...)`) and nothing else: `$`-prefixed members are the client's own
 * machinery and are passed through bound to the real client. Wrapping twice is a no-op.
 */
export function storableDb<Db extends object>(db: Db): Db {
  if (wrappedDbs.has(db)) return db
  const delegates = new Map<PropertyKey, unknown>()
  const wrapped = new Proxy(db, {
    get(target, prop) {
      const member = Reflect.get(target, prop, target)
      if (typeof prop !== "string" || prop.startsWith("$") || prop.startsWith("_")) {
        return typeof member === "function" ? member.bind(target) : member
      }
      if (member === null || typeof member !== "object") return member
      let delegate = delegates.get(prop)
      if (!delegate) {
        delegate = new Proxy(member as object, {
          get(model, method) {
            const fn = Reflect.get(model, method, model)
            if (typeof fn !== "function") return fn
            return (...args: unknown[]) => fn.apply(model, args.map(storableValue))
          },
        })
        delegates.set(prop, delegate)
      }
      return delegate
    },
  })
  wrappedDbs.add(wrapped)
  return wrapped
}
