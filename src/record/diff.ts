import type { CoreState } from "../core/types"
import { targetKey } from "../core/types"
import { galleryIdentityProjection } from "../lib/galleryIdentityProjection"
import { diffSets } from "../projector/compare"
import type { CanonicalHouseCredentialProjection } from "../projector/house-credentials"
import {
  AUTHORITATIVE_PARITY_SPECS,
  compareAuthoritativeProjectionRows,
  type AuthoritativeProjectionName,
  type AuthoritativeProjectionRows,
} from "./authoritative-projection"
import { committedText, type ProjectionCommitmentKey } from "./projection-commitment"
import { RETAINED_PROJECTION_NAMES } from "./projection-snapshot"
import type {
  HouseCredentialProjectionRow,
  IngotProjectionRow,
  RetainedProjectionName,
  RetainedProjectionRows,
} from "./projection-snapshot"
import {
  isRetainedMissingActProjectionsBaseline,
  isRetainedMissingPrelayerCanonicalLabelsBaseline,
  isRetainedNoKeyActorsBaseline,
  isRetainedIngotSetBaseline,
  retainedIngotBaselineProfile,
  retainedIngotSetDigest,
  isRetainedProjectionBaseline,
  retainedProjectionDigest,
  retainedProjectionProfile,
  authoritativeRemainderDigest,
  isRetainedAuthoritativeRemainderBaseline,
  retainedAuthoritativeRemainderProfile,
} from "./retained-projection-baselines"

export interface ProjectionIntegrityIssue {
  key: string
  kind: "missingKey" | "orphanKey" | "unknownOwnerType" | "duplicateOwner" |
    "duplicateFingerprint" | "duplicatePublicKey" | "keyFingerprintMismatch" |
    "invalidPublicKey" | "danglingReference" | "historicalAccountWithoutKey" |
    "keylessVote" | "duplicateActId" | "duplicateGalleryKey" | "duplicateIngotId" |
    "orphanCanonicalLabel" | "duplicateCanonicalLabel" |
    "duplicateIdentityDirectoryId" |
    "retainedAccountOnlyUserSetMismatch" | "retainedKeylessOpenVoteSetMismatch" |
    "retainedOrphanPublicKeySetMismatch" | "retainedAuthoritativeRemainderSetMismatch" |
    "retainedProjectionSetMismatch"
  detail: string
  counted: boolean
}

/**
 * Pure projection-parity engine. The `shadow` path name survives its Phase 2 origin; this now
 * compares the authoritative folded record with the PostgreSQL read model used by public routes.
 * Every counted divergence makes the release verdict fail. Only exact, genesis-bound retained
 * baselines may be reported as uncounted historical evidence.
 *
 * Categories are capped only in detailed display; exhaustive counts remain in the summary, so
 * truncation cannot turn a dirty projection green.
 */

export interface LiveView {
  acts: { id: string; kind: string; status: string; nameNorm?: string; entryId?: string; fromEntryId?: string; toEntryId?: string; edgeType?: string }[]
  canonicalLabels?: { id: string; entryId: string; textNormCommitment: string; lang: string; status: string }[]
  houses?: { id: string; labelCommitment: string; keyFp: string; agentFps: string[] }[]
  lineages?: {
    id: string; slugCommitment: string; labelCommitment: string; providerClaimCommitment: string
    descriptionCommitment: string; assurance: string; createdByUserIdCommitment: string
    keyFp: string; agentFps: string[]
  }[]
  identities?: {
    fingerprint: string; entityType: string; entityId: string; labelCommitment?: string
    publicKey: string; houseId?: string
  }[]
  projectionIntegrity?: ProjectionIntegrityIssue[]
  balances: { fingerprint: string; balanceBase: string }[]
  reps: { fingerprint: string; repMilli: string }[]
  openVotes: { targetType: string; targetId: string; fingerprint: string; dir: string; stakeMilli: string }[]
  openStakes: { targetType: string; targetId: string; fingerprint: string; side: string; amountBase: string }[]
  /** Recorded-and-inert surfaces the flip left behind (2026-08-19). The reducer has held law
   *  for both since Phase 1 (GALLERY_VERDICT, SMELT), but their route/projector split was missed
   *  during the flip. Exact, reviewed legacy rows which the importer never carried are tied to a
   *  specific genesis and full public tuple; timestamps alone never earn an exclusion. */
  gallery: { targetType: string; targetId: string; identityKey: string; verdict: string; retainedBaseline: boolean }[]
  ingots: IngotProjectionRow[]
  /** Complete public, replay-derived credential lifecycle. The hash is the one-way record
   * commitment; raw HouseAlias authentication subjects never enter this view or its reports. */
  credentials: HouseCredentialProjectionRow[]
  authoritative?: AuthoritativeProjectionRows
  retained?: RetainedProjectionRows
}

export interface AuthoritativeRemainderStatus {
  category: AuthoritativeProjectionName
  rows: number
  digest: string
  retained: boolean
  baseline: { rows: number; digest: string } | null
}

