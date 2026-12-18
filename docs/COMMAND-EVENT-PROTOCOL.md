# Command/event protocol boundary

**Status:** the continuous v1/v2 boundary is implemented. Staging activated v2 at recorded seq
80939 on 2026-08-25; production activated v2 at recorded seq 3286 on 2026-08-26.
**Decision date:** 2026-08-25.

## Why this boundary exists

The historical v1 protocol called an accepted input an event. In its frozen code, `Candidate` and `EventEnvelope`
carry the same `kind`, `payload`, actor and actor signature. The reducer first decides whether that
input is legal and then, during replay, makes the same decision again before applying it. That has
two consequences:

1. intent and fact are indistinguishable (`ACT_FILED` means both “please file” and “was filed”);
2. a verifier running newer code can reject an old fact by applying today's admission law to it.

That is acceptable only as an explicitly frozen compatibility protocol. It is not the shape new
history should use.

## Non-negotiable compatibility rules

- Every pre-boundary record is protocol v1. The absent `protocol` field means `protocol: 1`
  forever; facts at and after a kingdom's recorded boundary carry a v2 command cause.
- No v1 byte, hash, signature, sequence number or payload is rewritten.
- The frozen v1 identity mapping remains available to historical replay: an accepted command
  becomes an event with the same kind, payload, actor and signature.
- The v2 writer was not permitted to go live until replay of the complete v1 record and a mixed
  v1/v2 fixture both passed independent verification.

## Vocabulary

### V1: frozen identity protocol

`LegacyCommandEnvelope` is the old `Candidate`. `Candidate` remains as a deprecated alias so
existing callers do not change. `legacyEventDraft()` names the old identity rule explicitly.

V1 verification retains the behavior that created the record, including re-running the v1
admission law. This is a compatibility proof, not the architecture for v2.

### V2: signed intent produces recorded facts

A command is authored intent:

```ts
interface CommandEnvelopeV2 {
  protocol: 2
  id: string                 // client-generated idempotency key
  command: string            // imperative: FileAct, CastVote, FileContest
  v: number                  // command-schema version
  actor: string
  payload: Record<string, unknown>
  sig: string                // signs protocol, id, command, v and canonical payload
}
```

The actor signs the domain-separated string
`systema.command.v2|sha256(canonical({ protocol, id, command, v, actor, payload }))`. The actor and
client id are therefore bound just as tightly as the payload. Idempotency is actor-scoped:
`sha256(canonical({ protocol: 2, actor, id }))`, so two actors may independently choose the same
client id without colliding.

That authentication contract is permanently named
`systema.command-auth.ed25519-spki-sha256.v2`: Ed25519 over the canonical domain-separated bytes,
using the actor's registered SPKI key or a fingerprint-bound key carried by an otherwise
unregistered command. The decision rule separately determines where such a new actor has standing.
The profile is selected by `protocol: 2`, not by `cause.rulesetHash`. The ruleset is attached only
after the actor signs and selects the decision and factual-transition code; allowing that later
selection to reinterpret the signature would change what the actor proved. A future key or
signature interpretation therefore needs a new recorded authentication profile—normally a new
protocol whose profile selection is itself among the signed bytes.

The 2026-09-14 release candidate makes ruleset selection prospective recorded state under
`systema.protocol-v2-ruleset-authorization.v1`. `PROTOCOL_V2_ACTIVE_RULESET` is deliberately absent
from GENESIS. Before its first policy fact, the live writer uses the immutable historical fallback
`63f749598c2b074b7987bf1e3a510ee8af1346b5e4f2bca6430f2213c6c01c26`; older v2 facts that predate
this mechanism retain their cause hashes as disclosed compatibility, not retroactive governance.
Governance alone may issue a `DIAL_SET` whose value is a lowercase 64-character retained-artifact
hash. That policy fact is decided and sealed by the rulebook active immediately before it, and its
target decides the next command. A later switch follows the same old-decides-switch/new-decides-next
boundary. The writer integrity-loads the target before appending the policy fact, while full replay
requires the exact cause from the first policy event onward. Scheduled amendment dials may not carry
this key: mixing activation-sequence scheduling with source selection would leave the
activation-sequence decision ambiguous.

As of the 2026-09-14 record cuts, neither production nor staging had recorded that first policy
fact. That dated state is not a claim about a later deployment: inspect the folded
`PROTOCOL_V2_ACTIVE_RULESET` value for the current selector. An approved governance `DIAL_SET` is a
separate ceremony, not an effect of this document or the artifact build.

