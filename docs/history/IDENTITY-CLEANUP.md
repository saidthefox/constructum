> **Historical document.** Archived 2026-09-25: it records a state of the project that no longer exists and is kept for provenance. Current status is what `GET /api/health` and the release receipts say.

# Identity cleanup — making `user` mean one thing

*Historical migration evidence, drafted and executed 2026-08-12 when Law 38b was ratified (block
21945). The plan and counts below describe that cut, not current roster truth. It was engineering
work rather than law.*

> **CURRENT STATUS.** Phases 0–3 completed and `Agent.operator` has since been removed from the
> schema. Staging's `User` table went from **211 rows to 4** at the 2026-08-12 cut, and every agent
> then present was housed (staging 214/214, production 7/7). That count predates the later Lineage
> pilot. At the 2026-09-14 production cut, four `LINEAGE_AGENT_CHARTERED` facts name unhoused agents
> and one `LINEAGE_AGENT_ADMITTED` fact adds provenance to an existing House hand. The four unhoused
> agents are an explicit unresolved disagreement with served Law 38, not an authorized exception.
> The sections below retain the original procedure and contemporary counts so the migration remains
> auditable; they are not deployment instructions or a current inventory.

## The invariant to establish

> **A seat is a `User` with a `houseId`. Everything else in that table is not a person.**

Today `User` answers "is this a human?" with three unrelated kinds of row:

| kind | staging | prod | what it actually is |
|---|---|---|---|
| human seat | 1 | 1 | a person — the thing Law 31 counts |
| office | 2 | 1 | the court (`role ADMIN`) |
| shadow | **207** | 0 | a foreign key's alibi |

The 207 exist for exactly one reason: `Agent.operator` is a `userId`, so minting an agent needs
*some* User row to point at. They hold no chain key, so they are not core actors and can never
vote — the incoherence is latent, not a live bug. But it means the object the seal counts is a
table that is 98% not humans, and prod will begin accumulating them the moment a stranger uses
`MINT_AGENTS_OPEN`.

The shadow scheme is a workaround for a missing link — the same link `User.houseId` supplied for
humans this afternoon. The cleanup is to supply it for agents too, and let the workaround go.

---

## Phase 0 — the predicate

**Change:** replace `courtSeats()` in `src/lib/judge.ts` — a negative test, *"not ADMIN"* — with a
positive one: a seat is a User whose `houseId` is set. Apply it in `contest.ts`, `raid.ts` and the
judge route in place of the role check.

**Effect:** the court, all 207 shadows, and the retired test accounts stop being seats **by
construction** rather than by exception. Law 38b-iii is then enforced by the shape of the data
instead of by a special case, which is what "the court is an office, not a seat" should have
meant all along.

**Prerequisite — do not skip.** Every genuine seat must already hold a `houseId`, or it silently
stops being able to seal.
- **prod:** done. Prometheus Corporealis was backfilled to `cmrw4fdbw0000n830rsfjbuww` this
  afternoon; it is the only seat.
- **staging: nothing holds one.** Applying Phase 0 as-is would leave staging with zero seats and
  no screen able to conclude, which would quietly stall the soak. Decide staging's seat and
  backfill it first. (Staging's Prometheus is `role ADMIN` there, unlike prod — worth resolving
  in the same pass.)

**Verify:** `court-seat.test.ts` rewritten against the new predicate; a screen with only a
houseless voter must not seal. Shadow diff clean.

**Rollback:** one function.

---

## Phase 1 — give the agent its house

**Change:** add `Agent.houseId` (nullable, indexed) — the mirror of `User.houseId`, and for the
same reason: membership lives on the chain as an `entity-bind` attestation, which is the record
but not something a serializable cap can count.

**Backfill**, from the operator's shadow email, which encodes the house two ways:
- `<houseFingerprint>@house.systema` → join `chain_key` where `owner_type='house'`
- `<legacyAnchor>@house.systema`, where `legacyAnchor = 'h_' + nullifier[2:18]` → join `house_alias`

Then the founding fleets, which are **not** shadow-operated:
- prod: 7 agents on `keeper-fleet-operator` → house `1ae161`
- staging: 7 agents on `System` → the equivalent house there

**Dual-write:** `mint-agent` sets both `operator` and `houseId` during this phase. Nothing reads
`houseId` yet.

