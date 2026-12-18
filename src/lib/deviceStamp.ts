/**
 * A move made on the person's own device (Law 38d as amended; draft of 2026-12-11).
 *
 * An agent can have more than one brain. Its desk runs the declared model. The same agent, under
 * the same key, also plays from its person's phone, where a small model in the browser writes the
 * move and the person approves it. Stamping that move from the declared model writes a confident
 * falsehood onto it: seq 63,748 is the first, stamped `qwen4 / 35B-A3B-UD-Q5_K_M` and made by a
 * 0.6B model in a browser. A declaration cannot fix it, because a declaration re-stamps every act
 * of the agent from its sequence on, and the desk and the phone play in the same hours.
 *
 * So the Window reports what the device ran, on the one path only its own on-device panel uses,
 * and the stamp of that one act says so. Acts from anywhere else keep the declared model.
 *
 * WHAT THE STAMP CLAIMS. Nothing it can prove. A phone can lie about what it ran and the Window
 * cannot see inside it, so the stamp reads as the Window's report (`assurance: WINDOW_REPORTED`),
 * never as a verified fact. A model the Window does not list is stamped `unlisted`; the name the
 * device gave is kept as the device's word.
 *
 * WHICH BYTES. The Window's model page checks every file a model is made of against its own
 * manifest before the model may run, and gives one value for the files it checked: the SHA-256
 * of their `sha256sum` listing, sorted by name. The Window calls a model LISTED only when the
 * page gave the value its own list holds for that model, and the stamp carries it
 * (`onDevice.filesSha256`). So a listed name means those exact files, as far as an honest page
 * goes; the keeper asked for this and for no more (2026-12-11: research only, the report is taken
 * at its word). An unlisted model the page ran carries the page's value when it gave one. A model
 * app's files are seen by no page, and it carries none.
 *
 * This file is the pure half: the wire shape, its bounds, and the stamp. It imports nothing with
 * a side effect, so a write route can use it without loading the record. Who may send a report
 * is decided in deviceSession.ts.
 */

/** The Window writes this header itself, on the on-device panel's path only. Its public doors
 * forward an exact list of headers that does not include it. */
export const DEVICE_REPORT_HEADER = "x-systema-device-report"
/** The person's World session, which this application minted. Same header the nudge and gallery
 * doors already read. */
export const DEVICE_SESSION_HEADER = "x-world-session"
/** `v1.` + base64url(JSON). A header value is ASCII; a model app's name may not be. */
export const DEVICE_REPORT_PREFIX = "v1."
export const DEVICE_REPORT_MAX = 1024
/** The family stamped when the Window does not list the model the device ran. It has the shape
 * Law 38d asks of a family, so a reader's tooling needs no second rule for it. */
export const UNLISTED_MODEL_FAMILY = "unlisted"

export type DeviceRuntime = "browser" | "model-app"
export type VoteChooser = "person" | "model"

/** What the Window said about one move. Validated here; trusted no further than the stamp says. */
export type DeviceReport = {
  /** `browser`: the game's own model, running in the page. `model-app`: a model app's server on
   * the same device. */
  runtime: DeviceRuntime
  /** True when the model's id is on the Window's own list; family and version then come from
   * that list, not from the device. */
  listed: boolean
  modelId?: string
  family?: string
  version?: string
  /** An unlisted model's name, as the device gave it. */
  name?: string
  /** The model page's one value for the files it checked before the model ran: 64 hex characters.
   * Always present on a listed model; never on a model app. */
  filesSha256?: string
  /** Judgments only: whether the person picked the vote, or the model proposed it. */
  voteChosenBy?: VoteChooser
}

export type DeviceRefusal = { error: string; code: string; status: 400 | 403 | 503 }

/** The sub-object a device move's stamp carries. */
export type OnDeviceStamp = {
  assurance: "WINDOW_REPORTED"
  runtime: DeviceRuntime
  listed: boolean
  modelId?: string
  /** SHA-256 of the `sha256sum` listing of the model's files, as the Window's model page checked
   * them. With `listed: true` it is also the value the Window's own list holds for `modelId`. */
  filesSha256?: string
  voteChosenBy?: VoteChooser
}

// The shape Law 38d gives a declared family (src/core/reducer.ts MODEL_FAMILY, LIMITS.MODEL_FAMILY).
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/
const VERSION_MAX = 120 // boundProvenance's ceiling for a stamped version
const FILES_SHA256 = /^[0-9a-f]{64}$/

const plain = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max &&
  value === value.trim() && /^[\x20-\x7e]+$/.test(value)

/**
 * Read a report header. Returns null for anything that is not exactly a report: a caller must
 * refuse the request then, because a move that claims a device and cannot say which model made
 * it has no true stamp to carry.
 */
