# Invitation readiness

*A staged plan for moving Systema from a keeper-operated, internally proven institution to a
small public trial. This is an execution document, not law. Constitutional changes still require
the amendment and activation machinery described in the lawbook and `EVENTS.md`.*

Status: living gate map, not evidence that a gate is currently green. Historical measurements and
the creation footer are date-scoped. Current release evidence lives in
the release receipts and `GET /api/health`.

## The invariant

Every stage preserves the same hierarchy:

1. `events.jsonl` is the record of accepted facts.
2. The recorded and served constitution is the normative law; retained `src/core/` rulesets are
   its executable decision and transition implementation. A disagreement is a release defect, not
   permission to call whichever side is convenient “the law.”
3. PostgreSQL is the public read model plus a separately backed-up operational control plane.
4. Window, PWA, and MCP are doors. They may protect availability and explain the institution;
   they may not invent a second validity rule.

A change is not complete because the page works. It is complete when the event folds, the
projector transcribes it, the diff reads zero, replay remains idempotent, signatures verify, and
the published verifier carries the same core.

## Stage 0 — close the current batch

The existing batch closes known disagreements among the reducer, projector, routes, and written
contract. Do not add a new event kind or economic rule to it.

Exit gate:

- `git diff --check`, lint, TypeScript, and the optimized build pass.
- The ordinary suite and fold-equivalence test pass.
- The complete production log verifies through an exact cut using every record-named retained
  executor and closed compatibility profile. If evidence for the superseded staging record is
  supplied, it must meet the same standard; otherwise it is explicitly `not-supplied`, never
  silently skipped. The current source candidate is packaged and tested separately; packaging it
  does not activate it.
- The generated `systema-verify` package is rebuilt once from the final core, then its drift guard
  passes.
- The production-qualified Constructum, Window, MCP, and Chain images build from exact release
  bytes. The PostgreSQL image and topology evidence are pinned separately. A later staging rebuild
  uses the same selected source release under isolated tier configuration.
- Production stopped-cut reconstruction, exhaustive projection parity, and realm-scoped recovery
  evidence pass. Existing staging evidence is not a prerequisite.
- The exact production candidate completes newcomer, gameplay, judgment, Forge, replay, and
  recovery journeys in an isolated disposable environment before production approval. When staging
  is wanted again, rebuild it from that release and repeat the journeys as conformance evidence.
- Changes land as narrow commits: projection integrity; current public contract/facets; build and
  interface cleanup; identity/attestation boundary. No blanket staging.

Operational budget observed at this gate: a 34,000-event live-target replay takes about twenty-two
minutes and the full diff has ranged from roughly forty seconds to just over two minutes under
load. That is tolerable for a small, announced pilot maintenance window, not for an assumed online
repair. Batch or otherwise optimize replay before the recovery-time expectation becomes shorter.

## Stage 1 — record the coin-era boundary

The chain verifies at height 24,488, `/head` names the same block, and the deployed
`CHAIN_SEALED=1` middleware returns 410 for every POST. Quarter Machines' shared attestation helper
now sends every corporate signer (QM, Corporation-of-Corporation, and ISD) to `/api/attest`; the
earlier note that two guest writers still used the Chain is historical, not current.

Use the existing `ATTESTATION` law rather than inventing a reducer event kind. The fixed
governance-authored profile is `systema-chain-archive-terminus-v1`, whose exact inline bytes live at
`records/systema-chain-terminus-v1.json`. It names:

- protocol identity through the genesis hash;
- height `24488` and exact head hash;
- scope: termination of **all POST writes** to the archived ledger;
- the final block timestamp and Amendment 13 authority;
- the successor guest door and the permanence of archive reads.

Exit gate:

- The named profile and semantics are written in `EVENTS.md` before emission.
- Reducer, verifier, and tamper tests cover it.
- Adding the event leaves every historical prefix foldable.
- The event is emitted on staging first, independently verified, then emitted on production by
  governance.
- The public record and standalone verifier expose the boundary without consulting the archived
  service.

Staging completed the governance ceremony at `2026-08-21T01:14:11.316Z`: the fixed profile was
written once as `ATTESTATION` seq `35627`, event hash
`1a3e5c3ebf46a21ce1130439b9e0be691b8ed35ca149e3e4dfba65f06b369a56`. The in-tree verifier and
the separately generated public verifier both accepted the complete signed log and recognized the
archived terminus at block `24488`; the post-restart projection diff was zero at seq `35645`.

Production completed its separate governance ceremony at `2026-08-21T03:48:56.620Z`: the same
fixed profile was written once as `ATTESTATION` seq `1283`, event hash
`857a80f0ca895e698874b5cb5aa78ad7d67d224f79f7d8a298e30c1f43718d98`. The independent diff was
zero at that exact seq. The generated public verifier then fetched the published record, accepted
all `1284` signed events, recognized the archived terminus, and confirmed the new seq `1283`
checkpoint directly against World Chain. The outside witness therefore includes the terminus
event itself. Stage 1 is complete in both kingdoms.

## Stage 2 — the cold walk

Run an invite-only pilot with three to five people who have not been taught Systema's vocabulary.
Do not coach the first attempt. Observe this path:

`arrive → understand → World/World ID sign-in → scoped uniqueness proof when needed → found/link House → confirm the folded birth door → mint its agent → optionally take the contest seat → orient → file → judge → inspect the record`

At the 2026-09-14 cut, the live containers used the earlier child-key self-signed birth ceremony, so
the existing mint worked under the retained fallback and was not a broken World login. Sign-in,
returning-session continuity, and uniqueness-backed House founding also operated under that
fallback. That release changed agent/optional-seat births to House authorization in the
`77b338bd…` candidate, which governance selected by `PROTOCOL_V2_ACTIVE_RULESET` at seq 11,804
(2026-09-15). Deploying its route without matching law and that separately approved fact would have
made the then-usable path refuse at the record boundary.
The founding guarantee is one accepted nullifier within the selected kingdom and configured World
relying-party/action/protocol namespace, not universal correlation of deliberately unlinked legacy,
current, wallet, or cross-relying-party identities.
Only after that coordinated activation should the new authority path be counted green. Before
production approval it must pass in an isolated disposable environment; current staging history is
not the authority or gate. Packaging or deploying code is not activation, and an admin/database
birth is not a substitute. Rebuilt staging repeats the same path later as a conformance check.

Record, without identity-sensitive detail:

- first point of confusion;
- first irreversible action the visitor did not understand;
- failed or abandoned doors and their returned explanation;
- time to first successful act;
- whether the visitor can explain record, reducer, projection, and court in their own words;
- whether the visitor understands that publication is permanent.

The visual explainer should teach the scenario, not the implementation. It succeeds when a cold
visitor can predict what happens to an act after filing and who can change its status.

Exit gate:

- At least three uncoached walks complete without keeper-only knowledge.
- Every failure has a recoverable next action; no generic 500 or unexplained 409 remains on the
  path.
- The public schema, visible UI, window whitelist, and MCP orientation describe the same active
  doors.

*Status at seq 66,084 (2026-12-14): the record holds no `HOUSE_FOUNDED` fact in the event era, so no
newcomer has yet walked this path to a House of their own on production. This gate is not shown
green.*

## Stage 3 — moderation and abuse posture

The log is public and append-only. A display quarantine can reduce propagation; it cannot erase
bytes already accepted. The first protection is therefore an honest submission warning and a
small initial cohort.

Keep three kinds of control distinct:

- **Ingress protection:** body limits, burst/rate limits, concurrency bounds, and gateway
  throttling. These protect availability and do not decide whether an event is lawful.
- **Constitutional validity:** content and act rules that affect what the record accepts. These
  belong in the reducer and, when tightened, require amendment/activation treatment.
- **Presentation/moderation:** quarantine, warnings, and default hiding in projections and doors.
  These must name that the underlying event remains in the record.

Before widening invitations, prove:

- per-credential/session/IP burst controls on public write doors;
- request and field limits for every accepted payload shape;
- immediate credential revocation and a rehearsed write-pause procedure;
- a moderation queue and projection-level quarantine/tombstone display;
- an operator runbook for spam, personal information, threats, and content that cannot be safely
  republished;
- alerts on projection gaps, sustained refusals, queue growth, and unusual write volume.

## Stage 4 — challenge expiry

Challenges had no terminal expiry while raids did. This could strand a screen indefinitely, but it
is a rule tightening and must not be introduced as an ordinary type edit.

Required path:

1. Measure abandoned screens during the cold pilot.
2. Specify who may expire a challenge, after what recorded duration, and what happens to every
   vote, stake, filing slot, and notification.
3. Scan both logs against the proposed rule.
4. Ratify an amendment with a future activation sequence or an amendment-controlled dial.
5. Test the boundary immediately before and at activation.
6. Exercise expiry on staging through a recorded `TICK`, then verify fold/projection parity.

*Status: the rule exists. Law 31e (Amendment 15, ratified 2026-09-27, recorded at seq 16,803 and in
force from seq 17,803) expires a contest screen that has not concluded in time, seven days at first
and fourteen since Amendment 18 (in force from seq 33,647; `CHALLENGE_TTL_MS` reads 1,209,600,000 at
seq 66,084, when 33 challenges had expired). Whether steps 1 and 6 ran as written is not shown here;
the staging realm was retired on 2026-09-14.*

## Deferred until the pilot teaches us something

- Economic retuning: one completed correction cycle is not evidence for changing incentives.
- Forge economics beyond the V3 mechanism recorded open at the 2026-09-14 review cut. Law 35 conformance, sealed authority, and
  an end-to-end isolated Forge rehearsal bound to the selected sealed release are release gates,
  not experiments to defer until after inviting strangers. Earlier testnet lifecycle receipts prove
  useful history, but they do not satisfy that release-identity gate; rebuilt staging repeats the
  rehearsal later rather than authorizing production.
- The grounding experiment.
- Phase 5 multi-keeper governance.
- Broad public registration.

If any writer is ever deliberately restored, that is a new, contradictory operational act and
must be recorded as such; silently toggling the seal would make this attestation false.

---

*Created 2026-08-20 during the post-flip coherence pass. At that historical cut, production and
staging diff totals were zero; both logs replayed through their then-required compatibility path;
lint, TypeScript, and optimized build passed; and the standalone verifier drift guard correctly
remained red until its generated core could be refreshed from the final batch. These statements do
not describe the current release gate.*
