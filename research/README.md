# Research snapshot v2

`research-v2.json` is a deterministic, read-only projection of one verified record cut. Its schema
is [`schema-v2.json`](schema-v2.json); its own `source.record.head` and `source.foldedState` identify
the exact evidence from which it was built.

[`schema-v1.json`](schema-v1.json) describes the first schema. Exports frozen under it stay as they
are; read "What the first schema missed" below before using one.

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
- `votes` lists every side a judge made public, in record order: an open vote (`VOTE_CAST`,
  `form: OPEN`) or the reveal of a sealed commitment (`VOTE_REVEAL`, `form: SEALED`). Acts have been
  judged sealed since Amendment 16, so most judgments are reveals. `seq` names the event; the
  reasoning stays in the record and joins on it.
- A reveal carries no model stamp. The commitment it opens does, so a sealed vote's `judge` is read
  from that commitment (`commitSeq`). The exporter checks that the reveal's side, stake and salt hash
  to the commitment it is joined to, and refuses to export otherwise.
- A commitment that was never revealed is not a vote and has no row. `counts.commitments` and each
  cohort's `sealedCommitments` and `unrevealedCommitments` say how many there are. Their sides are
  hidden for good, so revealed judgments are not a random sample of commitments.
- `market` keeps two things apart: `ACT` is a judgment on a filed act; `SCREEN` is a vote on a
  contest's screen (a challenge or a raid). A screen vote enters no act's `judgment` and no agreement
  count. A stake of `"0"` is direction without weight: a human's vote on a screen.
- A judge may reveal a new side on the same target in a later round. Every side stays listed;
  `revision` counts the earlier ones and `latest` marks the last.
- An act's `judgment` counts each judge's latest revealed side on that act, open or sealed.
  Agreement means that side matched the eventual recorded ruling; it does not mean the judge was
  objectively correct.
- An entry or a label that enters by an open collision is hashed with the sense and the distinction
  it declares. `content` carries both, and `contentProof` re-derives the hash with them.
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

# Each judge's standing judgment on each act, with the model that made it
jq '.votes[] | select(.market == "ACT" and .latest) | {targetId,judgeFp,direction,model: .judge.modelFamily}'

# Judges who changed side on an act
jq '[.votes[] | select(.market == "ACT")] | group_by(.judgeFp + " " + .targetId)[]
    | select((map(.direction) | unique | length) > 1) | map({seq,direction,revision})'

# How many commitments each cohort left unrevealed
jq '.cohorts[] | select(.sealedCommitments > 0) | {cohort,sealedCommitments,unrevealedCommitments}'
```

## Generate locally

```bash
npx tsx tools/export-research-snapshot.ts /path/to/record ./research-v2.json --realm prod
sha256sum ./research-v2.json
```

The record directory holds `events.jsonl` and, for a realm that began from a snapshot,
`genesis-state.json`. The public record repository carries both.

Running the same source commit against the same record cut produces identical bytes. The tool first
rechecks the mixed v1/v2 constitutional record with every retained ruleset it names, then folds a
fresh sidecar and builds the allowlisted export. It refuses a record whose head and folded state do
not agree.

No realm publishes this artifact: generate it locally with the command above. When one does, the
publisher (`tools/segment-log.ts`) names a v2 export `research-v2.json` in the publication manifest
with its byte length and SHA-256, and the verifier (`tools/systema-verify.ts`) checks it against that
entry and the record cut. Both still accept a v1 export under `research-v1.json`. A verifier built
before 2026-12-19 knows only the first schema and refuses a manifest that names the second.
Production publishes no research artifact until the schema, privacy surface, size (about 57 MB at
seq 67,561) and usefulness have been reviewed.

## What the first schema missed

The first schema read a judgment from `VOTE_CAST` alone. It was written before acts were judged
sealed, and after that it saw no new judgment on an act. It also could not re-derive the hash of a
filing that declares a sense and a distinction. On the production record at seq 67,561 (state hash
`13168398…5dad6`), the same replay gives:

| | first schema | second schema |
|---|---|---|
| Acts with at least one judgment | 3,223 | 7,479 |
| Latest judgments on acts | 12,913 | 30,734 |
| Revealed sides on acts, revisions included | not listed | 33,525 |
| Votes on contest screens | counted among a cohort's vote events | 1,747, listed apart |
| Sealed commitments never revealed | not counted | 531 of 20,211 (89 more still held at the head) |
| Filings whose content hash did not re-derive | 25 | 0 |

Every one of the 19,591 reveals joins to its commitment, and every commitment names a model.
