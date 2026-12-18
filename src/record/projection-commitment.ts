import { createHash } from "node:crypto"

const DECIMAL = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/
const MAX_DECIMAL_INPUT = 256
const MAX_DECIMAL_EXPONENT = 10_000
const MAX_CANONICAL_DECIMAL_DIGITS = 20_000

export type ProjectionCommitmentValueType = "text" | "json"
export type ProjectionCommitmentKey = readonly [name: string, value: string | null]

/** Byte-length framing makes every component boundary unambiguous even when a value itself
 * contains NULs, colons, Unicode, or text which resembles another field/type marker. */
export function frameProjectionCommitmentPart(value: string): string {
  return `${Buffer.byteLength(value, "utf8")}:${value}`
}

function appendTypedPart(parts: string[], name: string, type: string, value: string | null): void {
  parts.push(
    frameProjectionCommitmentPart(name),
    frameProjectionCommitmentPart(type),
    frameProjectionCommitmentPart(value === null ? "null" : "value"),
    frameProjectionCommitmentPart(value ?? ""),
  )
}

/** The only commitment format permitted across the diagnostics boundary. The preimage binds the
 * model, ordered natural-key names and values, field name, declared type, nullness, and exact UTF-8
 * bytes. Consequently a digest cannot be replayed as another model/key/field or confuse null with
 * an empty string. */
export interface ProjectionCommitmentSource {
  model: string
  field: string
  type: ProjectionCommitmentValueType
  value: string | null
  /** For JSON fields, the original value (the committed wire form is not JSON). */
  json?: unknown
}

let commitmentSources: Map<string, ProjectionCommitmentSource> | null = null

/**
 * Remember the exact value behind every commitment computed while `run` executes. Only the
 * stopped-cut projection repair uses this, to write back record-derived prose it must restore;
 * diagnostics never enable it, so commitments still cross that boundary without their preimages.
 */
export async function withProjectionCommitmentSources<T>(
  run: () => Promise<T>,
): Promise<{ result: T; sources: ReadonlyMap<string, ProjectionCommitmentSource> }> {
  if (commitmentSources) throw new Error("projection commitment sources are already being recorded")
  const sources = new Map<string, ProjectionCommitmentSource>()
  commitmentSources = sources
  try {
    return { result: await run(), sources }
  } finally {
    commitmentSources = null
  }
}

export function projectionFieldCommitment(
  model: string,
  key: readonly ProjectionCommitmentKey[],
  field: string,
  type: ProjectionCommitmentValueType,
  value: string | null,
): string {
  if (!model || !field || !key.length) throw new Error("projection commitment requires a model, field, and natural key")
  const parts = [
    frameProjectionCommitmentPart("systema.projection-field-commitment.v1"),
    frameProjectionCommitmentPart(model),
    frameProjectionCommitmentPart(String(key.length)),
  ]
  for (const [name, keyValue] of key) {
    if (!name) throw new Error("projection commitment natural-key names must be non-empty")
    appendTypedPart(parts, name, "text", keyValue)
  }
  appendTypedPart(parts, field, type, value)
  const digest = createHash("sha256").update(parts.join(""), "utf8").digest("hex")
  commitmentSources?.set(digest, { model, field, type, value })
  return digest
}

/** Normalize a finite decimal without ever crossing JavaScript's Number/BigInt boundary. This
 * accepts PostgreSQL's exponent spelling but emits one unique plain-decimal representation. */
export function canonicalDecimalString(value: string, label = "decimal"): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_DECIMAL_INPUT) {
    throw new Error(`${label} must be a bounded decimal string`)
  }
  const match = DECIMAL.exec(value)
  if (!match) throw new Error(`${label} must be a finite canonical decimal string`)
  const negative = match[1] === "-"
  const integer = match[2]
  const fraction = match[3] ?? ""
  const exponent = Number(match[4] ?? "0")
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > MAX_DECIMAL_EXPONENT) {
    throw new Error(`${label} exponent is outside the bounded canonical range`)
  }
  let digits = `${integer}${fraction}`
  let point = integer.length + exponent
  digits = digits.replace(/^0+(?=[0-9])/, "")
  // Removing leading zeroes moves the point left by the same count.
  const originalDigits = `${integer}${fraction}`
  const removed = originalDigits.length - digits.length
  point -= removed
  let normalized = point <= 0
    ? `0.${"0".repeat(-point)}${digits}`
    : point >= digits.length
      ? `${digits}${"0".repeat(point - digits.length)}`
      : `${digits.slice(0, point)}.${digits.slice(point)}`
  let [whole, tail = ""] = normalized.split(".")
  whole = whole.replace(/^0+(?=[0-9])/, "") || "0"
  tail = tail.replace(/0+$/, "")
  normalized = tail ? `${whole}.${tail}` : whole
  if (normalized.replace(/[.]/g, "").length > MAX_CANONICAL_DECIMAL_DIGITS) {
    throw new Error(`${label} expands beyond the bounded canonical range`)
  }
  if (/^0(?:\.0+)?$/.test(normalized)) {
    if (negative) throw new Error(`${label} must not be negative zero`)
    return "0"
  }
  return negative ? `-${normalized}` : normalized
}

