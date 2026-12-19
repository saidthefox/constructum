# tools/ops — the operator scripts, versioned

These are the **reviewed semantic source** for operational jobs. The supplied hardened units execute
a sealed, content-addressed Constructum release under
`/opt/systema/releases/constructum/<release-id>` through the root-owned
`/usr/local/libexec/systema-release-exec` launcher. They do not execute a developer checkout or an
ambient copy in the host's legacy scripts directory. Installed unit files, release selection, credentials, and topology are
deployment state and must be reviewed separately.

> **Deployment status:** this boundary has been installed on production since the 2026-09-16
> rollout, with the watchdog live from 2026-09-17. `GET /api/health` names the selected release
> and the receipts under
> `/var/backups/systema/status` are the evidence. There is no staging realm (retired 2026-09-14):
> every `staging` and `both` path in this document is dormant machinery for a rebuilt realm, and
> where it says "current staging" read "a future staging". The production host changed on 2026-09-27; the
> former one is a nightly pull-backup target. Installed unit files,
> release selection, credentials, and topology remain deployment state, reviewed separately from this
> source.

## Release source and installed state

The checked-in examples contain placeholders and portable defaults, never private LAN addresses or
usable credentials. Configure topology only in root-owned deployment files outside the repository.
The host's legacy scripts directory is legacy installed state: do not copy it back into this directory, treat it as an
authority, or execute it for a release rehearsal. After an approved rollout, compare installed unit
bytes and the selected release id with the reviewed artifacts; drift is an operational failure.

`npm run ops:check` checks source safety and release contracts without reading mutable installed
scripts or making source and installation silently overwrite one another.

The fleet-era operator aids (`nightly-quiet.sh`, `q38-batch.sh`, `queue-run.sh`, `queue.py`,
the model-host units, and the `mac/fleet-loop`/shift helpers) left this directory on 2026-09-25 for
the fleet's own home in the keeper's private agent workspace; the launcher never
executed them and still refuses anything outside its allowlist. One was left behind:
`shift-postmortem`, a fleet shift helper that no unit runs. `mac/` now holds only the
production witness roles that `install-mac-prod-witness.sh` installs. `systema-court-anchor.sh`
and `shadow-genesis-prod.sh` are retained refusal stubs (exit 78); do not install either as a
timer from a shared checkout.

## Immutable release boundary

Unattended verification, publication, backup, and mainnet-authority jobs all call
`systema_require_immutable_release`. A clean Git worktree alone is insufficient: the selected
release must have provenance, full and runtime SHA-256 manifests, an exact release id, and a
root-owned tree with no group/other writes. Runtime bytes are rechecked on every invocation; the
full tree is checked at installation.

The supported preparation path is one command, followed by a separately evidenced image build. Do
not replace it with a hand-written `git archive`, host `npm ci`, or direct `docker build`; those
shortcuts omit the pinned toolchain, permission normalization, reproducibility checks, and closed
image-input proof.

Prepare from a clean commit into an existing empty real directory beneath `/tmp` or `/var/tmp`:

```bash
set -Eeuo pipefail
umask 077
SOURCE=/path/to/clean/constructum
PREPARED=$(mktemp -d /var/tmp/systema-release.XXXXXX)
EVIDENCE=$(mktemp -d /var/tmp/systema-release-evidence.XXXXXX)

"$SOURCE/tools/ops/prepare-release.sh" "$SOURCE" "$PREPARED" \
  | tee "$EVIDENCE/prepare-release.stdout.log"
tail -n 1 "$EVIDENCE/prepare-release.stdout.log" \
  | jq -e 'select(.schema == "systema.prepared-release.v1")' \
  >"$EVIDENCE/prepared-release.json"
"$SOURCE/tools/ops/build-release-image.sh" "$PREPARED" "$SOURCE" \
  >"$EVIDENCE/application-image-build.json"

jq -e '.schema == "systema.prepared-release.v1"' \
  "$EVIDENCE/prepared-release.json" >/dev/null
jq -e '.schema == "systema.application-image-build.v1"' \
  "$EVIDENCE/application-image-build.json" >/dev/null
```

`prepare-release.sh` verifies the clean source, exports its exact commit without `.git`, normalizes
directories and executable files to `0755` and other files to `0644`, and rejects forbidden
secret/private-key names, unsafe links, and special files. It builds the digest-pinned Linux/amd64
Node 24 toolchain with BuildKit provenance disabled, accepts only one Linux/amd64 platform-manifest
digest from the structured build metadata, proves the local engine addresses that runnable image by
the same digest, and runs it by that immutable id. Inside that prepared toolchain container, only
`npm ci` receives a network; Prisma generation and the optimized application build run with no
network. Building the toolchain itself still uses the builder network for digest-pinned base access
and packages from the dated Debian snapshot, and the later final-image build likewise runs its
pinned `apt`/lockfile stages on the builder network. This is controlled-input evidence, not an
offline build claim. The build fixes the Next build id to the Git commit, refuses Preview Mode or
Server Actions before deriving otherwise-unused deterministic build keys, rejects caught
Prisma/OpenSSL failures, and removes cache/trace drift. The script then invokes `seal-release.sh`,
which rechecks the clean source and exact source roster and emits `RELEASE.json`, the runtime and
image-source manifests, the exhaustive full manifest, and `.release-id`.

`build-release-image.sh` independently verifies the full seal, rebuilds only the closed image-input
roster with BuildKit provenance disabled, accepts and locally resolves only the structured
Linux/amd64 platform-manifest digest, validates the release/revision/source-manifest labels, and
prints that immutable local application image id. The final build audits every `/app` directory for
read/traverse access and every file for read access, then probes the exact entrypoint artifacts as
the unprivileged `node` user. It retains conventional modes instead of recursively changing the
large dependency tree and creating an overlay copy-up layer. The Compose contract supplies the
read-only root filesystem; runtime writes belong only on declared tmpfs or state mounts. The source
mode normalization and final readability audit are the `eb11f83` permission boundary: an owner-only
temporary archive must never become an unreadable root-owned installation.

