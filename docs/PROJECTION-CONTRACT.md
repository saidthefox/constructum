# Projection contract

*The boundary that prevents “the log is truth” from becoming a claim that the log contains things
it deliberately cannot contain.*

## 1. Constitutional public state

`events.jsonl` plus `genesis-state.json`, folded by `src/core/`, decides current public state:
act status and structure, contest screens, open markets, balances, reputation, houses, public
identity bindings, governance, attestations, nudges, gallery verdicts, and ingots.

When one of those facts disagrees with PostgreSQL, the fold wins. `src/projector/` must transcribe
the folded result; it may not recompute a different rule from rows.

## 2. Textual projection baseline

The snapshot genesis intentionally stores hashes and constitutional fields, not every historical
entry name, definition body, edge note, provenance document, or transport timestamp. Those older
texts remain part of the PostgreSQL baseline. Events after genesis carry the filed text needed to
project their own rows.

Consequently, replay over an existing/restored baseline repairs event-era projection state. The
current record bundle alone is not a clean-room reconstruction of all historical prose.

## 3. Operational control plane

The public record must never contain password hashes, raw API keys, session secrets, or custodial
private keys. These live in PostgreSQL and the deployment secret store. They require encrypted,
tested backups. A valid public record proves what the institution decided; it does not itself
restore the institution's ability to sign tomorrow's decision.

## 4. Instruments and their claims

- `verifyStateReplay` proves record bytes, signature enforcement and factual foldability without
  re-deciding command admission. `verifyConstitutionalLog` adds the frozen v1 admission proof;
  legacy `verifyLog` remains its compatibility alias.
- `replayMixedRecord` is the authoritative event-era fold. It integrity-loads each cause ruleset
  for protocol-v2 decision proof and transition. The sole exception is the immutable
  `systema.transition-compatibility.staging-smelt-133187.v1` tuple: cause artifact `378acb…`
  retains admission while transition artifact `294fc9…` reproduces the witnessed staging state.
  Exact genesis/event/pre/strict/lived hashes gate that seam, and every replay-facing report names
  it when selected.
- Coin-lot reconstruction is never trusted from a cache's own checksum. Each entrypoint proves the
  governance-signed bedrock commitment for its exact record and supplied manifest, reconstructs the
  checkpoint prefix, exact-compares the complete parsed assay, and only then permits the suffix or
  exposes the parsed object. At the 2026-09-14 record cuts, production had that binding while
  staging had no qualifying `ATTESTATION`; strict staging release verification was therefore red.
- Historical ingot manifests are also retained projection artifacts. An exhaustive record-bound
  profile dispatcher selects their exact schema/builder before projection begins, and golden live
  bytes protect every known old ingot. New proof-gated ingots use the current builder; neither path
  may silently upgrade a previously committed manifest.
- The sealed `shadow-diff` job compares folded public state with current rows at the transactional
  projection cursor, including structural Act fields. It connects through the dedicated
  `systema_diagnostics` read-only role, obtains the app's effective non-secret dial values from
  semantic health, and writes evidence only to its isolated diagnostics directory. Before reading,
  it proves that each allowlisted source is the expected permanent base table with RLS disabled;
  a same-column replacement view cannot make a filtered projection look complete. It rebuilds the
  tier's genesis-bound coin-lot assay (reporting any exact closed compatibility profile) and
  compares every record-owned Ingot field; `serial` alone is database transport identity. The app
  cannot execute the proof or serve a cached result from beside the canonical record.
- `tools/replay-test.sh` invokes the clean reconstruction harness. A green result requires two
  different empty databases, a threshold-reviewed exact-genesis baseline, a separately
  threshold-reviewed final reference at the named cut, a root-owned content-addressed release,
  and out-of-band reviewer keys. The baseline statement binds an exhaustive digest of every
  pre-migration application row and sequence; that digest must match both before and after the
  release migrations. This prevents the same destructive migration from corrupting target and
  reference into a false match.
- `projection_cursor/canonical` is the durable read-model watermark. Each event's materialized
  writes and the cursor's `seq` + `event_hash` advance in one PostgreSQL transaction. The row is
  locked while projecting, so concurrent/retried delivery of the same event becomes a hash-checked
  no-op rather than a second insert.
- A projector branch may record a named `skipped` row during an offline diagnostic replay. The live
  cursor treats any such skip as a transaction failure: all writes roll back and the cursor remains
  behind. “Best effort” is never a legal meaning of “projected through seq N.”