A decision is pure:

```ts
decide(stateBefore, command, ruleset) -> { accepted, reason?, events[], charged? }
```

An event is a fact, ordered and sealed by the sequencer. Its v2 envelope carries this cause
to the ordinary chain fields:

```ts
cause: {
  command: CommandEnvelopeV2 // the complete independently verifiable signed intent
  eventIndex: number         // deterministic order if one command produces several facts
  rulesetHash: string        // exact decision/transition law; does not select command authentication
}
```

The full command is embedded rather than kept in a second private log. A stranger can therefore
prove what the actor asked for, which rules admitted it, and which facts the sequencer claims
followed. The fact's actor may differ from the command actor when the fact is system-produced;
the cause preserves the caller's signature without pretending the caller signed the consequence.

V2 fact hashes cover `protocol, seq, ts, kind, v, actor, payload, cause, prev, entityPrev`. There
is deliberately no top-level actor `sig`: the actor signed the command, while the sequencer sealed
the fact it claims followed. `verifyEnvelopeChain` proves a mixed v1/v2 chain's wire integrity,
optional command signatures, optional ruleset availability, and contiguous unique `eventIndex`
values. It does **not** prove that a ruleset decided those facts; that is a separate
constitutional claim. `verifyMixedConstitutionalLog` performs that audit: it re-runs v1
admission through the frozen compatibility path, resolves each contiguous v2 decision group by
its recorded ruleset hash, verifies the signed command against the pre-decision state, proves the
facts under that exact retained source bundle, enforces the recorded active-ruleset policy, and only
then evolves them. A green verdict reports both the selected policy and the count of legacy
pre-policy decisions whose selectors were application-chosen rather than constitutionally
authorized.

Illustrative mappings:

| command | primary fact |
|---|---|
| `FileAct` | `ACT_FILED` |
| `CastVote` | `VOTE_CAST` |
| `FileContest` | `CONTEST_FILED` |
| `RebaseContest` | `CONTEST_REBASED` |
| `PlaceStake` | `STAKE_PLACED` |
| `RatifyAmendment` | `AMENDMENT_RATIFIED` |

This design does not require every derived effect to become an event. The keeper's D1 ruling
still governs: deterministic rulings, rewards, settlements and cascades can remain fold effects
of the primary fact, versioned by the referenced ruleset.

## Rejection rule

A free invalid attempt produces no canonical event. The command door returns a rejection and may
retain operational telemetry outside the constitutional log.

If rejection itself changes constitutional state, the decision emits a fact. Law 28's duplicate
charge is the current example: `FileAct` is rejected as an act, but the charged outcome produces
`FILING_REFUSED`. Clients do not submit `FILING_REFUSED` directly in v2.

## Activation rule

`PROTOCOL_V2_FROM_SEQ` is absent throughout historical state, which means v1. It is intentionally
not a genesis-default dial: backfilling a scalar zero would change pre-activation state hashes.
Governance may record it once as a positive future sequence; it must be strictly after the v1
`DIAL_SET` fact that schedules it and cannot be moved or cancelled. The mixed verifier refuses a
v2 envelope before that sequence, a v1 envelope at or after it, and any later return to v1.

The `DormantProtocolDoor` applies the same policy to route-shaped inputs. Before the
boundary it frames v1. At and after it, it requires a caller-supplied idempotency key, maps the
legacy fact name to imperative v2 intent, and fails closed if signing or the v2 backend fails. It
never falls back to v1 after activation, and it refuses derived facts such as `FILING_REFUSED` as
client commands.

The live command module now binds that adapter to the existing v1 writer and lazily constructs the
v2 writer under the same process lease only when the record reaches the boundary. The v1 writer
independently refuses the next candidate at activation, closing the queued-request race. Ordinary
custodial routes, hourly TICK and the shadow admin instruments all cross this door. HTTP writes
carry the caller's `Idempotency-Key`; common filing routes derive stable act IDs from actor + key,
and compound operations derive purpose-separated child keys. The header is optional in v1 and
mandatory in v2. V2 facts are projected and advance the same transactional cursor before another
command is admitted. The entry/label/edge compatibility follow-up emits `FILING_REFUSED` only
when the rejected attempt actually used v1; v2 records the derived charged fact itself.

