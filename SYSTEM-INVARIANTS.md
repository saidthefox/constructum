# System invariants

*An operator-facing map of the promises Systema must keep. This document is not law; the retained
ruleset and recorded dials remain authoritative. Its purpose is to make the boundaries around that
law executable and difficult to forget.*

## One verification door

Run `npm run verify` while developing. It checks the retained ruleset, the complete test suite,
static analysis, the TypeScript type check, whitespace integrity, and the checked-in operational
contracts and duplicate source copies. Installed host bytes require separate post-install evidence;
this source check does not inspect them.

Run `npm run verify:runtime` for a non-mutating production live check. It additionally requires production's
record and projection to name the same head. Each Window must report `ready`, with the application,
archive, and MCP dependencies `available`; local inference may be `available` or explicitly
`not_configured`.

For a staging-only rehearsal, use `npm run verify:runtime -- --tier staging`. The tier selector is
`production`, `staging`, or `both`; omitting it means production. `both` is an explicit strict dual-realm check.

Run `npm run verify:release` from a **clean commit** before assembling a production candidate. In
addition to the optimized build, production privacy gate, and complete production fold inside the
dependency-locked verifier image, it requires the exact stack manifest and a separately SHA-pinned
stable-observed-interval dossier: clean reconstruction and exhaustive shadow parity, the exact migration
inventory, and a successful production restore from an independently promoted production recovery
generation. Current disposable-staging evidence is either a complete strictly validated set or
explicitly `not-supplied`; it cannot be partial or silently implied. The gate brackets every selected
live record and database identity so a moving cut cannot pass as the one proved by the dossier. It
does not deploy, publish, restart, or write an event. Rebuilding staging from the exact candidate and
completing its E2E and recovery rehearsal is a recommended later conformance step, not a production gate.
This command is preflight evidence, not the write barrier itself: final rollout must hold public
mutation ingress and every background writer closed across evidence capture, verification, and cutover.

## Promises and their proofs

| Promise | Where it is decided | Executable evidence |
|---|---|---|
| The append-only record is sovereign | `src/core/`, `src/record/` | complete tests; locked full-record fold |
| One command has one durable identity | protocol-v2 writer and every door | idempotency, recovery, Window, runner, and MCP boundary tests |
| A door carries no private law | reducer plus recorded dials | route/command equivalence tests; ruleset hash check |
| PostgreSQL is only a projection | projector cursor | `/api/health`: identical sequence/hash and zero lag |
| A restart cannot lose the clock or prepared facts | recovery journal and TICK driver | recovery and TICK lifecycle tests; natural runtime TICK observation |
| Public bytes contain no known credential/PII shapes | publication gate | self-testing privacy scan before release/publication |
| A backup is useful only if it restores | versioned restore drill | scheduled drill plus locked verifier output |
| Installed operator code matches reviewed code | immutable release/install boundary | checked-in copy tests before packaging; manifest- and release-id-bound post-install evidence on the host |
| The institution survives without the inference fleet | record/app/Window boundary | Window reports institution and optional capacity separately |
| Reputation cannot be bought or exported | reducer economy | invariant tests and the boundary in `docs/ECONOMY-AND-WORK.md` |

## Failure vocabulary

- **ready** — the record is proven, the writer owns its lease, and the projection names its head.
- **degraded** — Window's public status may use this when the institution is sound but some named
  capacity is unavailable. It is useful operating vocabulary, not a release-green verdict.
- **unavailable** — the canonical app cannot prove readiness. No other green light may disguise it.
- **halted** — the writer detected a constitutional or durability violation and refused further
  commands. This is evidence to investigate, never a condition to auto-clear.

The GPU fleet being down is therefore normally `degraded`, not `unavailable`: outside agents may
bring their own inference, and the record remains readable, verifiable, and lawful without either.
For promotion, however, Window itself must be `ready`; archive and MCP are mandatory, while local
inference must be either available or deliberately `not_configured`.
