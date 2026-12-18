# Judgment revision repair: stopped-door ceremony

Status: source procedure only, updated for the release filesystem contract. Running any command in
this document against staging or production is a separate operational act. Production stop,
migration, repair, restore, restart, and deployment all require the keeper's explicit approval.
Until the stopped host-path migration has completed, derive and compare the actual legacy source
paths read-only; never substitute them silently into these release destinations.

This ceremony repairs only the prose-bearing `judge_vote_revision` projection. The canonical event
record is never edited. The command is dry-run by default and uses a private, immutable evidence
bundle as its apply capability. That bundle contains complete pre-repair revision and current-vote
table snapshots, including judgment prose, so it must remain mode `0600`, outside every
served/repository path, and inside the encrypted recovery set.

The only automatic mutations are:

- bind one exact surviving legacy row to the canonical event that proves every field;
- insert one missing revision only when the record proves its predecessor prose and every field;
- delete an excess row only when it is byte-for-byte equivalent to the selected survivor.

An ambiguous snapshot predecessor, event-era orphan, conflicting bound row, malformed owner,
missing actor projection, current-position mismatch, unknown baseline allowlist id, or record/cursor
drift blocks the *whole* transaction. The tool records those rows in the forensic bundle but does
not delete, bind, publish, or reinterpret them. A policy to quarantine such evidence would change
the public meaning of judgment history and is deliberately not smuggled into this repair.

## 2026-09-15 update: production-only cutover

The old staging realm is retired, so the staging ceremony below is now a template only. Its role is
taken by a rehearsal on an isolated, internal-network restore of the production dump with
rehearsal-only secrets; the production master key never enters it. That rehearsal passed on
2026-09-15 (ledger reserved decisions 10–12). Three keeper decisions of that date change the
production invocation:

- **Baseline.** There is no second reconstruction reviewer. Use the keeper-attested retained dump
  instead of `SYSTEMA_HYDRATION_ARGS`: restore `systema_2026-08-17.sql.gz` into its own disposable
  database, migrate it to the release schema, and add
  `--attested-dump-database-url-file FILE --attested-dump PATH/systema_2026-08-17.sql.gz
  --attested-dump-sha256 e618daebd552ede4c8081ba03265685342aa42ecfa65fafec76af90e62b9a0e2
  --attested-dump-cut-seq 214`. No `--allow-baseline-*` lists are needed; the evidence file binds
  the attestation text and every attested row.
- **Legacy rows.** Add `--delete-unbacked-legacy-revisions` to both the dry run and apply. It deletes
  only stale-reason copies, retimed copies and changes narrated beside casts that produce no
  revision; anything else still blocks.
- **Order inside the stopped window.** (1) backups and migrations; (2) `repair:authoritative-projection`
  dry run, review, apply with `--delete-unbacked-vote-contributions`; (3) `reconcile-house-credentials`
  dry run and apply; (4) boot the release once without public traffic to catch the projection up to
  the record head, then stop it; (5) this ceremony at that head; (6) the full shadow diff must be
  clean with the production runtime configuration; (7) install the evidence file and start the
  Compose profile; (8) the governance ceremony (`GOVERNANCE-CEREMONY-RUNBOOK.md`).

Step 6's "clean reconstruction at the same cut" cannot run without two reviewer keys; record that
omission as disclosed single-keeper custody instead of claiming it.

## Required artifacts

Use one sealed, immutable application release containing the tool and the complete retained
rulesets. Do not execute it from a mutable worktree. Before opening the stop window, prepare:

1. a root-only PostgreSQL repair URL file (`0400` or `0600`), naming the target database;
2. the exact environment record directory and its intended `(seq, hash)` cut;
3. a post-migration PostgreSQL custom-format dump plus `systema.postgres-backup.v1` receipt whose
   `projectionWindow.before` and `.after` both equal that cut;
4. a new disposable database restored from that exact custom dump, a private URL file naming only
   that database, and its operator-pinned database-instance digest;
5. reviewed lists of the stable IDs of genuine pre-genesis revision rows and otherwise
   unrepresented current-vote rows, if any;