The application and verifier images omit `org.opencontainers.image.licenses`: neither the pinned
Node/Debian base nor third-party npm dependencies is wholly MIT. Both instead label the first-party
grant explicitly as `org.systema.first-party-license.expression=MIT` with scope `/app/LICENSE`.
The application image additionally points to `/app/THIRD_PARTY_COMPLIANCE`, whose closed inventory
and content-addressed notices describe the reviewed third-party boundary.

`RELEASE_ID` identifies the sealed source and operational release; it is not an OCI image digest.
Neither script tags, pushes, signs, installs, selects, restarts, or deploys anything. Preserve the
two JSON documents, then record the exact registry digest if the reviewed image is later published.
The pinned base, dated Debian snapshot, lockfile, deterministic application build, and source
manifests make the inputs reviewable and remove the known build drift. They do not by themselves
prove a registry's bytes, a remote signature, the builder implementation, or byte-for-byte image
reproduction; retain those as separate provenance evidence and deploy only by digest.

Next generate and fully validate the cross-repository `systema.stack-release.v2` candidate with the
`constructum-deploy` repository's tier-scoped `validate-stack-release-manifest.sh`. A production-scoped candidate
binds the five Git commits, digest-qualified production images, exact lawbook/verifier
distributions, active/candidate rulesets, exact production verifier evidence, and the ops topology,
with no staging image or tier keys. A later staging rebuild from those exact candidate bytes may
generate the `both` scope with distinct staging verifier evidence; partial or mixed
scope is invalid. Tests, migrations, backup/restore
receipts, alert delivery, SBOM/attestation, and approvals remain separate promotion evidence; the
closed manifest schema does not claim to contain them. Follow the `constructum-deploy` repository's
`systema/README.md` for the exact generator and validator argument order (the deployment package
moved there from the Docker repository on 2026-09-25).

After review, a production-scoped installation takes exactly three inputs:

```bash
"$PREPARED/tools/ops/install-release.sh" \
  "$PREPARED" \
  /secure/candidate/stack-release.json \
  /secure/candidate/production-ruleset-evidence.json
```

Only a `both`-scope manifest takes the optional fourth input
`/secure/candidate/staging-ruleset-evidence.json`; a production manifest rejects it. The installer
places two disjoint root-owned leaves:
the Constructum tree under `/opt/systema/releases/constructum/<release-id>` and the exact manifest
plus the production evidence—and, for `both` scope only, staging evidence—under
`/opt/systema/releases/stack/<sha256-of-manifest>`. It
atomically selects both in the four-field `/etc/systema/release.conf`; it does not restart a
service. Selecting a release still changes what the next timer invocation will run and therefore
requires production approval. Never invoke the installer merely to test whether a candidate would
validate; it is a privileged selector mutation, not a dry-run validator.

The lawbook and verifier named by that stack manifest must already exist at
`/opt/systema/lawbooks/<sha256-of-FILES.sha256>` and
`/opt/systema/verifiers/<sha256-of-FILES.sha256>`. Each leaf is root-owned and non-writable, has no
links or special files, and has one byte-sorted exhaustive `FILES.sha256`; every descendant
directory and regular file is likewise root-owned and non-writable by group/other. There is no `current`
alias. The installer rechecks those bytes and every ruleset selection carried by the manifest's
scope before it changes the selector, but the Docker validator remains the gate that proves the
other repositories, images, environment, and ops file hashes against the same manifest bytes.

Copy `systema-ops.conf.example` to root-owned `/etc/systema/ops.conf` and replace every placeholder.
Before running `install-ops-units.sh`, provision the four mandatory production recovery credential
files named below. The two staging recovery credentials are optional while current staging remains
disposable, but they must be provisioned together before enabling staging recovery. When they are
present, the installer compares the two realms' database passwords and envelope keys without
printing them and refuses reused material. It then installs dedicated identities, the stable
launcher and alert transport, and bounded unit definitions, but enables nothing. Provision all
other credentials before enabling any timer:

| Service | Credential capability |
|---|---|
| replication | one recovery-host SSH key plus pinned `known_hosts` |
| production backup | the production `systema_backup` password plus the encrypted global-production office-key bundle |
| optional staging backup | only the staging `systema_backup` password; never a production credential or office-key bundle |
| projection diagnostic | only the tier's `systema_diagnostics` read-only database URL |
| reconstruction | only an unprivileged disposable-database password; reviewer keys are public |
| checkpoint | only the encrypted checkpoint keystore and its password |
| Forge receipt bridge | only the private receipt-admission bearer token |
| Forge attestor | only the verifier keystore and password |
| Forge relayer | only the relayer keystore and password |
| production full restore | only the production database envelope key and global-production office-bundle password |
| staging full restore | only the staging database envelope key; never the production office capability |
| archive export | a dedicated read-only archive database URL |
| offsite publication | one destination-specific SSH key plus pinned `known_hosts` |
| alert transport | one HTTPS webhook URL |

Root-owned sources for those credentials live under one service-specific directory in
`/etc/systema/credentials`; do not keep a shared omnibus secrets directory readable by several
jobs. Systemd exposes only the named files in a private credential directory. Scripts discover it
through `CREDENTIALS_DIRECTORY`; secrets are not placed in unit environment lines or command arguments.
Production backup requires `backup-db-password-prod` and `office-key-bundle-prod`; its full recovery
also requires `chainkey-master-prod` and `office-key-password-prod`. Optional staging backup and
full recovery require the pair `backup-db-password-staging` and `chainkey-master-staging`. Staging
never receives the production office capability. The installer refuses enabled legacy unscoped
restore units before replacing their unit files.
The alert script is installed outside the selected application release so a corrupt release can
still report its own refusal.

