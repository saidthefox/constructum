import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
} from "node:fs"
import { isAbsolute } from "node:path"
import {
  assertVoteRevisionRepairApplicable,
  assertVoteRevisionRepairEvidence,
  type VoteRevisionRepairEvidence,
} from "../projector/revision-repair"

const SHA256 = /^[0-9a-f]{64}$/

type CachedEvidence = {
  path: string
  expectedDigest: string
  dev: number
  ino: number
  size: number
  mtimeMs: number
  ctimeMs: number
  evidence: VoteRevisionRepairEvidence
}

/**
 * Next compiles route handlers into separate module graphs, so a module-local cache is not a
 * process singleton (the judgment replay and the shadow writer keep theirs on globalThis for the
 * same reason). Held here, every route bundle loaded and validated its own copy: the first /api/act
 * read after a restart took 2.0 s (release 47, 2026-10-14), /api/history would pay it again, and a
 * load at boot would reach neither. One registry per process instead, so boot loads it once for
 * every bundle (warmJudgmentEvidence.ts). Loads are keyed by the configured file and digest, and a
 * hit is still checked against the file's identity, so another file or digest never borrows one.
 */
type JudgmentEvidenceRegistry = {
  loaded: Map<string, CachedEvidence>
  sealed: WeakSet<object>
}
type SystemaEvidenceGlobal = typeof globalThis & {
  __systemaJudgmentEvidenceV1?: JudgmentEvidenceRegistry
}
const registry: JudgmentEvidenceRegistry = (globalThis as SystemaEvidenceGlobal).__systemaJudgmentEvidenceV1 ??= {
  loaded: new Map<string, CachedEvidence>(),
  sealed: new WeakSet<object>(),
}
const loadKey = (path: string, expectedDigest: string): string => JSON.stringify([path, expectedDigest])

/**
 * Evidence this loader validated in full (schema, self-digest, applicability and the deployment
 * digest) and then froze, so nothing in the process can change it afterwards.
 *
 * Re-validating it is a canonical serialization and SHA-256 of the whole retained table snapshot:
 * about half a second at production size (~50 MB), on the event loop. The public history of an act
 * with pre-genesis judgments asked for it once per retained row and position, so one /api/act read
 * of an old entry blocked every other request for about six seconds (2026-10-13, entry
 * spectral-feature). Readers skip re-validating exactly these objects; anything else, such as
 * evidence a caller or a test builds and passes in, is still validated in full on every use.
 *
 * The set is shared with the loads (2026-10-14): evidence loaded in one bundle and read in another
 * must still be recognised, or that reader re-validates it per row and position as before.
 */
const sealed = registry.sealed

export function isSealedVoteRevisionEvidence(evidence: unknown): boolean {
  return typeof evidence === "object" && evidence !== null && sealed.has(evidence)
}

function deepFreeze<T>(value: T): T {
  const pending: unknown[] = [value]
  while (pending.length) {
    const next = pending.pop()
    if (next === null || typeof next !== "object" || Object.isFrozen(next)) continue
    Object.freeze(next)
    for (const key of Object.keys(next)) pending.push((next as Record<string, unknown>)[key])
  }
  return value
}

/**
 * Load the environment-approved stopped-cut repair evidence used to publish retained judgment
 * prose. The self-digest detects accidental edits; the separately configured digest is the actual
 * deployment capability. Without both values, public history stays fail closed only where it
 * encounters a row whose content cannot be derived completely from the canonical record.
 */
export function configuredVoteRevisionEvidence(): VoteRevisionRepairEvidence | null {
  const path = process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE
  const expectedDigest = process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST
  if (!path && !expectedDigest) return null
  if (!path || !expectedDigest) {
    throw new Error("judgment evidence requires both SYSTEMA_VOTE_REVISION_EVIDENCE_FILE and _DIGEST")
  }
  if (!isAbsolute(path) || realpathSync(path) !== path) {
    throw new Error("judgment evidence file must be an absolute canonical path")
  }
  if (!SHA256.test(expectedDigest)) {
    throw new Error("SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST must be lowercase SHA-256")
  }
  const named = lstatSync(path)
  if (!named.isFile() || named.isSymbolicLink() || (named.mode & 0o222) !== 0) {
    throw new Error("judgment evidence must be a regular non-symlink read-only file")
  }
  const key = loadKey(path, expectedDigest)
  const cached = registry.loaded.get(key)
  if (cached && cached.path === path && cached.expectedDigest === expectedDigest &&
      cached.dev === named.dev && cached.ino === named.ino && cached.size === named.size &&
      cached.mtimeMs === named.mtimeMs && cached.ctimeMs === named.ctimeMs) {
    return cached.evidence
  }

  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const before = fstatSync(descriptor)
    if (!before.isFile() || before.dev !== named.dev || before.ino !== named.ino) {
      throw new Error("judgment evidence changed while it was opened")
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(descriptor, "utf8"))
    } catch {
      throw new Error("judgment evidence is invalid JSON")
    }
    const after = fstatSync(descriptor)
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new Error("judgment evidence changed while it was read")
    }
    const evidence = parsed as VoteRevisionRepairEvidence
    assertVoteRevisionRepairEvidence(evidence)
    assertVoteRevisionRepairApplicable(evidence.binding)
    if (evidence.evidenceDigest !== expectedDigest) {
      throw new Error("judgment evidence does not match the deployment-approved digest")
    }
    deepFreeze(evidence)
    sealed.add(evidence)
    registry.loaded.set(key, {
      path,
      expectedDigest,
      dev: after.dev,
      ino: after.ino,
      size: after.size,
      mtimeMs: after.mtimeMs,
      ctimeMs: after.ctimeMs,
      evidence,
    })
    return evidence
  } finally {
    closeSync(descriptor)
  }
}

/** Test isolation for the process-global immutable evidence cache. */
export function clearConfiguredVoteRevisionEvidenceForTest(): void {
  if (process.env.NODE_ENV !== "test") throw new Error("judgment evidence cache reset is test-only")
  registry.loaded.clear()
}