6. optionally, the independently attested v2 exact-genesis manifest, its custom dump, restored
   baseline database, sealed release, threshold, and out-of-band reviewer keys. These are all
   required together; a database URL by itself can never supply missing snapshot prose.

The existing migration
`prisma/migrations/20260913020000_judge_vote_revision_event_seq/migration.sql` is additive. The
repair refuses a missing/partial migration, a nullable/type change, an invalid positive check, an
invalid/non-unique event index, or an incomplete Prisma migration record.

## Common shell setup

Fill these paths from the approved release and private recovery location. None may point into a
served directory.

```bash
set -Eeuo pipefail
umask 077

SYSTEMA_RELEASE=/opt/systema/releases/constructum/RELEASE_ID
SYSTEMA_COMPOSE_FILE=/opt/systema/releases/ops/OPS_GIT_COMMIT/systema/compose.yml
SYSTEMA_COMPOSE_PROFILE=staging
SYSTEMA_PRIVATE_REPAIR_ROOT=/var/backups/systema/manual/judgment-revisions-YYYYMMDDTHHMMSSZ
SYSTEMA_REPAIR_DB_URL_FILE=/etc/systema/credentials/ENV/revision-repair-database-url
SYSTEMA_RESTORE_DB_URL_FILE=/etc/systema/credentials/ENV/revision-repair-restored-database-url

test -f "$SYSTEMA_RELEASE/.release-id"
SYSTEMA_RELEASE_ID=$(tr -d '\n' < "$SYSTEMA_RELEASE/.release-id")
test "${#SYSTEMA_RELEASE_ID}" = 64
SYSTEMA_COMPOSE_ENV_FILE=/etc/systema/compose/releases/$SYSTEMA_RELEASE_ID.env
test -f "$SYSTEMA_COMPOSE_FILE" && test ! -L "$SYSTEMA_COMPOSE_FILE"
test -f "$SYSTEMA_COMPOSE_ENV_FILE" && test ! -L "$SYSTEMA_COMPOSE_ENV_FILE"
test "$(stat -c '%u:%a' "$SYSTEMA_COMPOSE_ENV_FILE")" = 0:600
test "$(stat -c '%a' "$SYSTEMA_REPAIR_DB_URL_FILE")" = 400 \
  -o "$(stat -c '%a' "$SYSTEMA_REPAIR_DB_URL_FILE")" = 600
test "$(stat -c '%a' "$SYSTEMA_RESTORE_DB_URL_FILE")" = 400 \
  -o "$(stat -c '%a' "$SYSTEMA_RESTORE_DB_URL_FILE")" = 600
install -d -m 0700 "$SYSTEMA_PRIVATE_REPAIR_ROOT"

systema_compose() {
  docker compose --env-file "$SYSTEMA_COMPOSE_ENV_FILE" \
    --profile "$SYSTEMA_COMPOSE_PROFILE" -f "$SYSTEMA_COMPOSE_FILE" "$@"
}
```

Build baseline-row arguments only from a separately reviewed newline-delimited ID file. Blank,
duplicate, or multiline IDs are not accepted by the tool.

```bash
SYSTEMA_BASELINE_ARGS=()
while IFS= read -r SYSTEMA_REVISION_ID; do
  test -n "$SYSTEMA_REVISION_ID"
  SYSTEMA_BASELINE_ARGS+=(--allow-baseline-row "$SYSTEMA_REVISION_ID")
done < "$SYSTEMA_PRIVATE_REPAIR_ROOT/reviewed-pre-genesis-row-ids.txt"
while IFS= read -r SYSTEMA_CURRENT_VOTE_ID; do
  test -n "$SYSTEMA_CURRENT_VOTE_ID"
  SYSTEMA_BASELINE_ARGS+=(--allow-baseline-current-vote-row "$SYSTEMA_CURRENT_VOTE_ID")
done < "$SYSTEMA_PRIVATE_REPAIR_ROOT/reviewed-pre-genesis-current-vote-row-ids.txt"
```