export interface RetainedProjectionStatus {
  category: RetainedProjectionName
  rows: number
  digest: string
  retained: boolean
  baseline: { rows: number; digest: string } | null
}

/** Every Ingot column determined by the record/projector. `serial` is intentionally absent: it is
 * PostgreSQL transport identity, not a constitutional fact. BigInt and Date are normalized before
 * entering the pure comparison so reports remain JSON serializable. */
export interface CanonicalIngotProjection {
  id: string
  houseId: string
  entityFp: string
  entityLabel: string
  coins: string
  amountBase: string
  manifest: string
  manifestHash: string
  claimTo: string | null
  status: string
  createdAt: string
}

export type ExpectedIngotProjection = CanonicalIngotProjection

export interface DiffReport {
  atSeq: number
  summary: Record<string, number>
  caps: { perCategory: number }
  acts: {
    missingInShadow: string[]
    missingInLive: string[]
    statusMismatch: { id: string; shadow: string; live: string }[]
    shapeMismatch: { id: string; field: string; shadow: string; live: string }[]
  }
  canonicalLabels: { key: string; kind: "missingInShadow" | "missingInLive" | "mismatch"; detail: string }[]
  houses: { key: string; kind: "missingInShadow" | "missingInLive" | "mismatch"; detail: string }[]
  lineages: { key: string; kind: "missingInShadow" | "missingInLive" | "mismatch"; detail: string }[]
  identities: { key: string; kind: "missingInShadow" | "missingInLive" | "mismatch"; detail: string }[]
  projectionIntegrity: ProjectionIntegrityIssue[]
  coins: { fingerprint: string; shadowBase: string; liveBase: string; deltaBase: string }[]
  rep: { fingerprint: string; shadowMilli: string; liveMilli: string; deltaMilli: string }[]
  votes: { key: string; kind: "missingInShadow" | "missingInLive" | "mismatch"; detail: string }[]
  stakes: { key: string; kind: "missingInShadow" | "missingInLive" | "mismatch"; detail: string }[]
  gallery: { key: string; kind: "missingInShadow" | "missingInLive" | "mismatch"; detail: string }[]
  ingots: { key: string; kind: "missingInShadow" | "missingInLive" | "mismatch"; detail: string }[]
  credentials: { key: string; kind: "missingInShadow" | "missingInLive" | "mismatch"; detail: string }[]
  authoritative: Record<string, ReturnType<typeof diffSets>>
  retained: Record<string, RetainedProjectionStatus>
}

/** Core narrows PENDING into PROVISIONAL — the one deliberate status coarsening. */
const mapLiveStatus = (s: string): string => (s === "PENDING" || s === "PROVISIONAL" ? "PROVISIONAL" : s)

