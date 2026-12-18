# Incident recovery and release rollback

This is the operator runbook for a damaged Systema deployment. It is deliberately conservative:
an incident is not authority to rewrite the record, discard a player-visible fact, select a new
law or ruleset, rotate a key, or move an external asset. Stopping or restarting production,
selecting a release, replacing a production store, and publishing a discontinuity each require the
normal incident approval.

The word **rollback** applies to replaceable software and configuration. It does not apply to
accepted canonical history. Systema corrects valid history with later facts.

## 0. Preserve the scene, then classify the failure

Freeze every command writer and automated producer before manipulating a canonical path. This
includes the application command door and any Forge receipt, lifecycle, relay, fleet, or staging
job capable of adding a fact. Also pause publication, replication, backup, and checkpoint jobs so a
bad cut is not promoted as the newest recovery evidence. Record which units were stopped, their
last status receipts, the exact record heads, the projection cursors, selected release id, deployed
image digests, and the time of the freeze.

Do not improvise a stop command from this document. Use the reviewed deployment inventory for the
host being recovered, and confirm from process/container and record-head observations that no
writer remains. Copy the suspect inputs into a new evidence directory without replacing either the
source or an earlier evidence copy. Hash and inventory that directory. Never delete the suspect
record or database after service is restored.

Classify the failure before choosing a response:

| Symptom | Likely failure | Correct response |
|---|---|---|
| The record verifies and folds, but public rows disagree | projection drift | reconstruct or repair the projection |
| A record byte, sequence, hash, signature, decision receipt, or retained ruleset fails | record/replay integrity | recover an intact record and keep the bad bytes as evidence |
| The host, disk, or database is unavailable | infrastructure loss | restore a complete, checksum-bound recovery generation |
| The record is intact and valid but contains an improper act | content/governance failure | append a ruling, compensation, or prospective rule change |
| New binaries or configuration fail while the data remains sound | release failure | select a compatible prior sealed release or repair forward |

Byte integrity and content legitimacy are different questions. A cryptographically well-formed
fact can still be wrongful; a byte-damaged fact cannot be made legitimate by editing it until it
folds.

## 1. Projection drift

For record-owned public state, the retained-ruleset fold is authoritative. First prove all of the
following at one stopped cut:

1. the complete record and v2 decision journal verify;
2. every referenced ruleset and compatibility artifact is present and content-addressed;
3. the database's `projection_cursor/canonical` names an exact sequence and event hash in that
   record; and
4. the discrepancy is confined to projections rather than credentials, signing keys, sessions, or
   another non-reconstructible capability.

A single failed event projection may be caught up from the prior valid cursor after the root cause
is corrected. Do not manually advance or recreate the cursor. The fact write, all of its projection
writes, and the cursor move form one transaction; a cursor changed merely to silence lag destroys
that evidence.

Broad or old drift is not an in-place replay. Immutable inserts, revisions, settlements, and
derived history are not generally idempotent over a final-state database. Preserve the suspect
database and reconstruct into a new empty database from the threshold-reviewed exact-genesis
baseline with `tools/clean-reconstruction-test.sh`. The proof must:

- verify the baseline before and after migrations;
- replay every fact with its retained ruleset and reject every skip;
- compare the reconstructed database with an independently reviewed exact-cut reference;
- compare every authoritative projection, including ingots, judgments and revisions, labels,
  identities, votes, stakes, credentials, and gameplay state; and
- restore and test required capabilities separately rather than deriving them from public rows.

Promote the new database target only after parity, capability, application, and recovery checks are
green. Keep the old database read-only as incident evidence. If the required reviewed baseline,
reference, or capability backup is unavailable, restore a tested encrypted database backup at a
mutually consistent record cut and permit only cursor catch-up; do not call that a clean
reconstruction.

The retired `reconcile-mints`, `backfill-supersedes`, and settlement-sweep execute paths are not
recovery tools. Their surviving forms are reports. Do not turn them back into projection writers.

## 2. Record or replay integrity failure

The canonical recovery unit is not an arbitrary `events.jsonl` tarball. In release topology, use
one manifested realm-scoped recovery generation beneath
`/var/backups/systema/recovery/<environment>` selected and verified by the root-owned recovery
configuration, or one verified immutable replica generation. Production and staging have distinct
generation roots and `current` pointers; never combine their files into a synthetic set. The old
pre-migration recovery pointer on the original host is host inventory, not a portable selector
or a release default. A complete writable-record recovery includes:

- `events.jsonl` and `genesis-state.json`;
- `v2-decisions.jsonl` whenever v2 facts exist;
- retained rulesets and compatibility artifacts from the selected immutable release; and
- checkpoint/assay caches and receipts when present.