A timestamp alone is never enough. An otherwise unrepresented old `judge_vote` row must either be
byte-identical to the independently attested baseline database or appear in the separate reviewed
current-vote allowlist; unknown IDs and forged old rows make the standing-position proof red.

If independently attested snapshot hydration exists, add all of these arguments; otherwise leave
the array empty and accept that snapshot-reason ambiguity will block apply.

```bash
SYSTEMA_HYDRATION_ARGS=(
  --baseline-database-url-file /etc/systema/credentials/ENV/exact-genesis-database-url
  --baseline-manifest /var/backups/systema/reconstruction/ENV/baseline-v2.json
  --baseline-dump /var/backups/systema/reconstruction/ENV/baseline-v2.dump
  --environment ENV
  --review-threshold 2
  --trusted-reviewer-key /etc/systema/reconstruction-reviewers/reviewer-a.pem
  --trusted-reviewer-key /etc/systema/reconstruction-reviewers/reviewer-b.pem
)
```

## Exact backup at the stopped cut

The following function captures the post-migration backup expected by the repair. It relies on the
digest-pinned PostgreSQL container already selected by the sealed Compose release and uses its local
socket, so no database password enters a process argument. Invoke it only after the write door is
stopped and the migration has completed.

```bash
capture_repair_backup() {
  local service=$1 expected_seq=$2 expected_hash=$3 output=$4
  local before after dump_sha taken_at identity identity_after database_name postmaster_epoch database_instance
  test ! -e "$output"
  install -d -m 0700 "$output"
  before=$(systema_compose exec -T "$service" \
    psql -X -A -t -F $'\t' -v ON_ERROR_STOP=1 -U systema_admin -d systema \
    -c "SELECT seq,event_hash FROM public.projection_cursor WHERE name='canonical'")
  test "$before" = "$expected_seq"$'\t'"$expected_hash"
  identity=$(systema_compose exec -T "$service" \
    psql -X -A -t -F $'\t' -v ON_ERROR_STOP=1 -U systema_admin -d systema \
    -c "SELECT current_database(),extract(epoch FROM pg_postmaster_start_time())::text")
  IFS=$'\t' read -r database_name postmaster_epoch <<<"$identity"
  test "$database_name" = systema
  [[ "$postmaster_epoch" =~ ^[0-9]+([.][0-9]+)?$ ]]
  database_instance=$(printf 'systema.database-instance.v1\0%s\0%s' \
    "$database_name" "$postmaster_epoch" | sha256sum | awk '{print $1}')
  systema_compose exec -T "$service" \
    pg_dump --no-owner --no-privileges --format=custom -U systema_admin -d systema \
    > "$output/database.dump"
  systema_compose exec -T "$service" \
    pg_restore --list < "$output/database.dump" >/dev/null
  after=$(systema_compose exec -T "$service" \
    psql -X -A -t -F $'\t' -v ON_ERROR_STOP=1 -U systema_admin -d systema \
    -c "SELECT seq,event_hash FROM public.projection_cursor WHERE name='canonical'")
  test "$after" = "$before"
  identity_after=$(systema_compose exec -T "$service" \
    psql -X -A -t -F $'\t' -v ON_ERROR_STOP=1 -U systema_admin -d systema \
    -c "SELECT current_database(),extract(epoch FROM pg_postmaster_start_time())::text")
  test "$identity_after" = "$identity"
  dump_sha=$(sha256sum "$output/database.dump" | awk '{print $1}')
  taken_at=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
  jq -n --arg at "$taken_at" --arg database systema --arg instance "$database_instance" --arg sha "$dump_sha" \
    --argjson seq "$expected_seq" --arg hash "$expected_hash" '{
      schema:"systema.postgres-backup.v1", takenAt:$at, database:$database, databaseInstance:$instance,
      dumpSha256:$sha,
      projectionWindow:{before:{seq:$seq,eventHash:$hash},after:{seq:$seq,eventHash:$hash}}
    }' > "$output/BACKUP.json"
  chmod 0600 "$output/database.dump" "$output/BACKUP.json"
  sha256sum "$output/database.dump" "$output/BACKUP.json" > "$output/SHA256SUMS"
  chmod 0600 "$output/SHA256SUMS"
}
```