Canonical record access uses the non-writing `systema-record-readers` host group created by the
installers. Before the first hardened service rehearsal, copy and hash both record trees into their
new exact leaves during the approved stopped-writer cut. Set
`CONFIRM_SYSTEMA_RECORD_PERMISSION_MIGRATION=stopped-copy-verified` only after the source and
destination inventories match. The general ops installer then preserves each application owner,
changes the group recursively to `systema-record-readers`, sets directories to `2750`, and regular
files to `0640`. Prove uid 1000 can append and that newly created files inherit the group before
reopening either writer. The installer adds publisher, replicator, backup, checkpoint, privacy,
pin, watchdog, replay, and diagnostic users to the group; the Forge installers add their own
production and staging identities. Do not make unpublished staging facts world-readable as a
shortcut. This stopped-stack permission migration is an approval-gated host change; the explicit
acknowledgement prevents `install-ops-units.sh` from performing it during an ordinary unit refresh.

## Host-path migration

Never repair the old layout with a blanket ownership change, a compatibility symlink, or a direct
move. Inventory the rendered Compose binds, systemd units, timers, cron commands, owners, modes,
ACLs, devices, capacity, record heads, database migration head, image digests, and every source
path first. Reject a symlink or special file in any source, destination, or privileged ancestor.
Create only fresh leaves beneath the root-owned standard ancestors `/opt/systema`,
`/var/lib/systema`, `/var/backups/systema`, and `/etc/systema`.

An initial `rsync -aHAX --numeric-ids` may reduce downtime, but it is not the cut. With explicit
production approval, remove ingress; pause every application, projector, publisher, Forge,
checkpoint, backup, recovery, container, legacy timer, and cron writer; then prove no affected file
or database is changing. Repeat the no-link and capacity checks and make a final copy without
`--delete`. In both source and destination, generate byte-sorted relative-file SHA-256 lists and
compare them exactly; separately compare directory inventories, numeric owners, modes, ACLs, and
extended attributes. Use native consistent PostgreSQL backup/restore and SQLite backup/integrity
procedures rather than treating live database files as ordinary copies.

Only after replay, projection parity (including ingots), chain verification, privacy, and
publication-generation checks pass against the copied production layout may a new selector or unit
be installed. Keep every old tree read-only for the recorded rollback window; never delete it as part
of migration. During the production selection cut, pause old and replacement timers together,
install and verify the production-scoped candidate leaves, select the four-field release file, then
replace one production job at a time. A later disposable-staging rebuild and rehearsal is recommended
but does not gate production selection. A rollback
reselects the previous immutable code/stack configuration and retained data paths; it never rewrites
canonical history. The `constructum-deploy` repository's `systema/HOST-PATH-MIGRATION.md` supplies the companion
container checklist.

## Failure receipts, monitoring, and recovery

Publisher, privacy, pin, replication, backup, restore, and checkpoint jobs return nonzero on any
instrument or component failure and write an atomic JSON receipt under
`/var/backups/systema/status`. `systema-ops-watchdog` evaluates each receipt independently, calls
the semantic `/api/health` endpoint, binds the published manifest head back to the canonical log,
requires clean stable-cut replays, and checks the mechanical witness plus every enabled Forge
production role. Explicit `--tier staging` or `--tier both` invocations add the staging
witness/lifecycle and remain strict. It emits one Prometheus metric per named
check plus a completion timestamp that makes a stale textfile alertable, and triggers the alert
unit on failure. An alert receiver must be
provisioned and tested; journald alone is not notification.

The checkpoint's private diagnostic ledger stays under
`/var/backups/systema/status/checkpoint`. Only a successful confirmed or idempotently reverified
run atomically refreshes the non-secret
`/var/lib/systema/containers/status/production/checkpoint/last-success.json` marker, mode `0644`.
The overview container mounts that single marker read-only and treats its age as liveness; it never
receives the signer ledger or credentials.

Record replication prunes its generations after every successful install (2026-09-28): the
selected generation, the newest 48 and the newest of each of the last 14 UTC days stay on both targets;
older ones, which are strict prefixes of newer ones, are deleted (`SYSTEMA_REPLICA_RETAIN_RECENT`,
`SYSTEMA_REPLICA_RETAIN_DAYS`, `SYSTEMA_REPLICA_RETENTION=off`). The Mac Mini runs the same library
over SSH; counts land in the replication receipt's `facts.retention`. Until then nothing was ever
removed and the Mac Mini filled its disk at 507 generations.

Record replication now creates verified, immutable generations and atomically moves a `prod` or
`staging` symlink only after all bytes and the v2 recovery journal verify locally and remotely.
Existing in-place replica directories are deliberately refused. During the approved rollout, copy
each old directory to a separately named retained location, hash both copies, leave the original
read-only, run replication, and verify the new selector. Expiry is a later, separately approved
retention action. Do this on the production recovery host, and on a staging recovery host only when
that realm is deliberately retained. The local replica root is
`systema-replicator:systema-backup` mode `2750`; generated content is read-only, so restore drills
can traverse it without receiving the replicator's write capability.

The sealed production Chain input at `/var/lib/systema/chain/archive` is public evidence. Optional
staging recovery uses the separate `/var/lib/systema/chain/staging-archive`; it never packages the
production Chain as a substitute. Before its realm's backup is enabled, each archive must contain
`chain.db`, contain no link or special file, and be root-owned, non-writable, and
readable/traversable by uid 1000 and `systema-backup`. The installer verifies this shape but does
not silently normalize a mutable Chain copy.

