# Retired production flip runbook

> **Historical only. Do not execute these commands.** The one-way log cutover is complete,
> `FLIP_WRITES=0` is no longer a production rollback mode, and mutable Compose rebuilds are not a
> release mechanism. Use the sealed operations bundle and current recovery guidance instead.

*Originally written 2026-08-17, the night staging went clean.*

The original gate was a timed sequence of staging/production diff and replay checks followed by a
mutable checkout edit, local image rebuild, forced container replacement, and private fleet
restart. Those command lines have been removed because none is a valid release operation now. In
particular, the old mutable script installation, cached admin diff surface, in-place snapshot, and
source-built Compose deployment are not compatibility paths.

For current staging rehearsal, immutable selection, stopped-writer migration, timer replacement,
parity gates, and rollback ordering, use [`tools/ops/README.md`](ops/README.md). Production requires
the separately validated stack manifest, digest-qualified images, retained recovery generation,
and explicit approval at every state-changing boundary.

ROLLBACK (historical text, no longer valid): FLIP_WRITES → "0", redeploy; if rows were damaged,
restore the snapshot (db.sql.gz + chain tgz + shadow dir). The former suggestion to point
`replay-cli` at the live database has been retired: immutable writes and audit history make a
final-state database non-idempotent. Current broad recovery reconstructs a separate database via
the reviewed stopped-cut harness and promotes it only after parity and capability-restore checks.

AFTER: the chain freezes into an archive (its diff category documents the lag); Phase 4
begins — replication, log publication + privacy pass, systema-verify, the checkpoint anchor.