`v1-handoff-checkpoint.json`, `v2-recovery-checkpoint.json`, and coin-assay checkpoints are
discardable acceleration caches only after their surrounding evidence has been preserved. A full
replay may regenerate them. `v2-decisions.jsonl` is not a cache: it is sequencer recovery and
idempotency evidence. A public record generation can prove history but, without that journal, is
not by itself a safe writable-sequencer restore.

Run the affected realm's data and full-key restore drills from the selected immutable release. Each
restores its own `postgres-prod.tar.gz` or `postgres-staging.tar.gz` into an isolated throwaway store,
validates its independent `systema.recovery-set.v3` manifest and exhaustive inventory, folds the
matching record, binds the exact snapshot cursor to that record prefix, compares every authoritative
projection and ingot to the realm's retained fold and bedrock manifest, runs the stack-selected
sealed projector through any packaged record tail, proves complete parity again at the recovered
head, and verifies that realm's archived Chain genesis and head. Full production proves its database envelope key and the global-production office
bundle; full staging receives and proves only its separate database envelope key. A staging failure
or absence cannot invalidate or age the production recovery point. A green drill proves
recoverability; it installs nothing.

After choosing the best intact cut, compare it with every other surviving source: local and remote
replica generations, recovery generations, public generations, checkpoint receipts, World Chain
checkpoints, and Forge receipts. Prefer a source that preserves the greatest verified common
history. Never splice lines from two records or hand-edit a journal.

There is no “invisible” truncation boundary. A fact above the newest on-chain checkpoint may still
have been returned to a player, copied by a public mirror, used by an automation, or committed in a
Forge transaction. Therefore:

- restoring the same canonical head from another intact copy is ordinary recovery;
- recovering an older database while retaining a longer intact record is ordinary cursor catch-up;
- losing any accepted canonical tail is a discontinuity, whether or not a checkpoint covered it;
  and
- deliberately dropping a valid fact is a forbidden history rewrite, not a restore.

If an accepted tail is irrecoverably lost, keep writes closed. Preserve every conflicting copy,
determine which effects escaped the host, and prepare a public discontinuity statement and
append-only remediation plan for explicit governance approval. Never silently reuse the old
sequence numbers or present a shortened record as continuous.

## 3. Host, disk, or database loss

Systema has three different recovery classes; none substitutes for the others:

| Artifact | Protects | Does not by itself protect |
|---|---|---|
| immutable local/remote record replica generation | current record plus writable recovery sidecars | PostgreSQL capabilities or dated rollback depth |
| production `systema.recovery-set.v3` generation | `record-prod.tar.gz`, exact-prefix `postgres-prod.tar.gz`, `chain-prod.tar.gz`, encrypted `office-keys-prod.enc` | source release, runtime configuration, externally held production database-envelope and office-bundle passwords, every external observation after its cut |
| optional staging `systema.recovery-set.v3` generation | `record-staging.tar.gz`, exact-prefix `postgres-staging.tar.gz`, and its own `chain-staging.tar.gz` | production recovery or office authority, source release, staging database-envelope capability, every external observation after its cut |
| immutable public generation | stranger-verifiable published history | private decision journal, credentials, signing authority, full genesis read model |

Resolve each realm's `current` pointer only through its own expected `.generations` root. Require
exhaustive checksums, generation identity, no symlinks inside the generation, and a full
retained-ruleset fold. Do not copy “the newest file” independently from several directories: that
can synthesize a state which never existed.

Restore to new paths and new databases. Keep containers isolated and images digest-qualified.
For each realm, bind the restored database's actual cursor exactly to the cursor captured inside
the exported pg_dump snapshot and to the corresponding fact in that generation's matching record.
The record head may be later than the database prefix. Then perform exact realm-bedrock projection
parity at the snapshot, apply the tail with the exact selected release, prove parity again at the
record head—not merely a table-count or readability check—and perform scoped capability verification. A database
with correct public rows but undecryptable signing or wallet keys is not a successful full recovery;
the production office bundle is an additional global capability, not a staging requirement.

Only after all checks pass may the reviewed deployment procedure atomically repoint production to
the recovered stores and an immutable compatible image. Reopen readers first, then verify public
truth, then reopen one command writer. Re-enable producers and timers one at a time only after
their prerequisites and status receipts are current. Publication and checkpointing come last.

## 4. Valid history containing an improper act

Do not truncate a record because its content is embarrassing, harmful, or mistaken. If it verifies
and folds, correction is another recorded act:

- `COURT_RULING` may supersede, reject, or otherwise dispose of an act under the governing law;
- `COMPENSATION` may mirror a qualifying prior burn under its constitutional constraints;
- a contest may place a disputed accepted act before the ordinary judgment path; and
- `DIAL_SET`, a law, or an amendment may change prospective admission rules.

Choose the route the current law actually authorizes. Do not retrofit a new reducer onto old facts:
tightening a rule retroactively can make the retained record unreplayable. External Forge burns,
mints, transfers, and melts are facts in their own realm and cannot be undone by changing an
internal row.

The record is append-only. Correction is an act, not an erasure.

## 5. Software or configuration rollback

A failed software release may be replaced with a prior root-owned sealed release only when that
release is demonstrably compatible with the current database schema, record protocol, active
ruleset policy, and deployed contracts. Verify its release manifests and use the stable
root-installed launcher; never run operational automation from a mutable development checkout.

The executable selection is one atomic four-field `/etc/systema/release.conf`: Constructum root/id
plus stack-manifest root/id. Treat `/etc/systema/release.conf.previous` only as evidence of the last
selection, not as permission to copy bytes over the live selector. Its manifest and tier evidence
prove the old cuts and must not be rewritten or falsely revalidated as current evidence. If the
record or ruleset policy has advanced, generate a new closed rollback-candidate manifest that binds
the exact retained prior release/images/distributions to freshly generated authorization evidence
for the current production record cut; include staging only when deliberately selecting a strict
`both` scope. Validate that set with validator/installer bytes compatible with its schema and the retained release, then select the coherent set under normal production
approval. If the old release cannot verify the current history/policy or the closed schema cannot
express the set, keep writes closed and repair forward. Never pair old code with an unrelated stack
id, or retain an old selector while separately changing Compose images, lawbook, verifier, record
roots, or credentials.

Do not use destructive database down-migrations. Do not select an older release that lacks a
ruleset or event kind already present in history. Do not reopen the legacy imperative write path or
disable the shadow-log command door. If compatibility is uncertain, keep writes closed and repair
forward with a newly sealed release.

Selecting a release does not itself restart a service, and restarting does not prove readiness.
After deployment, require semantic health to report the expected release id, realm, record head,
projection cursor, and zero lag. Then run the same public-surface and parity gates required for a
new release.

At the 2026-09-14 review no hardened selector or installed prior release existed on the host, so
this path was not yet an available live rollback. The legacy mutable checkout and local image tags
are not an acceptable substitute. First activation must retain both old data trees and the exact
pre-cut container/unit inventory for the approved rollback window; it must not delete or rewrite
them as part of migration.

## 6. Evidence required before closing the incident

From the selected immutable release, require fresh, schema-bound evidence for the exact recovered
cut:

- complete retained-ruleset verification of the production record, plus staging when that realm is in scope;
- every modern checkpoint re-derived and matched to World Chain, with legacy receipts explicitly
  identified rather than treated as re-derivable;
- exact projection parity against the stopped live database and a clean new-database
  reconstruction, including ingots and all
  judgment/revision models;
- the mandatory production data and full-capability restore drills; a rebuilt exact-candidate
  staging realm's independent drills are a recommended later conformance rehearsal;
- archived-Chain verification and exact Forge deployment/receipt read-backs;
- application, Window, MCP, chain, contract, privacy, and newcomer/gameplay rehearsals;
- a verified public generation matching the intended record head; and
- current independent status receipts plus a tested alert delivery path.

At minimum inspect the named receipts produced by `systema-shadow-diff@prod.service`,
`systema-replay@prod.service`, `systema-restore-data@production.service`,
`systema-restore-full-prod.service`, and `systema-verify-pins.service`. When staging is explicitly in
scope, additionally inspect `systema-restore-data@staging.service` and
`systema-restore-full-staging.service`. The data services are scheduled by their realm-labelled
timers, and full drills use the corresponding `systema-restore-full-*.timer`. Unit names are
evidence requirements, not permission to invoke them against production from an ad-hoc shell. The
application `/api/admin/shadow-diff` route is a `410` tombstone and cannot certify host-side parity.

Record the incident timeline, evidence hashes, chosen recovery cut, any lost or externally observed
effects, approvals, selected release and image digests, and every remaining risk. A restore is not
finished merely because the UI loads.

## The two sentences worth remembering

**Public projection state is reconstructible; canonical history and secret capabilities are not.**
Preserve and test each realm's record, encrypted database, realm-specific Chain archive, and
separate envelope key, plus the global production office-key bundle and immutable release, as
separately named artifacts.

**An external checkpoint makes rewriting detectable, but lack of a checkpoint never makes erasure
honest.** If a canonical fact was accepted, recover it or disclose the discontinuity; do not make it
quietly disappear.