The installer creates `/var/lib/systema/offsite` as a private empty leaf owned by
`systema-offsite`; it deliberately does not initialize or select a remote. Before enabling the
offsite timer, initialize a `main` worktree as that identity, configure only the approved remote,
put its exact URL in `SYSTEMA_OFFSITE_EXPECTED_REMOTE`, verify the worktree is clean, and provision
the destination-only SSH key plus pinned `known_hosts`. Push a harmless staging generation and
prove the acknowledged remote commit before production approval.

`systema-backup-prod.service` and `systema-backup-prod.timer` create the mandatory nightly
production recovery point under `/var/backups/systema/recovery/production`. One invocation stages
and verifies exactly four components:
`record-prod.tar.gz`, `postgres-prod.tar.gz`, `chain-prod.tar.gz`, and the encrypted
`office-keys-prod.enc`. `systema-backup-staging.service` and `systema-backup-staging.timer` are a
separately enabled optional path for disposable current staging under
`/var/backups/systema/recovery/staging`. That invocation uses a different lock, generation root,
`current` pointer, status receipt, database credential, record, and Chain archive and packages
exactly `record-staging.tar.gz`, `postgres-staging.tar.gz`, and
`chain-staging.tar.gz`. It receives no production office keys. A staging failure or missing staging
configuration cannot block production promotion, advance or prune production generations, or age
production's recovery point.

Each realm's `systema.recovery-set.v3` manifest has singular `recordHead`, `postgresSnapshot`, and
`chainSnapshot` fields, labels its environment and kingdom, and carries an exhaustive checksum inventory. Each
database uses its own credential file and explicit IPv4-loopback listener as that isolated realm's
dedicated local `systema_backup` role. Equal listeners and, when staging credentials are present,
equal credential material are rejected. Neither job receives the Docker socket, an admin password,
DDL authority, or a runtime DML credential. Each Chain copy comes from that realm's read-only archive
through Python's SQLite backup API, is integrity-checked, and must match the configured immutable
realm Chain genesis before it can be packaged. Record tarballs include a manifest and
checksums and must fold before promotion. `pg_dump` imports an exported read-only MVCC snapshot, and
the backup records the exact canonical cursor read inside that same snapshot. The matching record
archive must contain that cursor but may legitimately extend beyond it. A restore requires exact
equality with the captured snapshot cursor and matches its event hash to the same realm's record
prefix.

Backup success is durable evidence only after every generation file and directory, the generation
namespace, the `current` pointer directory, and the status receipt have been synchronized. The
production watchdog ages status from its embedded `at` value as well as filesystem mtime
and resolves the named current generation, rechecking its exhaustive inventory. The release gate
independently requires an actually available checksum-valid production generation no older than 26
hours; the monthly full-restore receipt has its separate 32-day clock.

Run `restore-drill-systema.sh --environment production|staging --data-only` for a six-check
realm-specific rehearsal. The templated `systema-restore-data@.service`, scheduled by
`systema-restore-data-prod.timer` and `systema-restore-data-staging.timer`, selects the named realm's
own recovery root. The sixth check runs the exact stack-selected Constructum projector from the
restored snapshot cursor through the packaged record tail and proves complete authoritative and
Ingot parity again at the recovered head. Full production performs eight checks by adding its
database envelope key and the global-production office bundle; full staging performs seven by
adding only its own database envelope key. `systema-restore-full-prod.service`/`.timer` and
`systema-restore-full-staging.service`/`.timer` write independently named status, snapshot-parity,
and recovered-head-parity artifacts; their exact timers are `systema-restore-full-prod.timer` and
`systema-restore-full-staging.timer`. Production proof can never substitute for staging, even at an
equal record cut.
The drill images are taken only from the activated validated stack manifest and are recorded in the
receipt; parallel image environment overrides are not accepted. The immutable candidate dossier may
explicitly mark current staging evidence `not-supplied`; if it
instead declares staging `verified`, every staging tier and recovery artifact is mandatory and fully
validated. A fresh staging rebuild and recovery/E2E rehearsal is a recommended later conformance
step, not a production rollout prerequisite.
Missing credentials fail full mode; there is no successful “keys skipped” verdict. The staging
parity run selects the staging bedrock manifest, so its currently missing governance `ATTESTATION`
is honestly red rather than bypassed through production provenance. Restore containers run only
through a hash-pinned local rootless Podman client, with
digest-qualified images already present and `--pull=never`. The restore identity is not a member of
the Docker group. Its systemd unit's bounding set is the measured minimum for rootless Podman 3.4
under this sandbox: `CAP_SETUID`/`CAP_SETGID` for the `newuidmap`/`newgidmap` helpers plus
`CAP_DAC_OVERRIDE` and `CAP_SYS_ADMIN` to establish the user namespace and its mounts; the child
containers still use `no-new-privileges`, drop every capability, have no network, and use read-only
roots. The outer unit cannot use systemd settings that implicitly force `NoNewPrivileges` or block
namespace/device/cgroup setup; its host boundary is therefore the dedicated unprivileged identity,
the two explicit writable scratch/status paths, read-only inputs, and that four-capability
bounding set. Before installing or enabling either drill timer, provision non-overlapping subordinate
uid/gid ranges of at least 65,536 ids for `systema-backup` and rehearse Podman under the exact
systemd sandbox; installation fails closed where those mappings are absent, and the drill fails
closed where a rootless engine is absent or remote.

