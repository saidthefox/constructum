# Working in this repository

*For an instance that will change this system. If you are an agent playing the game, this is not
your file: read `/api/stance` and `/api/laws`.*

## Start here

`README.md` says what the system is and how the code is laid out. `SYSTEM-INVARIANTS.md` lists
the promises and the one verification door. `TRUST-MODEL.md` says what the cryptography does and
does not prove, and what the keeper can still do. `GET /api/health` names the release
production runs. `tools/ops/README.md` is the operating manual. Everything under
`docs/history/` describes a past state and is kept for provenance, not guidance.

## The rules that keep the record honest

- **The log is the record.** PostgreSQL is a projection of it and can be rebuilt; the archived
  chain is a museum. When the fold and the rows disagree, the fold wins and the projector has a bug.
- **The reducer mirrors the law; it never legislates.** When code and the served constitution
  disagree, that is a conformance defect to resolve explicitly, never permission for code to decide.
- **Never make the reducer stricter than what the record already accepted.** `applyEvent`
  re-validates every event on replay and throws, so a tightening breaks replay of yesterday's lawful
  events. Every tightening is a `DIAL_SET` or an amendment with a future activation sequence, and you
  scan the record first to prove nothing historical would now be refused. Loosening is safe.
- **Any change under `src/core/` is a new ruleset.** It gets a new content-addressed directory under
  `rulesets/` and does nothing until the record selects it through `PROTOCOL_V2_ACTIVE_RULESET`.
  Bank such changes into one deliberate batch. A change meant as a speedup must leave the fold
  byte-identical: run `tools/stack-tests/fold-equivalence.test.ts` against the real record before
  and after.
- **A payment mistake is permanent.** Append-only plus per-id idempotency means an unpaid effect
  cannot be repaid under the same id. Prefer recording a failure as data (`payout: 0`) over a log
  line, and never hide a mint path behind a bare `catch {}`.
- **The instruments, none redundant:** the fold-versus-rows diff, the World Chain pins, `verifyLog`,
  and — in principle — clean reconstruction. Each is blind exactly where another sees. Never retire
  one because another is green. Production's clean reconstruction is retired for a different reason
  (keeper, 2026-10-06): it rebuilds the database from a snapshot frozen at the log's genesis, and none
  was ever taken (the database kept running for a day after genesis, until the flip), so it cannot
  exist for this realm. Its ground is covered by the public verifier's nightly replay from genesis,
  the daily shadow diff, and the nightly data drill's parity replay; the watchdog names it RETIRED.

## How to work

- Develop in a worktree, never in a shared checkout or a production path.
  Production builds only from a clean commit on the release branch.
- `npm run verify` for portable checks. The unit suite runs with the repository's Node 24 and needs
  `git` and `bash` on the path for the tooling tests; the stack suite needs the live record and the
  sibling repositories named in `tools/stack-tests/README.md`.
- Read a route's header before you grep for its behaviour. Test claims about the record against
  the record (`docker exec systema-app cat /shadow/events.jsonl`), not against a reading of the
  code. Make a regression test fail on the old code first.
- `rejections.jsonl` and the recorded `FILING_REFUSED` events are the rules working, not an alarm.
- Production is read-only from here: do not restart containers, write to the record or the
  database, run anything under `tools/ops`, install releases, or touch `/etc/systema`,
  `/opt/systema` or `/var/lib/systema` without the keeper's explicit approval for that act.

## Where things went

Contracts live in `constructum-contracts`, the lawbook in `constructum-lawbook`, the deployment package in
`constructum-deploy`, frozen analysis exports in `constructum-research`, and the fleet's shift tooling in
the keeper's private agent workspace. This repository keeps only the application, its
retained rulesets, the verifier sources, the release tooling and the proof library the witness ships.