Retain a separate pre-migration dump as well. It is the rollback point if migration deployment
itself fails. The post-migration dump is the rollback point for the revision repair.

Every dry run must also restore its exact pinned post-migration dump into a newly created,
non-serving database. Do not point this check at another mutable application database. The repair
compares, in serializable read-only transactions, the canonical cursor, revision schema
fingerprint, every agent/user key-to-owner mapping, every raw `judge_vote_revision` row, and every
prose/lifecycle/timestamp field of every `judge_vote` row. It emits a separate private restore
receipt only when those authoritative-scope digests are identical. Apply consumes that exact
receipt and recomputes the stopped target digest under its table locks; a stale, reformatted,
wrong-dump, wrong-database, or mismatched receipt stops before mutation.

For each ceremony, create and restore a fresh disposable database (replace the service/environment
names as appropriate), then provision `SYSTEMA_RESTORE_DB_URL_FILE` through the private credential
workflow so it names that database. The tool itself never creates databases or handles passwords.

```bash
SYSTEMA_DB_SERVICE=systema-postgres-test
SYSTEMA_RESTORE_DB=systema_revision_restore_YYYYMMDDHHMMSS
systema_compose exec -T "$SYSTEMA_DB_SERVICE" \
  createdb -U systema_admin --template=template0 --owner=systema_admin "$SYSTEMA_RESTORE_DB"
systema_compose exec -T "$SYSTEMA_DB_SERVICE" \
  pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
  -U systema_admin -d "$SYSTEMA_RESTORE_DB" \
  < "$SYSTEMA_PRIVATE_REPAIR_ROOT/ENV-repair-backup/database.dump"
SYSTEMA_RESTORE_POSTMASTER_EPOCH=$(systema_compose exec -T "$SYSTEMA_DB_SERVICE" \
  psql -X -A -t -v ON_ERROR_STOP=1 -U systema_admin -d "$SYSTEMA_RESTORE_DB" \
  -c "SELECT extract(epoch FROM pg_postmaster_start_time())::text")
[[ "$SYSTEMA_RESTORE_POSTMASTER_EPOCH" =~ ^[0-9]+([.][0-9]+)?$ ]]
SYSTEMA_RESTORE_DATABASE_INSTANCE=$(printf 'systema.database-instance.v1\0%s\0%s' \
  "$SYSTEMA_RESTORE_DB" "$SYSTEMA_RESTORE_POSTMASTER_EPOCH" | sha256sum | awk '{print $1}')
```

## Staging ceremony (must pass before production is considered)

1. Disable staging automation that can reach the application, stop external Fleet workers, and
   stop the public/API containers. The currently named local services are:

   ```bash
   sudo systemctl stop systema-forge-lifecycle-staging.timer systema-forge-lifecycle-staging.service
   systema_compose stop systema-window-test systema-mcp-test systema-app-test
   ```

   `fleet-dashboard` is not a service in the immutable Systema Compose roster. Inventory and stop
   it, and every other site-local worker, through its separately reviewed site-local procedure. Do
   not infer a closed write door merely from the three Compose services above.

2. Pin the record head twice and require no movement:

   ```bash
   SYSTEMA_ENVIRONMENT=staging
   SYSTEMA_RECORD_ROOT=/var/lib/systema/records/staging
   SYSTEMA_HEAD=$(tail -n 1 "$SYSTEMA_RECORD_ROOT/events.jsonl")
   SYSTEMA_CUT_SEQ=$(jq -er '.seq' <<<"$SYSTEMA_HEAD")
   SYSTEMA_CUT_HASH=$(jq -er '.hash|select(test("^[0-9a-f]{64}$"))' <<<"$SYSTEMA_HEAD")
   sleep 2
   test "$SYSTEMA_HEAD" = "$(tail -n 1 "$SYSTEMA_RECORD_ROOT/events.jsonl")"
   ```