Clean reconstruction is a separate proof. Pre-provision two fixed, otherwise empty PostgreSQL
databases per tier under one unprivileged role. Provide a reviewer-signed exact-genesis baseline
dump/manifest and an independently captured exact-cut reference dump/manifest, configure at least
two distinct trusted reviewer public keys, and explicitly acknowledge the custodial baseline. A realm
with one human keeper may instead run a declared single-keeper review: both manifests state
`reviewPolicy: {threshold: 1, singleKeeper: true}`, `ops.conf` sets one key in
`SYSTEMA_RECONSTRUCTION_REVIEWER_KEYS`, `SYSTEMA_RECONSTRUCTION_REVIEW_THRESHOLD=1` and
`SYSTEMA_RECONSTRUCTION_SINGLE_KEEPER_REVIEW=acknowledged`, and every receipt names
`reviewMode: "single-keeper"` (see TRUST-MODEL.md). Either half without the other is refused. The
four evidence files live in `/var/backups/systema/reconstruction/<tier>` under root-owned,
`systema-replay`-group-readable directories mode `0750`; install the files as
`root:systema-replay` mode `0440`. Database dumps are recovery evidence, not public artifacts. The
nightly wrapper clears only those databases' `public` schemas and invokes
`clean-reconstruction-test.sh`; it never creates a database, clones final projection state into the
target, or accepts `--compare-only`. A green receipt must be one JSON document naming a finite,
stable cut and every authoritative comparator table, including ingots and revision/history models.

**Production has no exact-genesis baseline.** The database kept running for a day after the log's genesis
(2026-08-16 17:13 UTC) until the flip; the nearest copies are a nightly dump 14 hours earlier and the flip
dumps 18 hours later, and neither is the database at genesis. So production's clean reconstruction cannot
run and is retired (keeper, 2026-10-06); the machinery stays for any realm that has one.

The shadow-diff timer is a live, cursor-bound supplement to clean reconstruction. It executes only
from the selected release, reads the canonical record through the host reader group, and connects to
PostgreSQL through the tier's dedicated `systema_diagnostics` role. The transaction explicitly sets
and proves read-only mode. Detailed reports and locks live under
`/var/backups/systema/shadow-diff/<tier>`; neither is written beside `events.jsonl`, and the app no
longer serves a cached report from the canonical tree. The runner obtains the app's effective,
non-secret dial values from semantic health, so its rules comparison observes the runtime rather
than a second copy of the application environment. A malformed output, stale/unsafe input, runtime
misbinding, projection difference, or dial difference is a nonzero job and red status receipt.
The tier selects its immutable bedrock manifest from the sealed release (production and staging do
not share one), rebuilds the lot assay through the chosen cursor, and records both retained
transition and coin-effect compatibility profiles in the detailed and latest evidence.
`SYSTEMA_SHADOW_DIFF_KEEP` bounds detailed reports independently for each tier (default 30); the
atomic latest pointer and status receipt remain. Each `database-url-<tier>` credential is exactly
one newline-terminated URL, mode `0400`, for example
`postgresql://systema_diagnostics:<password>@127.0.0.1:<port>/systema?schema=public&connection_limit=1`.
The URL parser rejects remote hosts, extra query options, another database or role, and shared
runtime/migrator/backup credentials. The role can read only the columns needed by the comparison;
in particular it sees the gallery's record-derived `identity_hash`, never the legacy identity.
After adding that safe column, an existing database must be canonically re-projected before parity
can turn green; the migration intentionally does not infer or copy historical identity values.

The supported existing-database repair is `npm run repair:gallery-projection`. Stop every command
writer first, record the exact canonical head and projection cursor, apply the schema migration,
and place the tier's **migrator** URL in a temporary root-owned mode-`0400` regular file. From the
same sealed release that will run parity, first inspect the deterministic plan:

```
npm run repair:gallery-projection -- \
  --database-url-file /run/systema-repair/database-url \
  --expect-database-name systema \
  --shadow-dir /var/lib/systema/records/TIER \
  --max-seq STOPPED_HEAD
```

Only after the record head, database cursor, expected database name, retained-baseline census, and
plan have all been independently checked, repeat with `--apply --acknowledge-stopped-writes`.
Re-run the dry plan and require zero changes, then run the diagnostics-capability integration and a
live shadow diff before reopening writes. The operation verifies the complete mixed-ruleset record,
locks the Gallery and cursor tables, and updates only record-owned fields of exact event-backed
rows. It never prints or grants access to the legacy identity or reasoning. The five reviewed
production pre-door Gallery rows remain null by design and are recognized only by their complete
genesis-bound public tuples; the tool refuses every other unmatched row. Delete the temporary URL
file after the evidence has been captured. This procedure is a projection repair, not authority to
change canonical history.

### Operating notes from the 2026-09 production rollout

These are the traps the first production run of these units hit. The detailed history stays in
the private archive's September 2026 release ledger.

- **A release switch invalidates every receipt.** The watchdog accepts only receipts carrying the
  selected `releaseId`. After selecting a release, re-run publish, privacy, replication, backup,
  shadow diff, pin verification and archive export, then both drills. A manual checkpoint run
  submits a World Chain pin, so the usual path is to let its nightly timer turn it green.
- **Drills after backup.** A drill requires a recovery set written by the same release; run
  `systema-backup-prod.service` first.
- **Restore images are pulled inside the sandbox.** The `systema-backup` Podman store must be
  filled by a `systemd-run` with the drill unit's identity, capabilities and paths; a plain
  `sudo -u systema-backup podman pull` fails on chown. The drill itself uses `--pull=never`.
- **Podman 3.4 traps.** `podman exec` truncates large output (around 230 KB) and still exits 0,
  so copy files out with `podman cp`. tmpfs `uid=`/`gid=` options are unsupported; use
  `mode=1777`.
- **Deferring a watchdog check.** `SYSTEMA_WATCHDOG_DEFERRED_CHECKS` in `/etc/systema/ops.conf`
  (space-separated; only `replay-prod`/`replay-staging`) keeps the metric red with `deferred="true"`
  but does not fail the run or alert. A deferral is a disclosed gap, not a pass.
