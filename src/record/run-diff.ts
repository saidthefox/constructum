import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { join, resolve, sep } from "node:path"
import { PrismaClient } from "@prisma/client"
import type { AnyEventEnvelope } from "../core/types"
import type { ProtocolV2RulesetAuthorizationEvidence } from "../core/ruleset-policy"
import { databaseInstanceId } from "../lib/databaseInstance"
import {
  rebuildCoinAssayWithProof,
  type CoinEffectCompatibilityProfile,
  type GovernanceBedrockCommitment,
} from "../projector/coin-assay"
import {
  applyHouseCredentialFact,
  assertHouseCredentialProjectionMatchesFold,
  canonicalHouseCredentialProjection,
  genesisHouseCredentialClaims,
  type HouseCredentialProjection,
} from "../projector/house-credentials"
import type { TransitionCompatibility } from "../verifier/transition-compatibility"
import { assertDiagnosticsCapability } from "./diagnostics-capability"
import { stateFromJson } from "./codec"
import { diffIsClean, diffStates, type ExpectedIngotProjection, type LiveView } from "./diff"
import { expectedIngotAtSmelt } from "./ingot-projection"
import { ingotManifestProfilesForRecord, type IngotManifestProfile } from "../projector/ingot-manifest-profiles"
import { assertRuntimeDialShape, dialDrift } from "./liveDials"
import { assertExactRuntimeCut, type RuntimeHead } from "./runtime-binding"
import {
  authoritativeRemainderDigest,
  isRetainedAuthoritativeRemainderBaseline,
  isRetainedGalleryBaseline,
  retainedAuthoritativeRemainderProfile,
  type AuthoritativeRemainderName,
} from "./retained-projection-baselines"
import {
  buildIdentityProjection,
  buildOpenVoteProjection,
} from "./projection-view"
import {
  AuthoritativeProjectionLedger,
  partitionAuthoritativeProjectionRows,
  type AuthoritativeProjectionRows,
} from "./authoritative-projection"
import type {
  AgentProjectionRow,
  AspectProjectionRow,
  ChainKeyProjectionRow,
  ChallengeProjectionRow,
  CoherenceFlagProjectionRow,
  CorrectionProjectionRow,
  ContributionProjectionRow,
  DefinitionProjectionRow,
  EdgeProjectionRow,
  EntryFacetProjectionRow,
  EntryProjectionRow,
  FacetProjectionRow,
  GalleryVoteProjectionRow,
  HoldbackProjectionRow,
  HouseCredentialProjectionRow,
  HouseProjectionRow,
  IngotProjectionRow,
  JudgeVoteProjectionRow,
  JudgeVoteRevisionProjectionRow,
  LabelProjectionRow,
  LegacyVoteProjectionRow,
  LineageProjectionRow,
  NudgeProjectionRow,
  PredictionProjectionRow,
  RaidProjectionRow,
  RetainedProjectionRows,
  RollProjectionRow,
  RoundProjectionRow,
  StakeProjectionRow,
  UntanglingResultProjectionRow,
  UserProjectionRow,
} from "./projection-snapshot"

/**
 * The sealed projection-parity instrument: proves and folds the canonical log, then diffs it
 * against one cursor-bound PostgreSQL snapshot — acts, reputation, open vote markets, open coin
 * stakes, identities, credentials, Gallery verdicts, canonical labels, and complete ingots.
 * Reports go to a separately writable diagnostics directory; the record tree stays read-only.
 * Run as a one-shot CLI outside the web process. The verdict covers BOTH the live projected facts
 * and the RULES — a dial lit on one side and absent on the other is drift, and
 * drift fails the diff, because an instrument that can disagree quietly is worse than none.
 *
 * Only the genesis-bound, independently reviewed pre-record keyless vote baseline may be
 * excluded. Any other voter without a usable key is projection-integrity drift and fails the
 * verdict; the retained exclusion count rides in the response, never hidden.
 */