3. Capture and validate the pre-migration custom dump. Deploy migrations from the candidate's
   digest-qualified staging application image, without starting the application, then capture the
   exact post-migration repair backup:

   ```bash
   capture_repair_backup systema-postgres-test "$SYSTEMA_CUT_SEQ" "$SYSTEMA_CUT_HASH" \
     "$SYSTEMA_PRIVATE_REPAIR_ROOT/staging-pre-migration"
   systema_compose run --rm --no-deps systema-migrate-test
   capture_repair_backup systema-postgres-test "$SYSTEMA_CUT_SEQ" "$SYSTEMA_CUT_HASH" \
     "$SYSTEMA_PRIVATE_REPAIR_ROOT/staging-repair-backup"
   SYSTEMA_DATABASE_INSTANCE=$(jq -er '.databaseInstance|select(test("^[0-9a-f]{64}$"))' \
     "$SYSTEMA_PRIVATE_REPAIR_ROOT/staging-repair-backup/BACKUP.json")
   ```

4. Produce the private dry-run bundle. Exit `1` means evidence was produced but apply is unsafe;
   exit `2` means the invocation/evidence itself is invalid. Inspect only the count summary on a
   normal terminal; inspect prose-bearing evidence in the private recovery environment.

   ```bash
   cd "$SYSTEMA_RELEASE"
   npm run repair:vote-revisions -- \
     --release-root "$SYSTEMA_RELEASE" --release-id "$SYSTEMA_RELEASE_ID" \
     --database-url-file "$SYSTEMA_REPAIR_DB_URL_FILE" \
     --expect-database-name systema \
     --expect-database-instance "$SYSTEMA_DATABASE_INSTANCE" \
     --shadow-dir "$SYSTEMA_RECORD_ROOT" \
     --ruleset-root "$SYSTEMA_RELEASE/rulesets" \
     --max-seq "$SYSTEMA_CUT_SEQ" \
     --expect-head-hash "$SYSTEMA_CUT_HASH" \
     --backup-receipt "$SYSTEMA_PRIVATE_REPAIR_ROOT/staging-repair-backup/BACKUP.json" \
     --backup-artifact "$SYSTEMA_PRIVATE_REPAIR_ROOT/staging-repair-backup/database.dump" \
     --restored-database-url-file "$SYSTEMA_RESTORE_DB_URL_FILE" \
     --expect-restored-database-name "$SYSTEMA_RESTORE_DB" \
     --expect-restored-database-instance "$SYSTEMA_RESTORE_DATABASE_INSTANCE" \
     --restore-receipt-out "$SYSTEMA_PRIVATE_REPAIR_ROOT/staging-restore-receipt.json" \
     --evidence-out "$SYSTEMA_PRIVATE_REPAIR_ROOT/staging-dry-run.json" \
     "${SYSTEMA_BASELINE_ARGS[@]}" "${SYSTEMA_HYDRATION_ARGS[@]}"
   ```

   Require `applicable: true`, a reviewed evidence digest, `standingPositions.clean: true`, and
   zero unresolved counts other than the three proposed deterministic mutation counts. If any
   ambiguity/orphan/conflict is nonzero, **do not apply**. Preserve the bundle and escalate the
   evidence question; do not turn row IDs into baseline allowlist entries unless their timestamps
   and exact pre-genesis provenance were independently reviewed.