- **Retiring a watchdog check.** `SYSTEMA_WATCHDOG_RETIRED_CHECKS` (only `replay-prod`/`replay-staging`)
  with `SYSTEMA_WATCHDOG_RETIRED_REASON` stops evaluating a proof that cannot exist for the realm. The
  watchdog prints `RETIRED <check> <reason>` on every run, records it in its receipt, and exports
  `systema_ops_check_retired{check}`; a check cannot be both deferred and retired. Production's
  `replay-prod` is retired (keeper, 2026-10-06): no database snapshot was frozen at the log's genesis.
- **Witness freshness.** The Forge witness proves a record prefix that trails the live head. The
  watchdog checks that the witness's `recordHeadSeq` is not beyond the head and that the event at
  that seq in `events.jsonl` has the witness's seq and hash, rather than demanding the head itself.
- **Semantic health.** `/api/health` always returns `record` (`seq`, `hash`, `halted`) and
  `projection` (`seq`, `hash`). `record.halted` is null while the writer is healthy and a reason
  string when it is halted; a script comparing the two heads reads that field.
- **Disk budget.** A sealed release build needs about 15 G free on `/`. `/` filled on 2026-09-15
  and took PostgreSQL down; prune `docker builder` cache, stale `/var/tmp` release trees and old
  `release-*` image tags before building. Disk alerts were added on the host's
  Prometheus in September 2026; their rules are not versioned in this repository.
- **Build hygiene.** Never commit in the release worktree while `prepare-release.sh` runs; the
  build id check reads `HEAD` at the end.
- **Root changes are keeper-run — by policy, not by the host.** The host's operator account has passwordless
  sudo (this line said the opposite until 2026-10-06), so any process or key that can act as that
  account can act as root, and nothing on the host makes these steps keeper-only. Private
  Compose edits, credential installs and unit installs are reviewed scripts the keeper runs; keep a
  backup of each file they replace.

## Approval-gated activation rehearsal

Installing these files is not activation. Before changing any production timer or cron entry:

1. From the final clean commit, run `prepare-release.sh` and `build-release-image.sh` exactly as
   above. Preserve their JSON output, the sealed release id, the immutable local image id, and—if
   published—the exact registry digest and separate attestation/signature evidence. A new source,
   release-preparation, Dockerfile, base, or lockfile change invalidates earlier release/image
   evidence.
2. Generate production's ruleset-authorization document with the exact standalone verifier
   distribution and exact record cut. Include a distinct staging document only for an explicit
   `both`-scope rehearsal. Generate and fully validate the closed stack manifest
   against the clean repositories, sealed release, locally present digest images, immutable
   lawbook/verifier distributions, environment contract, and exact ops checkout. Keep the broader
   test, migration, recovery, alert, and approval dossier beside it rather than adding fields the
   closed manifest schema does not accept.
3. Only after review, install the sealed release, manifest, and every evidence document required by
   its explicit scope with `install-release.sh`. Record the selected release configuration
   and verify the installed tree with `verify-release.sh RELEASE_ROOT --full`. Installation changes
   what the next launcher call executes even though it does not restart a service.
4. Fill `/etc/systema/ops.conf` without placeholders. Record SHA-256 approvals (since 2026-09-27 the host's
   `systema-pin-refresh`, in the private host tooling that accompanies the `constructum-deploy` package, re-pins a binary after a package update
   when it can prove the new bytes; the first approval is still by hand) for host `psql`,
   `pg_dump`, and the clean-reconstruction harness's `pg_restore`, plus Python, OpenSSL, `cast`,
   Git, SSH, rsync, and rootless Podman. The validated stack manifest selects each digest-pinned
   Constructum, Chain, and PostgreSQL drill image. Keep production
   and staging ports, records, evidence, roles, and credentials distinct. The installer rejects
   path values that disagree with the paths sandboxed by the supplied units.
5. Put each credential source in its named root-only directory under
   `/etc/systema/credentials`, mode `0400`. In particular, provision the backup password from the
   deployment package's distinct `systema_backup` role, and the two diagnostic URLs from each tier's
   distinct `systema_diagnostics` role—not the runtime, migrator, or backup credentials.
   Rotate every credential or signing capability that may have appeared in review transcripts or
   other uncontrolled material before it is admitted to the release; never copy such values into
   the evidence dossier.
6. Rehearse each oneshot manually as its service identity on non-production fixtures. Prove a red
   dependency returns nonzero and creates the expected named failure receipt. Rehearse production
   restore modes with the pinned rootless engine and locally present digest images; repeat for
   staging only when that realm is explicitly selected.
7. Route `/var/backups/systema/status/metrics/systema-ops.prom` through node exporter's textfile
   collector, load `systema-prometheus-rules.yml`, and prove both a deliberately red check and a
   stale or absent watchdog reach an external receiver. Until both alerts arrive, monitoring is
   not live.
8. Inventory existing cron jobs and timers. With separate approval, disable the mutable legacy
   jobs, install these unit files, enable the watchdog first, then enable one replacement timer at
   a time. Never run old and new single-writer publication, replication, checkpoint, or Forge jobs
   concurrently.
9. To assemble the immutable candidate, require the independent four-component production backup,
   production data and full-key restores, production reconstruction and live shadow diff,
   publication and replication generations, privacy scan, and pin check. The dossier must either
   supply strict current-staging evidence or say `not-supplied`; partial staging proof is forbidden.
   A later rebuild of disposable staging from the exact candidate should run its
   distinct three-component backup, data and full-key restores, clean reconstruction, live shadow
   diff, and complete newcomer/gameplay/judgment/Forge/privacy/public-surface rehearsal.
   **For this production realm, "production reconstruction" cannot be supplied:** it is retired (see
   "Production has no exact-genesis baseline" above), so the evidence gate that demands it
   (`npm run verify:release`, `tools/RELEASE-EVIDENCE.md`) is not this realm's gate. The other
   proofs in this step stand, and `SYSTEM-INVARIANTS.md` lists what a production release is
   admitted on.