- The writer awaits that transaction inside its serialized submit chain for **every** accepted
  path, including `TICK`, externally signed attestations, and admin instruments. A projection
  failure leaves the cursor behind, records `projection-gaps.jsonl`, halts later writes, and makes
  `GET /api/health` return 503. Startup refolds the record and catches up from the cursor before
  readiness; successful catch-up records `projection-gap-resolutions.jsonl`.
- Whole-record replay into a live or final-state database is unsupported. `--recovery`,
  `--compare-only`, and same-database comparisons fail closed. Broad repair reconstructs a new
  database through the reviewed harness, restores separately verified secret capabilities, and is
  promoted only at a stopped cut. Ordinary cursor catch-up remains the narrow repair for a proved
  mutually consistent database/record cut.
- `tools/repair-vote-reasoning.ts` is the narrower repair for standing vote prose: it verifies the
  record, lets the latest `VOTE_CAST` for each voter and target win, resolves that fingerprint
  through `chain_key`, and changes only `judge_vote.reasoning`. It refuses missing identities or
  rows, defaults to dry-run, and requires a stable record head around `--apply`.
- `tools/repair-vote-revisions.ts` is the stopped-door repair for the revision audit table. A
  private evidence capability binds one immutable release, database instance/schema/cursor, exact
  record and sidecar bytes, retained replay, PostgreSQL backup, complete pre-repair rows, canonical
  standing positions, and one deterministic plan. Apply holds the writer's kernel lease and
  database locks for the whole transaction; it can bind an exact row, insert an exactly proved
  missing revision, or remove only exact duplicates. Ambiguity, unproved snapshot prose, current
  vote drift, record drift, or evidence drift rolls everything back.
- `tools/reproject-gallery.ts` is the stopped-cut repair for Gallery rows written before the safe
  diagnostics identity projection existed. It verifies the complete record and exact database
  cursor, joins on the legacy identity only in memory, updates the one-way `identity_hash` and all
  other record-owned Gallery fields, and never reports the raw identity or reasoning. Pre-door rows
  remain untouched only when their complete public tuple matches the reviewed genesis baseline.
- `tools/repair-authoritative-projection.ts` (`npm run repair:authoritative-projection`) is the
  stopped-cut repair for record-owned columns the pre-release projector left stale or unwritten.
  It plans from the same fold-vs-row pairing as the shadow diff, writes only reviewed scalar
  columns and prose/JSON restored from the exact source behind the expected commitment, and
  reports everything else as blocked: rows the record does not back, families without a reviewed
  insert, unreviewed columns, and any immutable column of a pre-genesis row. Apply holds the
  writer lease at the named cursor, requires the reviewed plan digest, runs in one serializable
  transaction, and proves a fresh plan is empty. Judgment revision history stays with
  `repair-vote-revisions`.
- The authoritative comparison names only facts the record determines. Genesis import kept no
  pre-genesis definition version, wrote `import:<id>` where a hash was absent, rounded flag weights
  to milli and stamped undated flags with its export time; events filed before provenance was
  carried leave that column to the app that wrote the row; and an event-era upsert that reaches a
  pre-genesis row keeps that row's original creation time. None of those are compared.
- The corrections' table (Amendment 17 Part O item 2.5) is one of the authoritative families the
  shadow diff and the restored-projection parity compare, from before activation (keeper's decision
  56). The parity role reads it through `systema_diagnostics_correction`: id, target, part, value
  hashes, status and upheld seq as they are; the value proposed and the shown text only as
  commitments. The projector writes every column from the record from the table's first row, so the
  family has no snapshot contract, its genesis remainder is sealed empty, and the stopped-cut repair
  never writes it: a difference is a projector defect to investigate, and the plan reports it
  blocked. Until activation the family is empty on both sides.
- Every row created before genesis is bound by a genesis-sealed whole set of its natural key and
  the columns it keeps for life (`AUTHORITATIVE_GENESIS_IMMUTABLE`, digest domain v3). Lifecycle
  columns are compared against the fold instead, so the seal does not drift with the cut.
- Historical projection exceptions are complete, genesis-bound sets—not row-shape waivers. The
  reviewed keyless snapshot actors and staging orphan key are visible as uncounted evidence only
  while the whole set is exact; adding, removing, or changing one turns parity red. A keyless
  snapshot actor produces no directory-row expectation.
- Database plus master-key restore proves operational recovery; replay then advances projected
  public state to the record head.

No instrument may report a broader guarantee than the evidence it examined.

Production has one authoritative write mode: `SHADOW_LOG=1` and `FLIP_WRITES=1`. Missing either is
a boot failure, not a rollback switch. The legacy imperative mutation branches were deleted on
2026-08-24; configuration can no longer resurrect a second production authority.