export interface ShadowDiffResult {
  clean: boolean
  releaseId: string
  generatedAt: string
  atSeq: number
  atHash: string
  databaseInstance: string
  events: number
  summary: Record<string, number>
  dialDrift?: unknown[]
  rulesetAuthorization: ProtocolV2RulesetAuthorizationEvidence
  transitionCompatibilities: TransitionCompatibility[]
  coinEffectCompatibilities: CoinEffectCompatibilityProfile[]
  ingotManifestProfiles: IngotManifestProfile[]
  bedrockCommitment: GovernanceBedrockCommitment
  keylessVotersExcluded: number
  authoritativeRemainders: AuthoritativeRemainderEvidence[]
  report: string
}

export interface AuthoritativeRemainderEvidence {
  category: AuthoritativeRemainderName
  rows: number
  digest: string
  retained: boolean
  baseline: { rows: number; digest: string } | null
}

export interface ShadowDiffOptions {
  databaseUrl?: string
  recordDir?: string
  reportDir?: string
  rulesetRoot?: string
  releaseId: string
  runtimeDials: Record<string, unknown>
  expectedRuntime: RuntimeHead
}

type CursorRow = { seq: number; eventHash: string }

function acquireDiffLock(dir: string): () => void {
  const path = join(dir, ".shadow-diff-lock")
  try {
    mkdirSync(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
    if (Date.now() - statSync(path).mtimeMs <= 60 * 60_000) {
      throw new Error(`shadow diff already running (lock ${path})`)
    }
    rmdirSync(path)
    mkdirSync(path)
  }
  return () => {
    try { rmdirSync(path) } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err
    }
  }
}