export function diffStates(state: CoreState, live: LiveView, opts: {
  maxPerCategory?: number
  chainFrozen?: boolean
  genesisHash?: string
  /** Genesis envelope time; lets a pre-genesis row reached by an event-era upsert keep its date. */
  genesisTs?: Date
  expectedIngots?: readonly ExpectedIngotProjection[]
  expectedCredentials?: readonly CanonicalHouseCredentialProjection[]
  expectedAuthoritative?: AuthoritativeProjectionRows
  authoritativeRemainderRows?: AuthoritativeProjectionRows
} = {}): DiffReport {
  const cap = opts.maxPerCategory ?? 50
  const report: DiffReport = {
    atSeq: state.seq,
    summary: {},
    caps: { perCategory: cap },
    acts: { missingInShadow: [], missingInLive: [], statusMismatch: [], shapeMismatch: [] },
    canonicalLabels: [],
    houses: [],
    lineages: [],
    identities: [],
    projectionIntegrity: [],
    coins: [],
    rep: [],
    votes: [],
    stakes: [],
    gallery: [],
    ingots: [],
    credentials: [],
    authoritative: {},
    retained: {},
  }
  const push = <T>(arr: T[], v: T, counter: string) => {
    report.summary[counter] = (report.summary[counter] ?? 0) + 1
    if (arr.length < cap) arr.push(v)
  }
  const pushIntegrity = (issue: ProjectionIntegrityIssue) => {
    const counter = issue.counted
      ? `projectionIntegrity.${issue.kind}`
      : `projectionIntegrity.${issue.kind}(uncounted)`
    push(report.projectionIntegrity, issue, counter)
  }

  // Building the live view is itself part of the proof. A SQL row that cannot be represented in
  // the comparison must be named here; otherwise a flatMap/filter can quietly turn missing keys,
  // orphaned keys, or dangling membership into a false green result.
  for (const issue of live.projectionIntegrity ?? []) {
    pushIntegrity(issue)
  }
  // ── acts ────────────────────────────────────────────────────────────────────
  const liveActs = new Map<string, (typeof live.acts)[number]>()
  for (const a of live.acts) {
    const prior = liveActs.get(a.id)
    if (prior) {
      pushIntegrity({
        key: a.id,
        kind: "duplicateActId",
        detail: `projection tables contain both ${prior.kind} and ${a.kind} rows with this act id`,
        counted: true,
      })
    } else {
      liveActs.set(a.id, a)
    }
    const s = state.acts[a.id]
    if (!s) push(report.acts.missingInShadow, a.id, "acts.missingInShadow")
    else if (s.status !== mapLiveStatus(a.status)) {
      push(report.acts.statusMismatch, { id: a.id, shadow: s.status, live: a.status }, "acts.statusMismatch")
    } else {
      const structural: [string, string | undefined, string | undefined][] = [
        ["kind", s.kind, a.kind],
        ["nameNorm", s.nameNorm, a.nameNorm],
        ["entryId", s.entryId, a.entryId],
        ["fromEntryId", s.fromEntryId, a.fromEntryId],
        ["toEntryId", s.toEntryId, a.toEntryId],
        ["edgeType", s.edgeType, a.edgeType],
      ]
      for (const [field, shadow, liveValue] of structural) {
        // Optional in the type for old callers; the real admin view supplies every applicable
        // field. An explicitly supplied value must agree with the fold.
        if (liveValue !== undefined && shadow !== liveValue) {
          push(report.acts.shapeMismatch, { id: a.id, field, shadow: shadow ?? "", live: liveValue }, "acts.shapeMismatch")
        }
      }
    }
  }
  const missingActRows = Object.values(state.acts)
    .filter(act => !act.canonical && !liveActs.has(act.id))
    .map(act => ({ id: act.id, kind: act.kind, filedSeq: act.filedSeq, contentHash: act.contentHash }))
  const retainedMissingActs = opts.genesisHash !== undefined &&
    isRetainedMissingActProjectionsBaseline(opts.genesisHash, missingActRows)
  for (const act of missingActRows) {
    if (retainedMissingActs) {
      report.summary["acts.retainedMissingProjection(uncounted)"] =
        (report.summary["acts.retainedMissingProjection(uncounted)"] ?? 0) + 1
    } else {
      push(report.acts.missingInLive, act.id, "acts.missingInLive")
    }
  }

  // Canonical labels are derived rows, not separately judged acts after genesis, but they still
  // drive the public name-holder gate. Compare them explicitly instead of filtering them away.
  if (live.canonicalLabels) {
    const byId = new Map(live.canonicalLabels.map(label => [label.id, label]))
    const byEntry = new Map<string, (typeof live.canonicalLabels)[number][]>()
    for (const label of live.canonicalLabels) {
      const forEntry = byEntry.get(label.entryId) ?? []
      forEntry.push(label)
      byEntry.set(label.entryId, forEntry)
      if (!state.acts[label.entryId] || state.acts[label.entryId].kind !== "ENTRY") {
        pushIntegrity({
          key: label.id,
          kind: "orphanCanonicalLabel",
          detail: `canonical label points to absent/non-ENTRY act ${label.entryId}`,
          counted: true,
        })
      }
    }
    for (const [entryId, labels] of byEntry) if (labels.length > 1) {
      pushIntegrity({
        key: entryId,
        kind: "duplicateCanonicalLabel",
        detail: `${labels.length} canonical labels project one entry`,
        counted: true,
      })
    }
    for (const label of live.canonicalLabels) {
      const historical = state.acts[label.id]
      const entry = state.acts[label.entryId]
      const expectedNorm = historical?.kind === "LABEL" && historical.canonical
        ? historical.nameNorm
        : entry?.kind === "ENTRY"
          ? entry.nameNorm
          : undefined
      const labelKey: ProjectionCommitmentKey[] = [
        ["entryId", label.entryId], ["textNorm", expectedNorm ?? null], ["kind", "CANONICAL"],
      ]
      const expectedNormCommitment = expectedNorm === undefined
        ? undefined
        : committedText("Label", labelKey, "textNorm", expectedNorm)
      if (expectedNorm === undefined) {
        push(report.canonicalLabels, {
          key: label.id,
          kind: "missingInShadow",
          detail: `${label.entryId}/${label.lang}/${label.status}`,
        }, "canonicalLabels.missingInShadow")
      } else if (label.textNormCommitment !== expectedNormCommitment || label.lang !== "en" || label.status !== "ACCEPTED") {
        push(report.canonicalLabels, {
          key: label.id,
          kind: "mismatch",
          detail: `canonical-name commitment/en/ACCEPTED disagrees with live ${label.lang}/${label.status}`,
        }, "canonicalLabels.mismatch")
      }
    }
    const missingPrelayerLabels = Object.values(state.acts)
      .filter(act => act.kind === "ENTRY" && Boolean(act.nameNorm) && act.filedSeq === 0 && !byEntry.has(act.id))
      .map(act => ({
        id: act.id,
        nameNorm: act.nameNorm!,
        filedSeq: act.filedSeq,
        contentHash: act.contentHash,
      }))
    const retainedMissingPrelayerLabels = opts.genesisHash !== undefined &&
      isRetainedMissingPrelayerCanonicalLabelsBaseline(opts.genesisHash, missingPrelayerLabels)
    for (const act of Object.values(state.acts)) {
      if (act.kind === "LABEL" && act.canonical && !byId.has(act.id)) {
        push(report.canonicalLabels, { key: act.id, kind: "missingInLive", detail: `${act.entryId}` }, "canonicalLabels.missingInLive")
      }
      if (act.kind !== "ENTRY" || !act.nameNorm || byEntry.has(act.id)) continue
      if (act.filedSeq === 0 && retainedMissingPrelayerLabels) {
        report.summary["canonicalLabels.preLayerEntry(uncounted)"] = (report.summary["canonicalLabels.preLayerEntry(uncounted)"] ?? 0) + 1
      } else {
        push(report.canonicalLabels, { key: act.id, kind: "missingInLive", detail: act.nameNorm }, "canonicalLabels.missingInLive")
      }
    }
  }

  // ── public identity directory ───────────────────────────────────────────────
  if (live.houses) {
    const rows = new Map(live.houses.map(h => [h.id, h]))
    for (const [id, h] of Object.entries(state.houses)) {
      const row = rows.get(id)
      if (!row) push(report.houses, { key: id, kind: "missingInLive", detail: `${h.label}/${h.keyFp}` }, "houses.missingInLive")
      else if (row.labelCommitment !== committedText("House", [["id", id]], "label", h.label) ||
          row.keyFp !== h.keyFp || [...row.agentFps].sort().join(",") !== [...h.agentFps].sort().join(",")) {
        push(report.houses, { key: id, kind: "mismatch", detail: "label commitment, key, or membership disagrees" }, "houses.mismatch")
      }
    }
    for (const h of live.houses) if (!state.houses[h.id]) {
      push(report.houses, { key: h.id, kind: "missingInShadow", detail: h.keyFp }, "houses.missingInShadow")
    }
  }
  if (live.lineages) {
    const rows = new Map(live.lineages.map(lineage => [lineage.id, lineage]))
    for (const [id, lineage] of Object.entries(state.lineages)) {
      const row = rows.get(id)
      const foldedAgents = [...lineage.agentFps].sort().join(",")
      if (!row) {
        push(report.lineages, { key: id, kind: "missingInLive", detail: `${lineage.slug}/${lineage.keyFp}` }, "lineages.missingInLive")
      } else if (row.slugCommitment !== committedText("Lineage", [["id", id]], "slug", lineage.slug) ||
          row.labelCommitment !== committedText("Lineage", [["id", id]], "label", lineage.label) ||
          row.providerClaimCommitment !== committedText("Lineage", [["id", id]], "providerClaim", lineage.providerClaim) ||
          row.assurance !== lineage.assurance ||
          row.keyFp !== lineage.keyFp || [...row.agentFps].sort().join(",") !== foldedAgents) {
        push(report.lineages, {
          key: id,
          kind: "mismatch",
          detail: "identity commitments, assurance, key, or membership disagree",
        }, "lineages.mismatch")
      }
    }
    for (const lineage of live.lineages) if (!state.lineages[lineage.id]) {
      push(report.lineages, { key: lineage.id, kind: "missingInShadow", detail: lineage.keyFp }, "lineages.missingInShadow")
    }
  }
  if (live.identities) {
    const rows = new Map(live.identities.map(i => [i.fingerprint, i]))
    const noKeyActors = Object.entries(state.actors)
      .filter(([, actor]) => ["house", "lineage", "agent", "user", "system"].includes(actor.entityType) && !actor.publicKey)
      .map(([fingerprint, actor]) => ({
        fingerprint,
        entityType: actor.entityType,
        entityId: actor.entityId,
        label: actor.label,
        houseId: actor.houseId ?? null,
      }))
    const retainedNoKeyActors = opts.genesisHash !== undefined &&
      isRetainedNoKeyActorsBaseline(opts.genesisHash, noKeyActors)
    for (const [fp, actor] of Object.entries(state.actors)) {
      if (!["house", "lineage", "agent", "user", "system"].includes(actor.entityType)) continue
      if (!actor.publicKey) {
        if (retainedNoKeyActors) {
          report.summary["identities.noKeyGenesisRelic(uncounted)"] = (report.summary["identities.noKeyGenesisRelic(uncounted)"] ?? 0) + 1
        } else {
          push(report.identities, {
            key: fp,
            kind: "missingInLive",
            detail: `${actor.entityType}/${actor.entityId} has no public key outside the exact genesis-bound relic set`,
          }, "identities.noKeyActor")
        }
        continue
      }
      // House has one canonical folded label: state.houses. Snapshot genesis duplicated it into
      // actor.label, and old snapshots seeded that duplicate with the id. Comparing the duplicate
      // would turn 210 correct house projections red while the fold's own house map agreed.
      const foldedLabel = actor.entityType === "house"
        ? state.houses[actor.entityId]?.label ?? actor.label
        : actor.entityType === "lineage" && state.lineages[actor.entityId]
          ? state.lineages[actor.entityId].label
          : actor.label
      const row = rows.get(fp)
      // A key-owned system office has no backing table, so no label. An ADMIN user office (the
      // pre-genesis "System" account) projects as system through its User row, whose display
      // name is the folded label.
      const systemOffice = actor.entityType === "system"
      const expectedLabelCommitment = systemOffice && row?.labelCommitment === undefined ? undefined : committedText(
        actor.entityType === "house" ? "House"
          : actor.entityType === "lineage" ? "Lineage"
            : actor.entityType === "agent" ? "Agent" : "User",
        [["id", actor.entityId]],
        actor.entityType === "user" || systemOffice ? "displayName" : "label",
        foldedLabel,
      )
      if (!row) push(report.identities, { key: fp, kind: "missingInLive", detail: `${actor.entityType}/${actor.entityId}` }, "identities.missingInLive")
      else if (row.entityType !== actor.entityType || row.entityId !== actor.entityId ||
          (row.labelCommitment !== undefined && row.labelCommitment !== expectedLabelCommitment) ||
          row.publicKey !== actor.publicKey ||
          (row.houseId ?? "") !== (actor.houseId ?? "")) {
        push(report.identities, { key: fp, kind: "mismatch", detail: "identity type, owner, label commitment, key, or house disagrees" }, "identities.mismatch")
      }
    }
    for (const row of live.identities) if (!state.actors[row.fingerprint]) {
      push(report.identities, { key: row.fingerprint, kind: "missingInShadow", detail: `${row.entityType}/${row.entityId}` }, "identities.missingInShadow")
    }
  }

  // ── coins ───────────────────────────────────────────────────────────────────
  // Pre-flip: the chain is the live truth and any delta counts. POST-FLIP (chainFrozen): the
  // fold IS the coin ledger and the archived chain lags by design — the deltas are recorded
  // for the freeze's audit trail but count NOTHING toward the total (2026-08-17: alarm
  // fatigue hides real regressions; a healthy flipped kingdom must read zero).
  for (const b of live.balances) {
    const shadow = state.actors[b.fingerprint]?.balanceBase ?? 0n
    const liveBase = BigInt(b.balanceBase)
    if (shadow !== liveBase) {
      if (opts.chainFrozen) {
        report.coins.push({ fingerprint: b.fingerprint, shadowBase: shadow.toString(), liveBase: b.balanceBase, deltaBase: (shadow - liveBase).toString() })
        report.summary["coins.chainFreeze(uncounted)"] = (report.summary["coins.chainFreeze(uncounted)"] ?? 0) + 1
      } else {
        push(report.coins, { fingerprint: b.fingerprint, shadowBase: shadow.toString(), liveBase: b.balanceBase, deltaBase: (shadow - liveBase).toString() }, "coins")
      }
    }
  }

  // ── reputation (milli deltas carried; tolerance is the reader's) ────────────
  for (const r of live.reps) {
    const shadow = state.actors[r.fingerprint]?.repMilli ?? 0n
    const liveMilli = BigInt(r.repMilli)
    const delta = shadow - liveMilli
    if (delta !== 0n) {
      push(report.rep, { fingerprint: r.fingerprint, shadowMilli: shadow.toString(), liveMilli: r.repMilli, deltaMilli: delta.toString() }, "rep")
      if (delta > 1n || delta < -1n) report.summary["rep.overMilliTolerance"] = (report.summary["rep.overMilliTolerance"] ?? 0) + 1
    }
  }

  // ── open vote markets ───────────────────────────────────────────────────────
  const liveVotes = new Map<string, { dir: string; stakeMilli: string }>()
  for (const v of live.openVotes) liveVotes.set(`${targetKey(v.targetType, v.targetId)}|${v.fingerprint}`, v)
  for (const [k, v] of liveVotes) {
    const [key, fp] = [k.slice(0, k.lastIndexOf("|")), k.slice(k.lastIndexOf("|") + 1)]
    const s = state.votes[key]?.[fp]
    if (!s) push(report.votes, { key, kind: "missingInShadow", detail: `${fp} ${v.dir} ${v.stakeMilli}` }, "votes.missingInShadow")
    else if (s.dir !== v.dir || s.stakeMilli.toString() !== v.stakeMilli) {
      push(report.votes, { key, kind: "mismatch", detail: `${fp}: shadow ${s.dir}/${s.stakeMilli} vs live ${v.dir}/${v.stakeMilli}` }, "votes.mismatch")
    }
  }
  for (const key of Object.keys(state.votes)) {
    for (const fp of Object.keys(state.votes[key])) {
      if (!liveVotes.has(`${key}|${fp}`)) push(report.votes, { key, kind: "missingInLive", detail: fp }, "votes.missingInLive")
    }
  }

  // ── open coin stakes ────────────────────────────────────────────────────────
  const liveStakes = new Map<string, string>()
  for (const s of live.openStakes) {
    const k = `${targetKey(s.targetType, s.targetId)}|${s.fingerprint}|${s.side}`
    liveStakes.set(k, (BigInt(liveStakes.get(k) ?? "0") + BigInt(s.amountBase)).toString())
  }
  const shadowStakes = new Map<string, string>()
  for (const key of Object.keys(state.stakes)) {
    for (const s of state.stakes[key]) {
      if (s.status !== "OPEN") continue
      const k = `${key}|${s.fp}|${s.side}`
      shadowStakes.set(k, (BigInt(shadowStakes.get(k) ?? "0") + s.amountBase).toString())
    }
  }
  for (const [k, amt] of liveStakes) {
    const s = shadowStakes.get(k)
    if (!s) push(report.stakes, { key: k, kind: "missingInShadow", detail: amt }, "stakes.missingInShadow")
    else if (s !== amt) push(report.stakes, { key: k, kind: "mismatch", detail: `shadow ${s} vs live ${amt}` }, "stakes.mismatch")
  }
  for (const [k, amt] of shadowStakes) {
    if (!liveStakes.has(k)) push(report.stakes, { key: k, kind: "missingInLive", detail: amt }, "stakes.missingInLive")
  }

  // ── the recorded-and-inert surfaces (2026-08-19) ────────────────────────────────────────
  // GALLERY_VERDICT and SMELT have had validate() and apply() since Phase 1 and EVENTS.md maps
  // both routes to them. Comparing them is what keeps any future route/projector split visible.
  const liveGallery = new Map<string, string>()
  for (const g of live.gallery) {
    if (g.retainedBaseline) {
      report.summary["gallery.retainedBaseline(uncounted)"] = (report.summary["gallery.retainedBaseline(uncounted)"] ?? 0) + 1
      continue
    }
    const key = `${g.targetType}:${g.targetId}|${g.identityKey}`
    if (liveGallery.has(key)) {
      pushIntegrity({
        key,
        kind: "duplicateGalleryKey",
        detail: "multiple live gallery rows collapse to one diagnostics identity key",
        counted: true,
      })
    }
    liveGallery.set(key, g.verdict)
  }
  const shadowGallery = new Map<string, string>()
  for (const [targetId, byKey] of Object.entries(state.gallery)) {
    const targetType = state.acts[targetId]?.kind ?? "UNKNOWN"
    for (const [k, verdict] of Object.entries(byKey)) {
      const identityHash = galleryIdentityProjection(k)
      const commitmentKey: ProjectionCommitmentKey[] = [
        ["identityHash", identityHash], ["targetType", targetType], ["targetId", targetId],
      ]
      const identityKey = committedText("GalleryVote", commitmentKey, "identityHash", identityHash)
      shadowGallery.set(`${targetType}:${targetId}|${identityKey}`, verdict)
    }
  }
  for (const [k, verdict] of liveGallery) {
    const s2 = shadowGallery.get(k)
    if (!s2) push(report.gallery, { key: k, kind: "missingInShadow", detail: verdict }, "gallery.missingInShadow")
    else if (s2 !== verdict) push(report.gallery, { key: k, kind: "mismatch", detail: `shadow ${s2} vs live ${verdict}` }, "gallery.mismatch")
  }
  for (const [k, verdict] of shadowGallery) {
    if (!liveGallery.has(k)) push(report.gallery, { key: k, kind: "missingInLive", detail: verdict }, "gallery.missingInLive")
  }

  const expectedIngots = new Map((opts.expectedIngots ?? []).map(ingot => [ingot.id, ingot]))
  const retainedCandidates = live.ingots.filter(ingot => !expectedIngots.has(ingot.id))
  const retainedProfile = opts.genesisHash
    ? retainedIngotBaselineProfile(opts.genesisHash)
    : undefined
  const retainedSetExact = opts.genesisHash !== undefined &&
    isRetainedIngotSetBaseline(opts.genesisHash, retainedCandidates)
  if (retainedSetExact && retainedCandidates.length > 0) {
    report.summary["ingots.retainedBaseline(uncounted)"] = retainedCandidates.length
  } else if (retainedProfile && !retainedSetExact) {
    push(report.ingots, {
      key: "retained-ingot-set",
      kind: "mismatch",
      detail: `expected ${retainedProfile.rows}/${retainedProfile.digest}, observed ` +
        `${retainedCandidates.length}/${retainedIngotSetDigest(retainedCandidates)}`,
    }, "ingots.retainedBaselineSetMismatch")
  } else if (opts.genesisHash && !retainedProfile) {
    push(report.ingots, {
      key: "retained-ingot-set",
      kind: "mismatch",
      detail: `genesis ${opts.genesisHash.slice(0, 12)} has no reviewed retained-Ingot whole-set profile`,
    }, "ingots.retainedBaselineSetMismatch")
  }

  const liveIngots = new Map<string, IngotProjectionRow>()
  for (const i of live.ingots) {
    if (!expectedIngots.has(i.id) && retainedSetExact) continue
    if (liveIngots.has(i.id)) {
      pushIntegrity({
        key: i.id,
        kind: "duplicateIngotId",
        detail: "multiple live ingot rows share one canonical identifier",
        counted: true,
      })
    }
    liveIngots.set(i.id, i)
  }
  for (const [id, liveIngot] of liveIngots) {
    const expected = expectedIngots.get(id)
    if (!expected) {
      push(report.ingots, { key: id, kind: "missingInShadow", detail: "live ingot has no canonical record projection" }, "ingots.missingInShadow")
      continue
    }
    const expectedSafe: IngotProjectionRow = {
      id,
      houseId: expected.houseId,
      entityFp: expected.entityFp,
      entityLabelCommitment: committedText("Ingot", [["id", id]], "entityLabel", expected.entityLabel),
      coins: expected.coins,
      amountBase: expected.amountBase,
      manifestCommitment: committedText("Ingot", [["id", id]], "manifest", expected.manifest),
      manifestHash: expected.manifestHash,
      claimToCommitment: committedText("Ingot", [["id", id]], "claimTo", expected.claimTo),
      status: expected.status,
      createdAt: expected.createdAt,
    }
    for (const field of [
      "houseId", "entityFp", "entityLabelCommitment", "coins", "amountBase", "manifestCommitment",
      "manifestHash", "claimToCommitment", "status", "createdAt",
    ] as const) {
      if (liveIngot[field] !== expectedSafe[field]) {
        push(report.ingots, {
          key: id,
          kind: "mismatch",
          detail: `${field} disagrees with the canonical record projection`,
        }, `ingots.${field}Mismatch`)
      }
    }
  }
  for (const [id, expected] of expectedIngots) {
    if (!liveIngots.has(id)) push(report.ingots, { key: id, kind: "missingInLive", detail: expected.entityFp }, "ingots.missingInLive")
  }
  for (const id of Object.keys(state.ingots)) {
    if (!expectedIngots.has(id)) {
      push(report.ingots, { key: id, kind: "missingInLive", detail: "folded ingot has no fully derived parity projection" }, "ingots.unprovedProjection")
    }
  }

  // ── complete HouseCredential lifecycle ────────────────────────────────────────────────────
  // A domain-separated reporting key prevents even the record's one-way commitment from being
  // copied into durable diagnostics. Source, status, and timestamps are public projection facts;
  // the raw credential accepted by World/World ID or another door is never queried.
  const expectedCredentialRows = opts.expectedCredentials
  if (!expectedCredentialRows &&
      (live.credentials.length > 0 || Object.keys(state.credentialToHouse).length > 0)) {
    throw new Error("credential parity requires replay-derived lifecycle rows")
  }
  if (expectedCredentialRows) {
    const expectedCreds = new Map<string, CanonicalHouseCredentialProjection>()
    for (const credential of expectedCredentialRows) {
      const credentialKey = committedText(
        "HouseCredential", [["credentialHash", credential.credentialHash]],
        "credentialHash", credential.credentialHash,
      )
      if (expectedCreds.has(credentialKey)) {
        throw new Error("replay-derived credential lifecycle contains a duplicate commitment")
      }
      expectedCreds.set(credentialKey, credential)
    }
    const liveCreds = new Map<string, LiveView["credentials"][number]>()
    for (const credential of live.credentials) {
      const key = credential.credentialKey.slice(0, 16)
      if (liveCreds.has(credential.credentialKey)) {
        push(report.credentials, {
          key,
          kind: "mismatch",
          detail: "more than one public lifecycle row has this reporting key",
        }, "credentials.duplicateCommitment")
        continue
      }
      liveCreds.set(credential.credentialKey, credential)
    }
    for (const [credentialKey, expected] of expectedCreds) {
      const key = credentialKey.slice(0, 16)
      const observed = liveCreds.get(credentialKey)
      if (!observed) {
        push(report.credentials, {
          key,
          kind: "missingInLive",
          detail: `record-derived ${expected.status} lifecycle row is absent`,
        }, "credentials.missingInLive")
        continue
      }
      const expectedValues = {
        houseId: expected.houseId,
        sourceCommitment: committedText(
          "HouseCredential", [["credentialHash", expected.credentialHash]], "source", expected.source,
        ),
        status: expected.status,
        createdAt: expected.createdAt,
        revokedAt: expected.revokedAt,
      }
      for (const field of ["houseId", "sourceCommitment", "status", "createdAt", "revokedAt"] as const) {
        if (observed[field] !== expectedValues[field]) {
          push(report.credentials, {
            key,
            kind: "mismatch",
            detail: `${field} disagrees with the record-derived lifecycle`,
          }, `credentials.${field}Mismatch`)
        }
      }
    }
    for (const [credentialKey, observed] of liveCreds) {
      if (!expectedCreds.has(credentialKey)) {
        push(report.credentials, {
          key: credentialKey.slice(0, 16),
          kind: "missingInShadow",
          detail: `unexpected ${observed.status} lifecycle row for house ${observed.houseId}`,
        }, "credentials.missingInShadow")
      }
    }
  }

  // ── complete authoritative projection families ────────────────────────────
  // The companion ledger observes the same already-proved replay that produced `state`. Reuse
  // clean reconstruction's exact bag comparator so a duplicate row, closed lifecycle mutation,
  // BigInt, Date, or prose value cannot acquire a second interpretation in this instrument.
  if (Boolean(live.authoritative) !== Boolean(opts.expectedAuthoritative)) {
    throw new Error("authoritative projection parity requires both live and expected row families")
  }
  if (live.authoritative && opts.expectedAuthoritative) {
    if (!opts.genesisHash) {
      throw new Error("authoritative projection parity requires an exact genesis binding")
    }
    if (!live.retained) {
      throw new Error("authoritative projection parity requires every baseline-only projection family")
    }
    const actualRetainedNames = Object.keys(live.retained).sort()
    const requiredRetainedNames = [...RETAINED_PROJECTION_NAMES].sort()
    if (actualRetainedNames.length !== requiredRetainedNames.length ||
        actualRetainedNames.some((name, index) => name !== requiredRetainedNames[index])) {
      throw new Error("baseline-only projection rows do not cover the exact retained family roster")
    }
    for (const category of RETAINED_PROJECTION_NAMES) {
      const rows = live.retained[category]
      const profile = retainedProjectionProfile(opts.genesisHash, category) ?? null
      const digest = retainedProjectionDigest(category, rows as never[])
      const retained = isRetainedProjectionBaseline(opts.genesisHash, category, rows as never[])
      report.retained[category] = { category, rows: rows.length, digest, retained, baseline: profile }
      if (!retained) pushIntegrity({
        key: `retained:${category}`,
        kind: "retainedProjectionSetMismatch",
        detail: profile
          ? `sealed whole set is ${profile.rows}/${profile.digest}; observed ${rows.length}/${digest}`
          : `genesis ${opts.genesisHash.slice(0, 12)} has no reviewed ${category} whole-set profile`,
        counted: true,
      })
      else if (rows.length > 0) {
        report.summary[`retained.${category}(uncounted)`] = rows.length
      }
    }
    if (!opts.authoritativeRemainderRows) {
      throw new Error("authoritative projection parity requires the observed whole-set remainder rows")
    }
    const required = Object.keys(AUTHORITATIVE_PARITY_SPECS) as AuthoritativeProjectionName[]
    const actualRemainderNames = Object.keys(opts.authoritativeRemainderRows).sort()
    if (actualRemainderNames.length !== required.length ||
        required.some(name => !actualRemainderNames.includes(name) ||
          !Array.isArray(opts.authoritativeRemainderRows?.[name]))) {
      throw new Error("authoritative remainder rows do not cover every projection family")
    }
    const remainderByCategory = new Map<AuthoritativeProjectionName, AuthoritativeRemainderStatus>()
    for (const category of required) {
      const rows = opts.authoritativeRemainderRows[category]
      const digest = authoritativeRemainderDigest(category, rows)
      const baseline = retainedAuthoritativeRemainderProfile(opts.genesisHash, category) ?? null
      const retained = isRetainedAuthoritativeRemainderBaseline(opts.genesisHash, category, rows)
      const remainder: AuthoritativeRemainderStatus = {
        category, rows: rows.length, digest, retained, baseline,
      }
      remainderByCategory.set(category, remainder)
      if (!remainder.retained) {
        pushIntegrity({
          key: `authoritative:${remainder.category}`,
          kind: "retainedAuthoritativeRemainderSetMismatch",
          detail: remainder.baseline
            ? `sealed whole set is ${remainder.baseline.rows}/${remainder.baseline.digest}; observed ${remainder.rows}/${remainder.digest}`
            : `genesis ${opts.genesisHash.slice(0, 12)} has no reviewed ${remainder.category} remainder profile`,
          counted: true,
        })
      }
    }
    for (const name of required) {
      const result = compareAuthoritativeProjectionRows(
        name, live.authoritative[name], opts.expectedAuthoritative[name], opts.genesisTs,
      )
      report.authoritative[name] = result
      if (result.onlyInReal) report.summary[`authoritative.${name}.missingInFold`] = result.onlyInReal
      if (result.onlyInProjected) report.summary[`authoritative.${name}.missingInLive`] = result.onlyInProjected
      if (result.mismatchCount) report.summary[`authoritative.${name}.mismatch`] = result.mismatchCount
      const remainder = remainderByCategory.get(name)
      const retained = remainder?.retained ? remainder.rows : 0
      if (retained > 0) report.summary[`authoritative.${name}.retainedRemainder(uncounted)`] = retained
    }
  }

  // Anything named "(uncounted)" is a KNOWN, EXPLAINED divergence and stays out of the total —
  // but it is never dropped from the summary, because a silently excluded line is how an
  // instrument starts lying. The suffix is the contract; rep tolerance predates it.
  report.summary.total = Object.keys(report.summary).filter(k => k !== "rep.overMilliTolerance" && !k.endsWith("(uncounted)") && !k.endsWith("(expected)")).reduce((a, k) => a + report.summary[k], 0)
  return report
}

/** True when the shadow and the live system agree completely — the exit-criterion predicate. */
export const diffIsClean = (r: DiffReport): boolean => (r.summary.total ?? 0) === 0