export function canonicalIntegerString(value: string, label = "integer", signed = false): string {
  const canonical = canonicalDecimalString(value, label)
  if (canonical.includes(".")) throw new Error(`${label} must be an integer string`)
  if (!signed && canonical.startsWith("-")) throw new Error(`${label} must be non-negative`)
  return canonical
}

export function milliDecimalString(value: bigint | string, label = "milli amount", signed = false): string {
  const integer = typeof value === "bigint"
    ? value.toString()
    : canonicalIntegerString(value, label, signed)
  if (!signed && integer.startsWith("-")) throw new Error(`${label} must be non-negative`)
  const negative = integer.startsWith("-")
  const magnitude = negative ? integer.slice(1) : integer
  const padded = magnitude.padStart(4, "0")
  const whole = padded.slice(0, -3).replace(/^0+(?=[0-9])/, "") || "0"
  const fraction = padded.slice(-3).replace(/0+$/, "")
  const rendered = fraction ? `${whole}.${fraction}` : whole
  return negative && rendered !== "0" ? `-${rendered}` : rendered
}

/** Canonical typed JSON wire used only as input to a field commitment. Unsafe integers and -0
 * fail closed before JSON.stringify can silently rewrite them. Objects use C/UTF-8 byte order. */
export function canonicalProjectionJsonWire(value: unknown, label = "JSON value"): string {
  const encode = (candidate: unknown, path: string): string => {
    if (candidate === null) return frameProjectionCommitmentPart("null")
    if (typeof candidate === "string") {
      return frameProjectionCommitmentPart("string") + frameProjectionCommitmentPart(candidate)
    }
    if (typeof candidate === "boolean") {
      return frameProjectionCommitmentPart("boolean") + frameProjectionCommitmentPart(String(candidate))
    }
    if (typeof candidate === "number") {
      if (!Number.isFinite(candidate) || Object.is(candidate, -0) ||
          (Number.isInteger(candidate) && !Number.isSafeInteger(candidate))) {
        throw new Error(`${path} contains an unsafe JSON number`)
      }
      return frameProjectionCommitmentPart("number") +
        frameProjectionCommitmentPart(canonicalDecimalString(String(candidate), path))
    }
    if (Array.isArray(candidate)) {
      return frameProjectionCommitmentPart("array") +
        frameProjectionCommitmentPart(String(candidate.length)) +
        candidate.map((item, index) => encode(item, `${path}[${index}]`)).join("")
    }
    if (typeof candidate === "object") {
      const object = candidate as Record<string, unknown>
      const keys = Object.keys(object).sort((left, right) =>
        Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")))
      return frameProjectionCommitmentPart("object") +
        frameProjectionCommitmentPart(String(keys.length)) +
        keys.map(key => frameProjectionCommitmentPart(key) + encode(object[key], `${path}.${key}`)).join("")
    }
    throw new Error(`${path} contains a non-JSON ${typeof candidate}`)
  }
  return encode(value, label)
}

export function committedText(
  model: string,
  key: readonly ProjectionCommitmentKey[],
  field: string,
  value: string | null,
): string {
  return projectionFieldCommitment(model, key, field, "text", value)
}

export function committedJson(
  model: string,
  key: readonly ProjectionCommitmentKey[],
  field: string,
  value: unknown | null,
): string {
  const digest = projectionFieldCommitment(
    model,
    key,
    field,
    "json",
    value === null ? null : canonicalProjectionJsonWire(value, `${model}.${field}`),
  )
  const recorded = commitmentSources?.get(digest)
  if (recorded) recorded.json = value
  return digest
}