function writeJsonAtomic(path: string, value: unknown): void {
  const pending = `${path}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(pending, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 })
    renameSync(pending, path)
  } catch (error) {
    try { unlinkSync(pending) } catch { /* no completed temporary file */ }
    throw error
  }
}

/** Capture every diagnostics projection family and the cursor in one read-only MVCC cut. */
export async function captureDiagnosticsProjectionSnapshot(prisma: PrismaClient) {
  // Capture every projected table and the cursor in ONE MVCC snapshot. The writer advances its
  // rows and cursor in the same transaction, so this names an exact record cut even while fleet
  // traffic continues. Folding before these queries created an 80-second ragged window where a
  // healthy database looked ahead of the older fold.
  return prisma.$transaction(async tx => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY")
      const mode = await tx.$queryRawUnsafe<Array<{ transaction_read_only: string }>>("SHOW transaction_read_only")
      if (mode.length !== 1 || mode[0].transaction_read_only !== "on") {
        throw new Error("diagnostics database transaction is not read-only")
      }
      await tx.$executeRawUnsafe("SET LOCAL search_path = pg_catalog")
      await assertDiagnosticsCapability(tx)
      const instance = await databaseInstanceId(tx)
      // Fixed SQL projections make the role grant auditable column-for-column. Prisma's model
      // hydration may add primary keys even under an explicit `select`, which both widened the
      // intended capability and caused a real permission failure during the release rehearsal.
      const [entries, definitions, edges, labels, chainKeys, agents, users, houses, lineages,
        voteRows, stakeRows, galleryVotes, challengeRows, raidRows, holdbackRows, nudgeRows,
        flagRows, revisionRows, contributionRows, ingotRows, credentialRows, facets, entryFacets,
        legacyVotes, rounds, rolls, predictions, aspects, untanglingResults, correctionRows, cursorRows] = await Promise.all([
        tx.$queryRaw<EntryProjectionRow[]>`SELECT * FROM public."systema_diagnostics_entry"`,
        tx.$queryRaw<DefinitionProjectionRow[]>`SELECT * FROM public."systema_diagnostics_definition"`,
        tx.$queryRaw<EdgeProjectionRow[]>`SELECT * FROM public."systema_diagnostics_edge"`,
        tx.$queryRaw<LabelProjectionRow[]>`SELECT * FROM public."systema_diagnostics_label"`,
        tx.$queryRaw<ChainKeyProjectionRow[]>`SELECT * FROM public."systema_diagnostics_chain_key"`,
        tx.$queryRaw<AgentProjectionRow[]>`SELECT * FROM public."systema_diagnostics_agent"`,
        tx.$queryRaw<UserProjectionRow[]>`SELECT * FROM public."systema_diagnostics_user"`,
        tx.$queryRaw<HouseProjectionRow[]>`SELECT * FROM public."systema_diagnostics_house"`,
        tx.$queryRaw<LineageProjectionRow[]>`SELECT * FROM public."systema_diagnostics_lineage"`,
        tx.$queryRaw<JudgeVoteProjectionRow[]>`SELECT * FROM public."systema_diagnostics_judge_vote"`,
        tx.$queryRaw<StakeProjectionRow[]>`SELECT * FROM public."systema_diagnostics_stake"`,
        tx.$queryRaw<GalleryVoteProjectionRow[]>`SELECT * FROM public."systema_diagnostics_gallery_vote"`,
        tx.$queryRaw<ChallengeProjectionRow[]>`SELECT * FROM public."systema_diagnostics_challenge"`,
        tx.$queryRaw<RaidProjectionRow[]>`SELECT * FROM public."systema_diagnostics_raid"`,
        tx.$queryRaw<HoldbackProjectionRow[]>`SELECT * FROM public."systema_diagnostics_holdback"`,
        tx.$queryRaw<NudgeProjectionRow[]>`SELECT * FROM public."systema_diagnostics_nudge"`,
        tx.$queryRaw<CoherenceFlagProjectionRow[]>`SELECT * FROM public."systema_diagnostics_coherence_flag"`,
        tx.$queryRaw<JudgeVoteRevisionProjectionRow[]>`SELECT * FROM public."systema_diagnostics_judge_vote_revision"`,
        tx.$queryRaw<ContributionProjectionRow[]>`SELECT * FROM public."systema_diagnostics_contribution"`,
        tx.$queryRaw<IngotProjectionRow[]>`SELECT * FROM public."systema_diagnostics_ingot"`,
        tx.$queryRaw<HouseCredentialProjectionRow[]>`SELECT * FROM public."systema_diagnostics_house_credential"`,
        tx.$queryRaw<FacetProjectionRow[]>`SELECT * FROM public."systema_diagnostics_facet"`,
        tx.$queryRaw<EntryFacetProjectionRow[]>`SELECT * FROM public."systema_diagnostics_entry_facet"`,
        tx.$queryRaw<LegacyVoteProjectionRow[]>`SELECT * FROM public."systema_diagnostics_vote"`,
        tx.$queryRaw<RoundProjectionRow[]>`SELECT * FROM public."systema_diagnostics_round"`,
        tx.$queryRaw<RollProjectionRow[]>`SELECT * FROM public."systema_diagnostics_roll"`,
        tx.$queryRaw<PredictionProjectionRow[]>`SELECT * FROM public."systema_diagnostics_prediction"`,
        tx.$queryRaw<AspectProjectionRow[]>`SELECT * FROM public."systema_diagnostics_aspect"`,
        tx.$queryRaw<UntanglingResultProjectionRow[]>`SELECT * FROM public."systema_diagnostics_untangling_result"`,
        tx.$queryRaw<CorrectionProjectionRow[]>`SELECT * FROM public."systema_diagnostics_correction"`,
        tx.$queryRaw<CursorRow[]>`SELECT "seq", "eventHash" FROM public."systema_diagnostics_projection_cursor" WHERE "name" = 'canonical'`,
      ])
      return {
        instance, entries, definitions, edges, labels, chainKeys, agents, users, houses, lineages,
        voteRows, stakeRows, galleryVotes, challengeRows, raidRows, holdbackRows, nudgeRows,
        flagRows, revisionRows, contributionRows, ingotRows, credentialRows, facets, entryFacets,
        legacyVotes, rounds, rolls, predictions, aspects, untanglingResults, correctionRows,
        cursor: cursorRows[0] ?? null,
      }
    // The complete production view is intentionally exhaustive and currently tens of megabytes.
    // Keep one bounded MVCC cut long enough to read every family on slower release hosts; timeout
    // still fails closed, while the outer one-shot service supplies the harder wall-clock limit.
    }, { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 180_000 })
}

export type DiagnosticsProjectionSnapshot = Awaited<ReturnType<typeof captureDiagnosticsProjectionSnapshot>>

/**
 * Fold the exact record prefix named by a diagnostics snapshot and pair it with the live rows. The
 * shadow diff and the authoritative projection repair share this one construction, so they can
 * never disagree about which rows the record owns.
 */
export async function buildAuthoritativeParity(
  databaseSnapshot: DiagnosticsProjectionSnapshot,
  input: { eventsPath: string; sidecar: string; rulesetRoot?: string },
) {
  const { eventsPath, sidecar } = input
  const { entries, definitions, edges, labels, chainKeys, agents, users, houses, lineages, voteRows,
    stakeRows, galleryVotes, challengeRows, raidRows, holdbackRows, nudgeRows, flagRows,
    revisionRows, contributionRows, correctionRows, cursor } = databaseSnapshot
  if (!cursor) throw new Error("projection cursor is absent; cannot name a coherent diff cut")

  // Replay IS the proof, but replay only through the exact cursor captured with the live view.
  const record = readFileSync(/* turbopackIgnore: true */ eventsPath, "utf8").trim().split("\n").map(l => JSON.parse(l) as AnyEventEnvelope)
  const events = record.slice(0, cursor.seq + 1)
  const head = events[events.length - 1]
  if (!head || head.seq !== cursor.seq || head.hash !== cursor.eventHash) {
    throw new Error(`projection cursor ${cursor.seq}/${cursor.eventHash} is not the canonical record cut`)
  }
  const snapshot = typeof events[0].payload.stateHash === "string" ? stateFromJson(readFileSync(/* turbopackIgnore: true */ sidecar, "utf8")) : undefined
  const rulesetRoot = input.rulesetRoot ?? join(process.cwd(), "rulesets")
  const genesisTs = new Date(events[0].ts)
  const genesisHash = events[0].hash
  const identityProjection = buildIdentityProjection({
    chainKeys, agents, users, houses, lineages, genesisTs, genesisHash,
  })
  const { fpOf } = identityProjection
  const voteProjection = buildOpenVoteProjection(
    voteRows.filter(row => row.status === "OPEN"), fpOf, genesisTs, genesisHash,
  )
  identityProjection.issues.push(...voteProjection.issues)
  const keylessVoters = voteProjection.historicalKeyless
  let authoritativeLedger: AuthoritativeProjectionLedger | undefined
  let expectedCredentialClaims = new Map<string, HouseCredentialProjection>()
  const rebuiltAssay = await rebuildCoinAssayWithProof(events, snapshot, rulesetRoot, {
    onGenesis: genesisState => {
      authoritativeLedger = new AuthoritativeProjectionLedger(genesisState)
      expectedCredentialClaims = genesisHouseCredentialClaims(genesisState)
    },
    onFact: ({ event, outcome, state: stateAfter }) => {
      if (!authoritativeLedger) throw new Error("authoritative projection ledger missed genesis")
      authoritativeLedger.observe(event, outcome, stateAfter)
      applyHouseCredentialFact(expectedCredentialClaims, event)
    },
  })
  if (!rebuiltAssay) {
    throw new Error("selected bedrock manifest does not commit to this canonical record genesis")
  }
  const replay = rebuiltAssay.replay
  const { state } = replay
  if (!authoritativeLedger) throw new Error("authoritative projection ledger was not initialized")
  const expectedAuthoritative = authoritativeLedger.finish(state)
  const expectedCredentialRows = [...expectedCredentialClaims.values()]
  assertHouseCredentialProjectionMatchesFold(expectedCredentialRows, state)
  const expectedCredentials = canonicalHouseCredentialProjection(expectedCredentialRows)
  const ingotManifestProfiles = ingotManifestProfilesForRecord(events)
  const expectedIngots = new Map<string, ExpectedIngotProjection>()
  for (const event of events) {
    if (event.kind !== "SMELT") continue
    const expected = expectedIngotAtSmelt(state, event, rebuiltAssay.assay, {
      recordGenesisHash: events[0].hash,
    })
    if (expectedIngots.has(expected.id)) throw new Error(`duplicate canonical SMELT id ${expected.id}`)
    expectedIngots.set(expected.id, expected)
  }
  const actorOf = (agentId: string | null, userId: string | null): string | null =>
    agentId && !userId ? fpOf.get(`agent:${agentId}`) ?? null
      : userId && !agentId ? fpOf.get(`user:${userId}`) ?? null
        : null
  const liveAuthoritativeAll: AuthoritativeProjectionRows = {
    entry: entries.map(row => ({ ...row })),
    definition: definitions.map(row => ({ ...row })),
    edge: edges.map(row => ({ ...row })),
    label: labels.map(row => ({
      ...row,
      recordId: row.kind === "CANONICAL" ? null : row.id,
    })),
    challenge: challengeRows.map(row => ({ ...row })),
    raid: raidRows.map(row => ({ ...row })),
    holdback: holdbackRows.map(row => ({ ...row })),
    nudge: nudgeRows.map(row => ({ ...row })),
    coherenceFlag: flagRows.map(row => ({
      ...row,
      actor: actorOf(row.agentId, row.userId),
    })),
    contribution: contributionRows.map(row => ({ ...row })),
    judgeVoteRevision: revisionRows.map(row => ({
      ...row,
      actor: actorOf(row.agentId, row.userId),
    })),
    judgeVote: voteRows.map(row => ({
      ...row,
      actor: actorOf(row.agentId, row.userId),
    })),
    stake: stakeRows.map(row => ({
      ...row,
      actor: row.fingerprint,
    })),
    galleryVote: galleryVotes.map(row => ({ ...row })),
    house: houses.map(row => ({ ...row })),
    lineage: lineages.map(row => ({ ...row })),
    agent: agents.map(row => ({ ...row })),
    user: users.map(row => ({ ...row })),
    correction: correctionRows.map(row => ({ ...row })),
  }
  const authoritativePartition = partitionAuthoritativeProjectionRows(
    liveAuthoritativeAll,
    expectedAuthoritative,
    genesisTs,
  )
  const liveAuthoritative = authoritativePartition.compared
  return {
    cursor, events, genesisTs, genesisHash, identityProjection, voteProjection, keylessVoters, rebuiltAssay, replay,
    state, expectedAuthoritative, expectedCredentials, ingotManifestProfiles, expectedIngots,
    liveAuthoritativeAll, authoritativePartition, liveAuthoritative,
  }
}

export async function runShadowDiff(
  maxPerCategory: number,
  options: ShadowDiffOptions,
): Promise<ShadowDiffResult> {
  const dir = options.recordDir ?? process.env.SHADOW_LOG_DIR ?? "/shadow"
  const reportDir = options.reportDir ?? process.env.SHADOW_DIFF_REPORT_DIR
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL
  if (!reportDir) throw new Error("SHADOW_DIFF_REPORT_DIR is required")
  if (!databaseUrl) throw new Error("a diagnostics DATABASE_URL is required")
  if (!/^[0-9a-f]{64}$/.test(options.releaseId)) throw new Error("a lowercase sha256 release id is required")
  assertRuntimeDialShape(options.runtimeDials)
  if (!existsSync(dir) || lstatSync(dir).isSymbolicLink()) {
    throw new Error("record directory must be an existing non-symlink directory")
  }
  if (!existsSync(reportDir) || lstatSync(reportDir).isSymbolicLink()) {
    throw new Error("report directory must be an existing non-symlink directory")
  }
  const recordRoot = realpathSync(dir)
  const outputRoot = realpathSync(reportDir)
  if (outputRoot === recordRoot ||
      resolve(outputRoot).startsWith(`${resolve(recordRoot)}${sep}`) ||
      resolve(recordRoot).startsWith(`${resolve(outputRoot)}${sep}`)) {
    throw new Error("shadow-diff reports and canonical record must be disjoint trees")
  }
  const eventsPath = join(/* turbopackIgnore: true */ dir, "events.jsonl")
  if (!existsSync(/* turbopackIgnore: true */ eventsPath) ||
      !lstatSync(/* turbopackIgnore: true */ eventsPath).isFile() ||
      lstatSync(/* turbopackIgnore: true */ eventsPath).isSymbolicLink()) {
    throw new Error("canonical event record is absent — restore or initialize an explicit fixture")
  }
  const sidecar = join(/* turbopackIgnore: true */ dir, "genesis-state.json")
  if (!existsSync(/* turbopackIgnore: true */ sidecar) ||
      !lstatSync(/* turbopackIgnore: true */ sidecar).isFile() ||
      lstatSync(/* turbopackIgnore: true */ sidecar).isSymbolicLink()) {
    throw new Error("canonical genesis sidecar is absent or unsafe")
  }
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } }, log: ["error"] })
  const release = acquireDiffLock(reportDir)
  try {

  const databaseSnapshot = await captureDiagnosticsProjectionSnapshot(prisma)
  const { entries, definitions, edges, labels, stakeRows, galleryVotes, ingotRows, credentialRows,
    facets, entryFacets, legacyVotes, rounds, rolls, predictions, aspects, untanglingResults } = databaseSnapshot
  const { cursor, events, genesisTs, genesisHash, identityProjection, voteProjection, keylessVoters, rebuiltAssay, replay, state,
    expectedAuthoritative, expectedCredentials, ingotManifestProfiles, expectedIngots, authoritativePartition,
    liveAuthoritative } = await buildAuthoritativeParity(databaseSnapshot, {
    eventsPath, sidecar, ...(options.rulesetRoot ? { rulesetRoot: options.rulesetRoot } : {}),
  })
  const authoritativeRemainders = (Object.keys(authoritativePartition.retainedRemainder) as AuthoritativeRemainderName[])
    .map(category => {
      const rows = authoritativePartition.retainedRemainder[category]
      const retained = isRetainedAuthoritativeRemainderBaseline(genesisHash, category, rows)
      return {
        category,
        rows: rows.length,
        digest: authoritativeRemainderDigest(category, rows),
        retained,
        baseline: retainedAuthoritativeRemainderProfile(genesisHash, category) ?? null,
      }
    })

  const view: LiveView = {
    acts: [
      ...entries.map(e => ({ id: e.id, kind: "ENTRY", status: e.status })),
      ...definitions.map(d => ({ id: d.id, kind: "DEFINITION", status: d.status, entryId: d.entryId })),
      ...edges.map(g => ({ id: g.id, kind: "EDGE", status: g.status, fromEntryId: g.fromEntryId, toEntryId: g.toEntryId, edgeType: g.edgeType })),
      // CANONICAL label rows are a read-model projection of the name carried by the entry act.
      // They are compared separately below rather than pretending they are independent acts.
      ...labels.filter(l => l.kind !== "CANONICAL").map(l => ({
        id: l.id, kind: "LABEL", status: l.status, entryId: l.entryId,
      })),
    ],
    canonicalLabels: labels.filter(label => label.kind === "CANONICAL").map(label => ({
      id: label.id,
      entryId: label.entryId,
      textNormCommitment: label.textNormCommitment,
      lang: label.lang,
      status: label.status,
    })),
    houses: identityProjection.houses,
    lineages: identityProjection.lineages,
    identities: identityProjection.identities,
    projectionIntegrity: identityProjection.issues,
    // The archived Chain is not the live coin projection after the log cutover. Comparing it here
    // only produced deliberately uncounted noise; canonical balances are proved by record replay
    // plus the genesis-bound lot assay after every fact.
    balances: [],
    reps: identityProjection.reps,
    openVotes: voteProjection.votes,
    openStakes: stakeRows.filter(row => row.status === "OPEN").map(s => ({
      targetType: s.targetType, targetId: s.targetId, fingerprint: s.fingerprint,
      side: s.side, amountBase: s.amount,
    })),
    // Rows written before GENESIS are pre-log-era history the importer never carried — real,
    // but not the log's to account for. Anything AFTER genesis that the fold has never heard of
    // is a route still writing around the door, and that is what these two lines exist to show.
    gallery: galleryVotes.map(g => ({
      targetType: g.targetType,
      targetId: g.targetId,
      identityKey: g.identityKey,
      verdict: g.verdict,
      retainedBaseline: isRetainedGalleryBaseline(genesisHash, {
        id: g.id,
        targetType: g.targetType,
        targetId: g.targetId,
        verdict: g.verdict,
        createdAt: g.createdAt,
      }),
    })),
    ingots: ingotRows,
    // The diagnostics role never receives raw HouseAlias nullifiers. This public projection already
    // contains exactly the one-way hashes carried by the record.
    credentials: credentialRows,
    authoritative: liveAuthoritative,
    retained: {
      facet: facets,
      entryFacet: entryFacets,
      legacyVote: legacyVotes,
      round: rounds,
      roll: rolls,
      prediction: predictions,
      aspect: aspects,
      untanglingResult: untanglingResults,
    } satisfies RetainedProjectionRows,
  }

  // Do the two kingdoms agree on what the RULES are, before asking whether they agree on the
  // facts? A dial that is lit on one side and dormant on the other produces divergence that
  // looks like a spec bug and is not one — and it can also produce NO divergence at all until
  // the first act that touches the rule, which is worse. Both of 2026-08-12's silent failures
  // were exactly this shape, so parity is now a first-class part of the verdict.
  const drift = dialDrift(state.dials as Record<string, unknown>, options.runtimeDials)
  const report = diffStates(state, view, {
    maxPerCategory,
    chainFrozen: true,
    genesisHash,
    genesisTs,
    expectedIngots: [...expectedIngots.values()],
    expectedCredentials,
    expectedAuthoritative,
    authoritativeRemainderRows: authoritativePartition.retainedRemainder,
  })
  const clean = diffIsClean(report) && drift.length === 0
  const cut = {
    atSeq: report.atSeq,
    atHash: cursor.eventHash,
    databaseInstance: databaseSnapshot.instance,
  }
  // Bind before publishing either detailed or latest evidence. A health/head race or a wrong
  // loopback database must not leave behind a fresh clean report from a run the wrapper rejects.
  assertExactRuntimeCut(cut, options.expectedRuntime)
  const generatedAt = new Date().toISOString()
  const path = join(/* turbopackIgnore: true */ reportDir, `diff-${generatedAt.replace(/[:.]/g, "-")}.json`)
  if (existsSync(/* turbopackIgnore: true */ path)) {
    throw new Error("refusing to replace an existing detailed shadow-diff report")
  }
  const detailed = {
    ...report,
    clean,
    releaseId: options.releaseId,
    generatedAt,
    atHash: cut.atHash,
    databaseInstance: cut.databaseInstance,
    events: events.length,
    dialDrift: drift,
    rulesetAuthorization: replay.verdict.rulesetAuthorization,
    transitionCompatibilities: replay.transitionCompatibilities,
    coinEffectCompatibilities: rebuiltAssay.coinEffectCompatibilities,
    ingotManifestProfiles,
    bedrockCommitment: rebuiltAssay.bedrockCommitment,
    keylessVotersExcluded: keylessVoters,
    authoritativeRemainders,
  }
  writeJsonAtomic(/* turbopackIgnore: true */ path, detailed)

  const result: ShadowDiffResult = {
    clean,
    releaseId: options.releaseId,
    generatedAt,
    ...cut,
    events: events.length,
    summary: report.summary,
    ...(drift.length ? { dialDrift: drift } : {}),
    rulesetAuthorization: replay.verdict.rulesetAuthorization,
    transitionCompatibilities: replay.transitionCompatibilities,
    coinEffectCompatibilities: rebuiltAssay.coinEffectCompatibilities,
    ingotManifestProfiles,
    bedrockCommitment: rebuiltAssay.bedrockCommitment,
    keylessVotersExcluded: keylessVoters,
    authoritativeRemainders,
    report: path,
  }
  if (clean) {
    // This full proof survives later red attempts and ordinary bounded retention. It is replaced
    // only by a newer clean run, never by an error or divergence.
    writeJsonAtomic(join(/* turbopackIgnore: true */ reportDir, "diff-last-clean.json"), detailed)
  }
  const latest = join(/* turbopackIgnore: true */ reportDir, "diff-latest.json")
  writeJsonAtomic(/* turbopackIgnore: true */ latest, result)
  return result
  } finally {
    release()
    await prisma.$disconnect()
  }
}