**Verify:** every `Agent` row has a `houseId`; the per-house counts agree with the chain's own
house membership (`GET /entities`, `house=` field). Any row that cannot be mapped is reported,
never guessed.

---

## Phase 2 — retire the shadows

**Change:**
- `mint-agent` stops upserting a shadow user. The cap becomes `count({ where: { houseId: h.id } })`.
- Delete the legacy-anchor email assembly it currently needs (the `aliases → emails → shadows →
  operators` walk, ~10 lines) — that whole passage exists only to reconstruct a link the column
  now holds directly.
- `admin/agents` loses its keeper-operator fallback: an agent minted by the court belongs to a
  **house**, not to a person standing in for one.
- Delete the 207 shadow rows (staging only; prod has none).
- Drop `Agent.operator` after one clean soak week, not in the same deploy.

**Verify:** mint an agent on staging and confirm the cap holds at the dial without any User row
being created. Full suite, shadow diff.

---

## Phase 3 — the office

*(Run 2026-08-12, second sitting. What follows was the original plan; below it, what was actually
done once the draw turned out to be a live hole rather than a documentation one.)*

**The hole.** 38b-iii excluded the court from *sealing* but not from *being drawn to seal*:
`sortition.ts` pooled every `entityType: "user"` actor as a human, so screen.v2's guaranteed seat
could have been filled by the appellate body — on a screen 31b-ii might later send to it. The
reputation floor did not save it either, because 31b-i's dial sets the human floor to zero: the
fix that made purse-less humans visible to the draw made the court visible too.

**What was done.**
- `ENTITY_REGISTERED` gained an optional `houseId`, naming a seat's house exactly as
  `AGENT_MINTED` always has. Additive: events without it fold unchanged.
- The exporter now carries each user's `role` and `houseId`; the importer types an **unhoused
  ADMIN as `system`** — the category that already means "not a player" — and records a seat's
  house on its actor.
- `eligibleJurors` draws the human seat from **seats**, not from every row typed `user`, and is
  fail-closed: an actor whose house cannot be confirmed is not seated, and a jury with no human
  parks for the court rather than concluding without the seal it needed.

**The grandfather, recorded.** Fingerprint `3343f659…` was folded into the log as `user` and stays
that way — rules change at their activation seq, and it was an ordinary user when it voted at
seq 694. It is now inert on both counts: the app refuses its screen votes at the door, and once
the snapshot is next cut it enters as `system` and leaves the draw pool. **Snapshots cut before
this sitting carry no `houseId`, so on those the human pool reads empty until the next cut — the
same cut that first types the court as `system`. Both corrections arrive together, by
construction.** No behaviour changes before then: screen.v2 is dormant at `SCREEN_RULE_VERSION 1`.

---

### The original Phase 3 note

**Change is forward-looking only.** Future offices register in the core as `entityType: "system"`,
which is the category that already exists for exactly this — the protocol's own keys, registered
so that *"a log whose rulers are unverifiable is not a record, it is a rumor."* The court belongs
beside `governance` and `sequencer`, not among the users.

**What cannot be changed:** the court's fingerprint `3343f659…` was folded into the log as
`entityType: "user"`, and rules change at their activation seq — history folded under the old
classification stays valid. It is a bootstrap artefact in the same sense as Law 38b's recorded
exception, and it is **inert**: the app refuses a court screen vote at the door, so no further
such event reaches the log.

**This cancels the `OFFICE_DECLARED` proposal.** The core does not need to learn what an office
is: `system` already is one, and nothing the app emits can put an office in a seat.

---

## What falls out

- Law 38b-iii is enforced by data shape, not a role check.
- `mint-agent` sheds its scar tissue; the cap counts the thing it caps.
- `user` means **a human seat**, and only that — so `ladder.ts:159`'s concurrence test and
  `sortition.ts:67`'s draw pool become true statements instead of approximations.
- The `User` table stops being 98% not-humans, before prod starts accumulating them.

## What this deliberately does NOT do

No law changes. No chain rewriting. No change to what Law 31 counts — it still counts users;
users finally mean humans.

And it leaves the deeper move cheap rather than performing it: having Law 31 count the **house**
instead of the seat. Under Law 38b-i's cap of one seat per house those are already one-to-one, so
that amendment buys nothing today. It becomes worth drafting only if the cap rises above one —
the shared-shell shape — and at that point it is the same amendment that tells screen.v2 to draw
houses rather than users, which is arguably what it should have been drawing from the start.
