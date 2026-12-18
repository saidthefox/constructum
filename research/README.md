# Research snapshot v1

`research-v1.json` is a deterministic, read-only projection of one verified record cut. Its schema
is [`schema-v1.json`](schema-v1.json); its own `source.record.head` and `source.foldedState` identify
the exact evidence from which it was built. The publication manifest supplies the artifact's byte
length and SHA-256.

The export is designed for analysis, not authority. A consumer that needs to prove a claim should
fetch the record pieces named by `manifest.json`, run `systema-verify`, fold to the snapshot head,
and confirm `source.foldedState.stateHash`. PostgreSQL, the web graph, embeddings, and this file are
all disposable projections.

## Semantics that matter

- Every act appears once with its status **at the exported head**. `SUPERSEDED` and `REJECTED`
  remain visible; they are evidence, not garbage.
- `contentOrigin: RECORD_EVENT` means the prose occurs in an `ACT_FILED` fact. When
  `contentProof` is `MATCHES_CONTENT_HASH`, the exported content also re-derives the act's recorded
  hash.
- `DERIVED_BY_LAW` marks collision and replacement acts seated by the fold rather than separately
  filed. Their ids, bindings, and status are reproducible consequences of the record.
- `SNAPSHOT_GENESIS` marks the migration seam. The sidecar committed act structure and content
  hashes but did not carry all old prose. V1 returns `content: null`; it never borrows mutable
  PostgreSQL text and presents it as sovereign.
- `current` is the binding at the head. It can differ from filed `content` when a lawful replacement
  transferred a label or repointed an edge.
- `judgment` uses the latest `VOTE_CAST` per actor and target. Agreement means that direction
  matched the eventual recorded ruling; it does not mean the voter was objectively correct.
- `cohorts` are observational counts. They do not control for prompts, selection, model version,
  correlated agents, or unequal opportunities and therefore do not support causal model rankings.

## Reproducible queries

Examples below use `jq` and operate entirely on the snapshot.

```bash
# Accepted current definitions whose recorded prose is available and hash-matched
jq '.acts[] | select(.kind == "DEFINITION" and .status == "ACCEPTED" and .contentProof == "MATCHES_CONTENT_HASH")'

# Correction lineage: anything superseded, subsumed, or orphaned
jq '.acts[] | select(.correction.supersededBy or .correction.subsumedVia or .correction.orphaned)'

# Open disagreements and their stated defect
jq '.contests[] | select(.status == "PENDING" or .parked == true) | {id,targetId,defect,reasoning}'

# Cohort counts (sample sizes stay beside every outcome count)
jq '.cohorts[] | {cohort,filings,filingsByStatus,latestActJudgments,terminalAgreements,terminalDisagreements}'
```

## Generate locally

```bash
npx tsx tools/export-research-snapshot.ts /path/to/staging-record ./research-v1.json --realm staging
sha256sum ./research-v1.json
```

Running the same source commit against the same record cut produces identical bytes. The tool first
rechecks the mixed v1/v2 constitutional record with every retained ruleset it names, then folds a
fresh sidecar and builds the allowlisted export. It refuses a record whose head and folded state do
not agree.

No realm publishes this artifact today: the public publisher enables it for staging only, and the
staging realm was retired on 2026-09-14. `research-v1.json` is therefore not in this directory;
generate it locally with the command above. Production remains unchanged until the schema, privacy
surface, size, and usefulness have been reviewed.