5. Apply exactly that plan, still at the same stopped cut:

   ```bash
   npm run repair:vote-revisions -- \
     --apply --acknowledge-stopped-writes \
     --release-root "$SYSTEMA_RELEASE" --release-id "$SYSTEMA_RELEASE_ID" \
     --database-url-file "$SYSTEMA_REPAIR_DB_URL_FILE" \
     --expect-database-name systema \
     --expect-database-instance "$SYSTEMA_DATABASE_INSTANCE" \
     --shadow-dir "$SYSTEMA_RECORD_ROOT" \
     --ruleset-root "$SYSTEMA_RELEASE/rulesets" \
     --max-seq "$SYSTEMA_CUT_SEQ" \
     --expect-head-hash "$SYSTEMA_CUT_HASH" \
     --backup-receipt "$SYSTEMA_PRIVATE_REPAIR_ROOT/staging-repair-backup/BACKUP.json" \
     --backup-artifact "$SYSTEMA_PRIVATE_REPAIR_ROOT/staging-repair-backup/database.dump" \
     --restore-receipt-in "$SYSTEMA_PRIVATE_REPAIR_ROOT/staging-restore-receipt.json" \
     --evidence-in "$SYSTEMA_PRIVATE_REPAIR_ROOT/staging-dry-run.json" \
     "${SYSTEMA_BASELINE_ARGS[@]}" "${SYSTEMA_HYDRATION_ARGS[@]}"
   ```

   Any mismatch detected before PostgreSQL commits rolls the database transaction back. The tool
   also rechecks its pinned file/directory writer lease and record bytes after commit. A failure in
   that final check means the transaction may already have committed: keep every writer stopped,
   do not rerun, and establish the actual database/record state from a zero-work dry run and the
   backup before choosing restore or forward recovery. Re-establish the cut, take a new backup, and
   create a new dry-run bundle for any later attempt.

6. Capture a new exact post-repair backup, restore it into another newly created disposable
   database, and run dry-run mode with *new* restore-receipt and evidence filenames. (The original
   pre-repair dump must now disagree and is not a valid zero-work proof.) The new dry run must
   report zero bind, insert, and duplicate-delete work. Then run the full mixed-record verifier, projection diff,
   judgment API regression suite, and clean reconstruction at the same cut. Keep all outputs in
   the private ceremony directory.

   Public history deliberately refuses every timestamp-only legacy row and every first event-era
   recast whose predecessor prose lived only in the genesis snapshot. Preserve the **applied
   plan's original evidence file** unchanged at mode `0600` in the private recovery dossier. Then,
   following the exact stack-manifest-bound operations release, install a byte-identical runtime
   copy at the tier-specific content-addressed leaf below. The directories remain `0700 root:root`;
   the single runtime file is `0440 root:1000`, has one link, and is mounted read-only as one file
   rather than exposing its parent directory.

   ```bash
   SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST=$(jq -er \
     '.evidenceDigest|select(test("^[0-9a-f]{64}$"))' \
     "$SYSTEMA_PRIVATE_REPAIR_ROOT/$SYSTEMA_ENVIRONMENT-dry-run.json")
   SYSTEMA_VOTE_REVISION_EVIDENCE_FILE_SHA256=$(sha256sum -- \
     "$SYSTEMA_PRIVATE_REPAIR_ROOT/$SYSTEMA_ENVIRONMENT-dry-run.json" | awk '{print $1}')
   runtime_evidence_host_file="/etc/systema/evidence/$SYSTEMA_ENVIRONMENT/$SYSTEMA_VOTE_REVISION_EVIDENCE_FILE_SHA256/vote-revision-repair.json"
   ```

   Put the semantic digest and raw-file SHA-256 into the matching tier-prefixed settings in the
   new root-owned, mode-`0600` release environment (`SYSTEMA_PROD_*` or `SYSTEMA_STAGING_*`). Do
   not put the host path itself in the environment. The operations release derives the one allowed
   host leaf, forwards the generic application path and semantic digest, and sets
   `SYSTEMA_VOTE_REVISION_EVIDENCE_FILE` inside the container to the fixed path
   `/run/secrets/systema-vote-revision-evidence.json`.

   The immutable standalone Compose contract now contains this wiring. Before either profile is
   rendered or started, run its general validator and its tier-specific
   `validate-vote-revision-evidence.sh` from the exact operations release named by the stack
   manifest. The latter rejects linked path components, wrong ownership/mode/link count, byte
   drift, and a semantic-digest mismatch and writes a prose-free selection receipt for the private
   promotion dossier. Compose also disables implicit host-path creation and verifies the raw bytes
   plus the application's complete evidence/applicability contract before execing Next.

   Copying or configuring the artifact remains part of the separately approved staging/production
   deployment, not authority granted by the repair command. The app validates the evidence's
   self-digest, the independently configured digest, its applicable stopped-cut plan, its canonical
   record prefix, and each exact row before serving retained prose. A generic non-release runtime
   with no evidence can still serve wholly event-derived history and returns `503` only for a
   target requiring retained evidence; the sealed production and staging Compose profiles are
   stricter and will not boot without their selected evidence file.

