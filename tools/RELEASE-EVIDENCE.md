# Release evidence gate

> **Not production's gate (stated 2026-12-19).** This gate needs a clean-reconstruction receipt for the
> production tier and has no profile without one. Production has no exact-genesis database baseline, so
> its clean reconstruction is retired (keeper, 2026-10-06; `tools/ops/README.md`, "Production has no
> exact-genesis baseline") and the dossier below cannot be completed for it. Production releases are not
> admitted through this command; `SYSTEM-INVARIANTS.md` lists what they are admitted on. The gate and
> this document stay, unchanged, for a realm that has the baseline. Where the text below says
> "production", read "a realm with an exact-genesis baseline".

`npm run verify:release` is the production-candidate gate. In addition to source tests, the build,
privacy checks, exact record folds, and runtime readiness, it requires one externally SHA-pinned
evidence dossier. A matching projection cursor is not projection proof: an out-of-band row change
can leave the cursor and database-instance handle unchanged. The dossier therefore binds the full
clean shadow-diff report, not only its small status receipt.

The release command always checks production at the beginning and end. Its record cut and database
instance must remain unchanged for the whole command. Production Window must report `ready`, with
application, archive, and MCP all `available`; local inference may be `available` or explicitly
`not_configured`. Evidence for the disposable current staging realm is optional while assembling a
candidate, but it is never inferred: the dossier and validator result say either `verified` or
`not-supplied`. If supplied, every staging artifact is checked just as strictly as production.

After production is selected, disposable staging may be rebuilt from the exact production-aligned
release for a newcomer, gameplay, judgment, replay, recovery, and public-surface conformance
rehearsal. That later rehearsal is recommended but is not a production-candidate or rollout gate.

## Collecting the dossier

Use the exact sealed Constructum release and exact stack candidate being evaluated.

1. Hold the normal application/database write barrier while collecting the production proof. Run
   its clean reconstruction and live shadow diff at the candidate cut. Copy, do not point at, the
   final replay receipt, shadow status, and detailed shadow report into a new root-owned dossier
   directory. A clean receipt created before an unbarriered in-place database mutation is not
   current-content evidence. To include current staging, collect all four equivalent staging
   artifacts under its own barrier; partial staging evidence is invalid.
2. From the sealed release, capture production's migration state through the dedicated migrator
   connection. This transaction is explicitly read-only and emits no credential:

   ```bash
   SYSTEMA_RELEASE_ID=<release-id> npm run evidence:migrations -- \
     --environment production --database-url-file /run/credentials/database-url \
     --database-port 15432
   ```

   The URL must name literal `127.0.0.1`, that explicit tier port, database `systema`, role
   `systema_migrator`, and exactly `schema=public&connection_limit=1`. Redirect stdout directly to
   a new private dossier file. Repeat for staging only when declaring
   staging `verified`. The release gate independently derives every expected migration name and
   checksum from `prisma/migrations` and rejects a pending, divergent, duplicate-current,
   unexpected-current, or unresolved migration.
3. Run the production full restore drill against the latest production recovery generation under
   `/var/backups/systema/recovery/production`. Copy its status, exact-snapshot parity receipt, and
   recovered-head parity receipt, plus that
   generation's `RECOVERY.json` and `SHA256SUMS`, into distinctly named dossier files. Production
   recovery is a mandatory candidate proof. Its `systema.recovery-set.v3` manifest is a single-realm
   document with singular `recordHead` and `postgresSnapshot` fields and exactly four packaged components:
   `record-prod.tar.gz`, `postgres-prod.tar.gz`, `chain-prod.tar.gz`, and
   `office-keys-prod.enc`. It names the externally held `chainkey-master-prod` and
   `office-key-password-prod` capabilities and marks the office-key scope `global-production`.

   To declare current staging `verified`, run a separate staging backup invocation and full restore
   against `/var/backups/systema/recovery/staging` and that realm's own generation, record,
   PostgreSQL snapshot, and Chain archive.
   Copy that generation's manifest and inventory as well as its status and both parity receipts. The
   staging v3 set contains exactly `record-staging.tar.gz`, `postgres-staging.tar.gz`, and
   `chain-staging.tar.gz`; it names only `chainkey-master-staging`, has no office-key component, and
   sets `officeKeyScope` to JSON `null`. Production evidence can never stand in for supplied staging
   evidence, even when record heads happen to match. A failure or absence in disposable current
   staging cannot prevent production backup promotion, advance or prune production's generation,
   or age production's recovery point.

   Each frozen PostgreSQL snapshot names its realm's distinct source database-instance handle and
   exact cursor, and its realm-labelled parity receipt must match that cursor and the corresponding
   fact in the same realm's captured record. A record archive may legitimately extend beyond its
   PostgreSQL prefix; its head must be at or after the database cursor, and when equal its hash must
   agree. The data-only drill has six named checks. The production full drill has eight; staging
   has seven because it is never given the production office-key password. The added recovery
   check runs the stack-selected sealed Constructum projector from the restored database cursor
   through the packaged record tail, then proves complete authoritative and Ingot parity again.
   Each realm's recovery generation must have been no
   more than 26 hours old when its drill ran; this is that realm's backup RPO. Each supplied full-key
   drill receipt may be up to 32 days old intentionally, matching the monthly rehearsal cadence.
   These are independent clocks: the gate separately opens and checksum-verifies the currently
   selected recovery generation and requires its `takenAt` to be within 26 hours. A recent monthly
   receipt cannot bless an absent, corrupt, or old current backup, and a fresh backup cannot replace
   the required monthly restoration of custodial capabilities. The manifest also binds intrinsic
   Chain genesis and head identity, so a self-consistent archive from another Chain fails.
4. Copy the validated `systema.stack-release.v2` manifest into the dossier. Its explicit scope must
   be `production` when current staging is `not-supplied`, or `both` when staging is `verified`.
   The release gate reruns the Docker repository's matching tier-scoped validator; a cached
   “passed” message is not used.
5. Hash every copied artifact, write the exact manifest below, hash the manifest, and store that
   final digest out of band as `SYSTEMA_RELEASE_EVIDENCE_SHA256`. Prefer a directory named by this
   digest and make the complete directory non-writable. Any later byte change fails verification.

The `systema.release-evidence.v2` manifest omits no fields. A production-only candidate explicitly
uses `not-supplied` and JSON `null` for both staging evidence sections:

```json
{
  "schema": "systema.release-evidence.v2",
  "releaseId": "<sealed Constructum release SHA-256>",
  "createdAt": "2026-09-14T12:00:00.000Z",
  "stackManifest": { "path": "stack-release.json", "sha256": "<sha256>" },
  "stagingEvidence": "not-supplied",
  "tiers": {
    "production": {
      "reconstruction": { "path": "reconstruction-prod.json", "sha256": "<sha256>" },
      "shadowStatus": { "path": "shadow-status-prod.json", "sha256": "<sha256>" },
      "shadowReport": { "path": "shadow-report-prod.json", "sha256": "<sha256>" },
      "migrations": { "path": "migrations-prod.json", "sha256": "<sha256>" }
    },
    "staging": null
  },
  "restore": {
    "production": {
      "recoveryManifest": { "path": "RECOVERY-prod.json", "sha256": "<sha256>" },
      "recoveryInventory": { "path": "SHA256SUMS-prod", "sha256": "<sha256>" },
      "status": { "path": "restore-full-prod.json", "sha256": "<sha256>" },
      "parity": { "path": "restore-parity-prod.json", "sha256": "<sha256>" },
      "recoveredParity": { "path": "restore-recovered-parity-prod.json", "sha256": "<sha256>" }
    },
    "staging": null
  }
}
```

To include staging, set `stagingEvidence` to `verified`, replace `tiers.staging` with the four-field
object shown in the collection steps, and replace `restore.staging` with all five references from
the distinct staging recovery generation: `recoveryManifest`, `recoveryInventory`, `status`,
`parity`, and `recoveredParity`. Both sections must be present together, and the three observed staging environment values
must be supplied all-or-none. Artifact paths are safe relative paths beneath the dossier; links,
duplicate paths, malformed JSON, hash drift, incomplete comparator rosters, projection mismatches,
stale evidence, and another release, realm, Chain archive, or database all fail closed.

## Required environment

In addition to the existing runtime, record, and cross-repository variables, release evidence needs:

```text
SYSTEMA_RELEASE_EVIDENCE_MANIFEST
SYSTEMA_RELEASE_EVIDENCE_SHA256
SYSTEMA_STACK_RELEASE_MANIFEST
SYSTEMA_STACK_ENV_FILE
SYSTEMA_CONSTRUCTUM_RELEASE_ROOT
SYSTEMA_WINDOW_ROOT
SYSTEMA_MCP_ROOT
SYSTEMA_CHAIN_ROOT
SYSTEMA_LAWBOOK_DIR
SYSTEMA_VERIFY_PKG_DIR
SYSTEMA_PROD_RULESET_EVIDENCE
SYSTEMA_OPS_ROOT
SYSTEMA_RECOVERY_SET_ROOT
SYSTEMA_PROD_CHAIN_GENESIS_HASH
```

Every path is absolute. `SYSTEMA_STACK_RELEASE_MANIFEST` must resolve to the exact dossier artifact;
the remaining stack inputs must be the exact clean source/distribution/release inputs named by it.
`SYSTEMA_STAGING_RULESET_EVIDENCE` is additionally mandatory with `--tier both` and is omitted for a
production-scoped candidate; the validator does not accept a placeholder or production substitute.
`SYSTEMA_STAGING_CHAIN_GENESIS_HASH` is likewise required only when staging evidence is supplied.