The 2026-09-14 read-only review found these gates red; the 2026-09-16 rollout closed them, and
the private archive's release ledger records how. Treat any regression in their receipts as a live rollout defect
to investigate, not as a source defect these scripts have already cured.

The first production run of any step, changing a timer, selecting a release, opening the loopback
database port, altering database roles, replacing a public directory with a generation symlink, or
retiring a legacy job is production state change and requires explicit operator approval.

## Production Forge witness

After the complete mainnet canary, install the persistent production observer with:

```bash
./tools/ops/forge-v3-enable-prod-witness.sh
```

It installs the unit definitions but enables only two keyless timers: the witness replays a
changed record head every fifteen minutes, while the observer reports finalized receipts and any
action that would follow. Observation has no credential and cannot write Systema or World Chain.
Receipt admission, attestation, and relay are separate service users, timers, status files, and
systemd credentials. Promotion is deliberately separate:

```bash
./tools/ops/forge-v3-configure-prod-lifecycle.sh receipts
./tools/ops/forge-v3-configure-prod-lifecycle.sh relay
./tools/ops/forge-v3-configure-prod-lifecycle.sh full
```

`receipts` enables only the finalized fixed-ABI receipt bridge. `relay` additionally enables a
permissionless gas relayer for claims whose recipient, amounts, provenance, and proof are already
fixed by a checkpoint. `full` additionally enables the verifier identity and publishes only after
complete local record verification, replay, coin assay, deployment binding, and the live required
two-of-two verifier threshold. No single service receives both verifier and relayer credentials.
Return immediately to keyless observation with `forge-v3-configure-prod-lifecycle.sh observe`.
None of these commands runs as shown: each refuses without its confirmation variable
(`CONFIRM_PROD_FORGE_OBSERVER_INSTALL=install-keyless-prod-observer` for the witness;
`CONFIRM_PROD_LIFECYCLE_CHANGE=configure-<mode>` for a lifecycle change), and each runs only from
the selected sealed release, not from a checkout.
This revokes use but deliberately does not delete encrypted keys or retained password files.

No mode owns a player wallet. SMELT remains an append-only Systema action, and MELT remains an
explicit World transaction signed by the current ERC-721 owner.

**Refused receipts and stranded claims.** When the app answers a receipt with HTTP 422 and
`permanent: true` (a malformed receipt, or a fact the reducer refuses), the bridge records the
transaction in `roles/bridge/refused-receipts.json`, admits the rest, advances its cursor, and keeps
its status `error` set so the watchdog's `forge-bridge` check stays red. Each run offers the
refused transactions again first; one the app admits leaves the list, and the alert clears when the
list is empty. Do not edit the file to silence the alert: fix the cause (usually an app release) and
let the next run admit it. Any other failure (RPC, finality, a closed door, an older app that does
not say `permanent`) stops the run without moving the cursor, as before. A claim whose `forge`
reverts and whose recipient refuses ERC-721 is reported in `checkpoint.strandedClaims` of the
inspection and every role's `status.json`; it is never relayed and no longer holds back later
checkpoints. It cannot be minted unless the recipient's code changes, and the burn stands. The
inspector scans at most 20,000 finalized blocks a run (`--max-scan-blocks`), so a long outage
drains over several runs.

**A checkpoint without its attestation record.** `forge-v3-attest.ts` writes
`<seq>-attestation.json` only after two confirmations; if that wait fails, the checkpoint is live
but the relay's input is missing. In `full` mode the `attest` role rebuilds it on its next run with
the keyless `tools/forge-v3-recover-attestation.ts`, and the `relay` role waits (`awaiting_relay`)
until it exists. In `relay` mode, where checkpoints are published by hand, run the same tool by hand
as a publisher (`--environment prod --output-dir <witness dir> --rpc <url> --seq <seq>`). It
refuses unless the transaction is finalized, matches the local candidate, and every signature
recovers to a live verifier.

**Checkpoints on a moving record.** Every signer replays the record only through the candidate's
own position (`forge-v3-witness.ts --through-seq`), so new events arriving while a candidate waits
no longer stop it being signed. If the witness has moved on to a newer candidate before the
cosignature arrives, the `attest` role publishes the newest earlier candidate that has every
signature and still extends the checkpoint on chain (its `deployment.previousSeq` equals the chain's
`latestSeq`).

**Receipts from two providers.** In production the app admits a receipt only when
`FORGE_RPC_URL` and `FORGE_RECEIPT_CROSSCHECK_RPC_URL`, on different hosts, return the same finalized
facts. The operator sets the second one as
`SYSTEMA_PROD_FORGE_CROSSCHECK_RPC_URL` in the compose environment (`constructum-deploy`). Without the second URL the receipt door answers 503 and the bridge stays red without moving
its cursor. A disagreement between the providers is retryable, never set aside as permanent.

**Disclosure (Law 35g).** The observe role's public status (`lifecycle.json`, served as
`/api/witness/lifecycle`) carries `checkpointSigners`: the checkpoint contract, the live roster and
threshold from the inspection, and the common-control sentence. That sentence must stay identical to
`FORGE_SIGNER_DISCLOSURE` in `src/lib/forgeDisclosure.ts`.

### Independent Mac witness

The Mac Mini can run a second, deliberately keyless production witness at login and every fifteen
minutes. It syncs the append-only record and public deployment read-back, performs its own replay
into Mac-local storage, and compares commitments with the primary witness. It reads the primary
first; when the primary holds a candidate the synced record reaches, the Mac replays through that
candidate's position (`--through-seq`), so the two meet even while the record moves. A lagging head
is reported separately from a commitment mismatch. It cannot publish checkpoints, admit receipts,
relay mints, or sign melts.

Prepare an exhaustively hashed candidate without selecting or starting it:

```bash
MAC_HOST=<witness-user>@<witness-host> \
  ./tools/ops/install-mac-prod-witness.sh prepare
```

Record and review the printed 64-hex bundle id. Then select only that existing candidate, with the
record reader and future signature-uploader topology rendered explicitly:

```bash
CONFIRM_MAC_PROD_WITNESS_ACTIVATION=select-reviewed-content-addressed-bundle \
MAC_HOST=<witness-user>@<witness-host> SOURCE_HOST=<source-user>@<source-host> \
SYSTEMA_SIGNATURE_UPLOAD_HOST=systema-forge-cosigner-upload@<source-host> \
  ./tools/ops/install-mac-prod-witness.sh activate <reviewed-bundle-sha256>
```

Production runs this job as a system LaunchDaemon under the dedicated Mac account
`systema-witness` (`SYSTEMA_MAC_WITNESS_LAUNCH=daemon`, since 2026-10-06), not as a per-user
LaunchAgent: root installs the rendered plist once, and activating a new bundle only moves the
selector. Where this section says LaunchAgent, "at login" or "per-user", it describes the
installer's default `agent` mode, which production does not use.

The LaunchAgent is `website.quartermachines.systema-prod-witness`. Its local status and artifacts
live under `~/Library/Application Support/SystemaWitness`; the installed runner lives at
`~/.local/bin/systema-prod-witness`. That stable launcher verifies a regular selector and the
complete `FILES.sha256` inventory beneath
`~/Library/Application Support/SystemaWitness/releases/<bundle-sha256>` before every execution.
The bundle also binds the exact Homebrew Node binary used to execute it. A Node update therefore
fails closed until a new bundle is prepared, reviewed, and activated. Activation prints the prior
selector; rollback means reviewing and activating that exact retained digest. No compatibility
symlink, mutable checkout, network volume, or ambient `node_modules` tree is executable.

These per-user files are content-addressed and made non-writable to catch operational drift, but
the Mac account owns them and can change their modes. They are not root-immutable evidence against
compromise of that same account. The separately keyed Mac verifier and two-of-two replay agreement
provide the intended machine/key separation; an independently administered host account would be
required for a stronger trust claim. The job retries after login even when the source host was not
ready during the first attempt. No signing secret is copied by the installer.

### Two-machine full witness policy

Do not copy the original production verifier key to the Mac. The supported promotion is two
separately keyed, separately replaying machines at a two-of-two threshold: the Mac derives and
uploads one candidate-bound signature, while the production host derives its own candidate and publishes
only after both signatures recover to the live roster. This adds machine and key-compromise fault
separation, but both machines still belong to one human operator domain; it is not a claim of
outside governance independence. Receipt admission and proof relay remain coordinated on the
production host because duplicating those idempotent side effects adds races, not verification.

After installing the Mac bundle, create its verifier in an interactive Mac terminal:

```bash
~/.local/bin/systema-prod-witness-provision-verifier
```

Create a dedicated SSH Ed25519 key on the Mac for signature receipts only; do not reuse the Mac
operator/read key. Configure SSH so the fixed `systema-forge-cosigner-upload@<source-host>` target
uses only that identity. Copy only its reviewed public key to the production host, then provision the locked
forced-command account from the selected immutable release:

```bash
CONFIRM_PROD_COSIGNER_UPLOAD_INSTALL=install-forced-command-cosigner-upload \
  ./tools/ops/install-forge-cosigner-upload.sh \
  /path/to/reviewed-mac-cosigner.pub 0x<lowercase-mac-verifier-address>
```

The account has no operator shell, source-read access, publication authority, or arbitrary upload
path. Its root-owned `authorized_keys` binds the reviewed verifier address and admits only one
bounded command; the receiver validates the candidate sequence, bound signer, exact JSON
schema/keys, production realm, and 64 KiB limit before an atomic idempotent write to the signature
dropbox. Rehearse rejected malformed, wrong-signer, and oversized inputs plus one valid fixture
before enabling full mode.

Then, from an interactive terminal on the production host, rotate the initial verifier policy using the newly
printed lowercase address:

```bash
CONFIRM_PROD_V3_VERIFIER_ROTATION=install-two-of-two \
  ./tools/ops/forge-v3-rotate-prod-verifiers.sh 0x...
```

Finally enable the Mac signature role and the coordinated production-host lifecycle:

```bash
MAC_HOST=<witness-user>@<witness-host> ./tools/ops/forge-v3-enable-mac-prod-full.sh
./tools/ops/forge-v3-configure-prod-lifecycle.sh full
```

Provisioning (`mac/forge-v3-provision-prod-verifier`, earlier) left the Mac verifier password in a
mode-600 file beside its encrypted key so the job can sign without a prompt; the key itself never
leaves the Mac. The rotation above (`forge-v3-rotate-prod-verifiers.sh`) is the onchain policy
change; these last two commands only switch the Mac and the host to `full`. After them, both
machines must agree for new checkpoints.
Loss of either verifier then stops new checkpoints until both keys cooperate in another rotation;
back up the encrypted Mac verifier and its password separately before rotating.

### Forge key recovery boundary

The offsite recovery set belongs in a private keys repository, not this
publishable application repository. Its `sync-forge-v3-ciphertexts.sh` copies only the encrypted
production relayer and verifier keystores, the encrypted Mac verifier, and disposable staging
keystores. Password files, lifecycle bearer tokens, raw private keys, player wallets, and `.env`
files must never enter either Git history.

Keep each keystore password in a separate password-manager or paper recovery channel. A future
password-only rotation preserves the EVM address and requires no onchain verifier change, but the
new ciphertext must be validated against that address and replace its offsite backup before the
old password is retired. Replacing a verifier's underlying key instead requires the current
threshold to authorize a new verifier roster.