7. Only after those checks pass, restart staging in dependency order and run the judgment/newcomer
   rehearsal:

   ```bash
   systema_compose up -d systema-app-test systema-mcp-test systema-window-test
   sudo systemctl start systema-forge-lifecycle-staging.timer
   ```

   Restart any site-local Fleet service only through its separately reviewed procedure and only
   after the Systema health/replay gates are green.

   Confirm the record advances only after the application is healthy. Keep the repair backup and
   both evidence bundles through the production decision and at least one full recovery drill.

## Production ceremony

Production is the same byte-for-byte procedure with these substitutions only:

| Staging | Production |
|---|---|
| explicit staging approval | a new, explicit keeper production approval |
| `SYSTEMA_COMPOSE_PROFILE=staging` | `SYSTEMA_COMPOSE_PROFILE=production` |
| `/var/lib/systema/records/staging` | `/var/lib/systema/records/prod` |
| `systema-postgres-test` | `systema-postgres` |
| `systema-migrate-test` | `systema-migrate` |
| `systema-app-test`, `systema-mcp-test`, `systema-window-test` | `systema-app`, `systema-mcp`, `systema-window` |
| staging URL credential | production repair URL credential |
| staging baseline manifest/reviewer context | production baseline manifest/reviewer context |
| `systema-forge-lifecycle-staging.*` | `systema-forge-lifecycle-prod.*` and `systema-forge-witness-prod.*` |

Before stopping production, require the rehearsal evidence recorded in the release-readiness ledger
(the old staging requirement is replaced by the isolated production-copy rehearsal; see the
2026-09-15 update above). Stop
all production write-capable clients (including site-local agents not named by Compose), take both
pre-migration and post-migration backups, and repeat every exact-cut check. Never reuse rehearsal
evidence, row allowlists, URL files, restored baselines, or backup receipts in production.

## Transaction rollback and database restore

An apply-time exception known to occur before commit needs no restore: PostgreSQL rolls back every
bind, insert, and delete together. Keep writes stopped, preserve the evidence/error, and prove the
row counts did not change with a new dry run. Treat a post-commit lease/record recheck failure as an
unknown outcome until that same stopped-state proof establishes whether the transaction committed.

If a defect is discovered after a successful commit, do not run compensating SQL and do not try to
recreate deleted CUID rows by hand. Keep writers stopped and restore the post-migration custom dump
into a *new* database first:

```bash
SYSTEMA_DB_SERVICE=systema-postgres-test   # production uses systema-postgres
SYSTEMA_ROLLBACK_DB=systema_revision_rollback_YYYYMMDDHHMMSS
systema_compose exec -T "$SYSTEMA_DB_SERVICE" \
  createdb -U systema_admin --template=template0 --owner=systema_admin "$SYSTEMA_ROLLBACK_DB"
systema_compose exec -T "$SYSTEMA_DB_SERVICE" \
  pg_restore --exit-on-error --no-owner --no-privileges -U systema_admin \
  -d "$SYSTEMA_ROLLBACK_DB" \
  < "$SYSTEMA_PRIVATE_REPAIR_ROOT/ENV-repair-backup/database.dump"
```

Point a disposable verifier at that new database and require its canonical cursor, current
judgment positions, backup checksum, schema, full diff, and reconstruction evidence to pass at the
saved cut. Promotion of the restored database is a second explicit destructive approval. Prefer an
atomic database rename while all clients remain stopped, retain the post-repair database under a
dated forensic name, then start only the application and validate before reopening other clients.
If the record advanced after the repair, never move it backward to make the old dump fit; rebuild a
new projection from the canonical record or record a forward correction.

Finally, checksum and encrypt the evidence bundle, both dumps, verifier outputs, and command log.
Record their hashes in the remediation ledger. Nothing in this ceremony authorizes editing event
history, canonical law, dials, blockchain state, secrets, or served files.