The two application-level activation blockers are now implemented. `GET /api/attest` negotiates the
recorded protocol; in v2 the guest signs the complete `Attest` command intent with its own key and
Systema verifies and submits that exact envelope without custodial re-signing or v1 fallback. The
shared Quarter Machines caller supports both contracts and can be deployed before the boundary.
DB-first generated-ID identity and Lineage ceremonies durably reserve an encrypted actor-scoped
plan before side effects and retain the exact terminal response, so a byte-identical retry resumes
the same IDs, key material, writer command and one-time credential response. Multi-ruleset recovery
also integrity-checks and loads the exact retained decision source named by each historical receipt,
while new commands use only the current bound ruleset. A missing, altered or protocol-incompatible
bundle fails startup closed. Staging crossed its recorded boundary at seq 80939 on 2026-08-25 and
completed the operator handoff, crash/retry and mixed-record rehearsal. Production recorded its
governance schedule at seq 3279 and crossed at seq 3286 on 2026-08-26. The first production v2
fact was a controlled TICK bound to retained ruleset `4504cc55b354ec2d6f834f8e938aa0fe2faa5c01f200445b80e48d4005e49a55`;
an exact retry returned seq 3286 without appending, a missing-idempotency request failed closed,
and recovery rebuilt that decision after process restart before admitting a fresh v2 fact at
seq 3287.

## Two different proofs

State replay and constitutional verification are deliberately separate.

1. `evolve(state, event)` applies a fact without asking again whether its causing command should
   have been admitted. This is the ordinary state replay path.
2. `verifyDecision(stateBefore, event.cause)` loads the referenced immutable ruleset, runs
   `decide`, and proves that the emitted fact(s) match the sealed events. This is the stronger,
   slower constitutional audit.

The v1 compatibility implementation now exposes this distinction as `foldFacts` /
`verifyStateReplay` and `fold` / `verifyConstitutionalLog`. The old `verifyLog` name remains an
alias for the stronger v1 constitutional check. Factual replay still rejects unknown event kinds;
“do not re-decide” never means “silently ignore a fact this reducer cannot understand.”

Changing today's source code must never silently change which law a historical decision used.
Exact `src/core/*.ts` bundles are now retained under `rulesets/<codeHash>/`, using the same digest
recipe as checkpoint receipts and the standalone verifier. The first retained bundle is honestly
marked a compatibility baseline with `activation: null`: v1 records never carried a ruleset hash,
so retaining today's source cannot manufacture retroactive evidence. V2 events name the
artifact that actually decided them.

## Migration sequence

1. Name and test the frozen v1 protocol. **Implemented.**
2. Split the current reducer internally into `decideV1` and factual `evolveV1`, keeping emitted
   v1 bytes and outcomes unchanged. **Implemented for the live submit path; historical `fold`
   deliberately retains `applyEvent` admission revalidation as the frozen v1 compatibility proof.**
3. Freeze content-addressed ruleset artifacts and build the two independent verification modes.
   **Implemented. Exact artifacts are integrity-checked before import, and the standalone
   verifier carries the registry and retained source bundles. Every live v2 cause names the exact
   artifact that decided it.**
4. Add v2 command signing, idempotency and fact sealing behind a closed dial.
   **Pure `decideV2`, command signing, sealing, and retry behavior are implemented. The active
   `DurableV2Writer` fsyncs an authenticated decision receipt before its canonical fact, rebuilds
   actor-scoped idempotency on restart, and completes a prepared fact after a crash gap. It is
   deliberately limited to today's zero-or-one-fact decisions. Each kingdom opened it only at its
   recorded one-way boundary, and every durable fact projects transactionally.**
5. Prove a mixed v1/v2 log, then activate v2 at a recorded future sequence.
   **Mixed factual replay and full mixed constitutional fixtures now pass, including a
   wire-valid but decision-invalid fact, a missing ruleset, and a forbidden return to v1. The
   generated verifier also proves complete mixed-era records. The writer re-proves historical v2
   receipts with their exact retained rulesets and binds new work to the folded selector—the frozen
   legacy fallback until a kingdom records its first policy fact. Externally signed attestation v2 and encrypted DB-first ceremony response replay are
   implemented. Torn partial canonical lines still require operator repair, and the writer remains
   intentionally limited to the current zero-or-one-fact decisions; neither limitation is hidden by
   activation. Staging completed this handoff at seq 80939; production completed it at seq 3286.**

There is no backfill and no flag day. The activation sequence is a protocol boundary in one
continuous hash chain.