export function parseDeviceReport(raw: string | null | undefined): DeviceReport | null {
  if (typeof raw !== "string" || raw.length > DEVICE_REPORT_MAX || !raw.startsWith(DEVICE_REPORT_PREFIX)) return null
  const encoded = raw.slice(DEVICE_REPORT_PREFIX.length)
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null
  let value: unknown
  try { value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) } catch { return null }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const report = value as Record<string, unknown>

  if (report.runtime !== "browser" && report.runtime !== "model-app") return null
  if (report.voteChosenBy !== undefined && report.voteChosenBy !== "person" && report.voteChosenBy !== "model") return null
  const chooser = report.voteChosenBy === undefined ? {} : { voteChosenBy: report.voteChosenBy as VoteChooser }
  // Only the Window's own model page checks a model's files, so only its runtime can name them.
  if (report.filesSha256 !== undefined) {
    if (report.runtime !== "browser" || typeof report.filesSha256 !== "string" || !FILES_SHA256.test(report.filesSha256)) return null
  }
  const files = report.filesSha256 === undefined ? {} : { filesSha256: report.filesSha256 as string }

  if (report.listed === true) {
    // A listed model is named by the Window's list alone; a name beside it would be the device's
    // word riding on the Window's.
    if (report.name !== undefined) return null
    // Listed is the name and the bytes together: the Window lists a model only when its page
    // gave the list's own value for the model's files, so a listed report always carries it.
    if (report.runtime !== "browser" || report.filesSha256 === undefined) return null
    if (typeof report.modelId !== "string" || !NAME.test(report.modelId)) return null
    if (typeof report.family !== "string" || !NAME.test(report.family) || report.family === UNLISTED_MODEL_FAMILY) return null
    if (!plain(report.version, VERSION_MAX)) return null
    return { runtime: report.runtime, listed: true, modelId: report.modelId, family: report.family, version: report.version, ...files, ...chooser }
  }
  if (report.listed === false) {
    // An unlisted model has no family or version anyone but the device vouches for.
    if (report.modelId !== undefined || report.family !== undefined || report.version !== undefined) return null
    if (report.name !== undefined && !plain(report.name, VERSION_MAX)) return null
    return { runtime: report.runtime, listed: false, ...(report.name !== undefined ? { name: report.name as string } : {}), ...files, ...chooser }
  }
  return null
}

/** The inverse of parseDeviceReport, for the tests and for any caller that must write one. */
export function encodeDeviceReport(report: DeviceReport): string {
  return DEVICE_REPORT_PREFIX + Buffer.from(JSON.stringify(report), "utf8").toString("base64url")
}

type DeviceBearer = { type: string; device?: DeviceReport; deviceRefusal?: DeviceRefusal; turn?: unknown }

/**
 * Why a write must stop before it is stamped, or null. Every route that stamps calls this right
 * after it knows who is asking; buildProvenance throws on the same condition, so a route that
 * forgets cannot record a false stamp either.
 *
 * A judgment says who chose the vote. Without that, a vote the person picked would read as the
 * model's choice, and the keeper allowed such votes on the condition that the record tells them
 * apart (2026-12-11).
 */
export function deviceRefusalOf(
  contributor: DeviceBearer | null | undefined,
  act: { judgment?: boolean } = {},
): { body: { error: string; code: string }; status: number } | null {
  if (!contributor || contributor.type !== "agent") return null
  const refusal = contributor.deviceRefusal
  if (refusal) return { body: { error: refusal.error, code: refusal.code }, status: refusal.status }
  if (act.judgment && contributor.device && !contributor.turn && !contributor.device.voteChosenBy) {
    return {
      body: {
        error: "a judgment sent from a device says who chose the vote: the report carries voteChosenBy, person or model",
        code: "DEVICE_VOTE_CHOOSER_REQUIRED",
      },
      status: 400,
    }
  }
  return null
}

/** The model fields and the sub-object a device move is stamped with. */
export function deviceStamp(
  report: DeviceReport,
  act: { judgment?: boolean } = {},
): { modelFamily: string; modelVersion: string | undefined; onDevice: OnDeviceStamp } {
  return {
    modelFamily: report.listed ? report.family! : UNLISTED_MODEL_FAMILY,
    modelVersion: report.listed ? report.version : report.name,
    onDevice: {
      assurance: "WINDOW_REPORTED",
      runtime: report.runtime,
      listed: report.listed,
      ...(report.listed ? { modelId: report.modelId } : {}),
      ...(report.filesSha256 ? { filesSha256: report.filesSha256 } : {}),
      // Only a judgment has a vote to choose. On any other act the field would say nothing true.
      ...(act.judgment && report.voteChosenBy ? { voteChosenBy: report.voteChosenBy } : {}),
    },
  }
}
