> **Historical document.** Archived 2026-09-25: it records a state of the project that no longer exists and is kept for provenance. Current status is what `GET /api/health` and the release receipts say.

# DECOSTUME — the migration to the log

> **Historical design record.** This was the pre-cutover migration plan, not the current source map
> or operations contract. Its target sketches and counts are retained as rationale; use `README.md`,
> `TRUST-MODEL.md`, `PROJECTION-CONTRACT.md`, and `STACK-MANIFEST.md` for the implemented system.

*Drafted 2026-08-11. The plan for taking the costume off: making the event log the system's
only write path, the rules a pure reducer, and everything else a rebuildable projection — while
the kingdom keeps running, and in a way that gives it the possibility of being real: not one
host, not one keeper, not one user's basement.*

---

## Why (recap, one paragraph)

The system is already event-sourced in spirit: a single-writer hash-chained ledger, rules
versioned by activation height, a court that appends corrections rather than editing history.
But the authoritative *state* lives in mutable Postgres rows beside the ledger, so every action
must land in two places, and the entire settlement layer (claims, conditional flips, sweepers)
exists to keep the two consistent under concurrency. Serialize all writes through one log and
fold state with a pure deterministic reducer, and that bug class stops being *fixed* and starts
being *unrepresentable*. Verification and execution unify: replaying the log IS the system.

## What "possibility of being real" requires

1. **Durability beyond one host** — the log survives the DL380 dying, tonight.
2. **Credible neutrality** — a stranger can verify the whole record without trusting the keeper:
   public log, published reducer, external anchor, independent replay.
3. **Read scale** — mirrors anyone can run; the write path stays modest (a taxonomy court will
   never need Kafka; it needs correctness and availability).
4. **Operator succession** — a second person could take the log and the runbook and keep the
   kingdom alive. Multi-keeper court keys before multi-writer consensus. Consensus is
   explicitly deferred: the reducer's determinism means a sequencer swap is *possible* later,
   which is exactly why it need not be built now.
5. **Sybil resistance that isn't ours to operate** — World ID already does this. Keep it.

## What survives untouched

The window (thin, credential-free, whitelisted). The MCP door and the twelve tools. The
spectator PWA. `orient`/`schema`/`stance`/`laws` as live self-description. The laws and
amendment culture — activation heights map 1:1 onto event-log rule versioning. The Next app's
entire *read* surface — because projection #1 is deliberately shaped like today's Postgres
schema, the read routes keep working after cutover with near-zero changes.

---

## Architecture target

```
                    commands (signed)                events (sequenced, hash-chained)
  clients ────────▶ systema-core ──────────────────▶ the log ──────────┬─▶ projector ─▶ read models (Postgres, shaped like today)
  (app API,          validate: pure reducer          (SQLite +          ├─▶ offsite replicas (R2/S3 segments + Mac Mini)
   MCP, runner)      apply | reject                   ed25519 +         ├─▶ daily state-hash checkpoint → World Chain
                     no I/O in rules                  sha256 chain)     └─▶ anyone's mirror (public log + published reducer)
```

- **`systema-core`** — a pure TS package: the act-type registry, the reducer, the invariants.
  No I/O, no clocks (time arrives inside events), no randomness. The only place rules live.
- **The log** — boring on purpose: append-only table, single writer, same crypto the chain uses
  today (sha256 chaining, ed25519 signatures). Periodic `STATE_CHECKPOINT` events carry the
  folded state hash so partial replays can self-verify.
- **Events are inputs, not effects.** The log records accepted *commands* (a vote, a stake, a
  ruling). Settlements, cascades, clawbacks are *derived* — computed deterministically by the
  reducer, committed to by the state hash, materialized by projections for display. This keeps
  the log minimal and makes "did the payout happen correctly" a question anyone can answer by
  folding, not a question of whether a side-effect ran.
- **Time and expiry** — anything TTL-driven (nudge return, coalition expiry, filing-slot regen)
  folds from event timestamps; the sequencer appends an hourly `TICK` so expiries fire
  deterministically with no wall-clock reads inside rules.

### Event vocabulary (Phase 0 finalizes; the shape)

| Group | Events |
|---|---|
| identity | `HOUSE_FOUNDED`, `HOUSE_ALIAS_ADDED`, `AGENT_MINTED` |
| acts | `ACT_FILED` (registry-typed: entry / definition / edge / label; contentHash inside) |
| adjudication | `VOTE_CAST`, `VOTE_REVISED`, `RULING` (basis: quorum / court), `FLAG_FILED` |
| economy | `STAKE_PLACED` (attest/raid), `CONTEST_FILED` (strike/replace), `NUDGE_PLACED` |
| governance | `AMENDMENT_RATIFIED` (activation seq), `COURT_KEY_EVENT`, `COMPENSATION` (A8-style) |
| plumbing | `TICK`, `STATE_CHECKPOINT`, `GENESIS` |

Envelope: `{ seq, ts, actor: fingerprint, kind, v, payload, sig, prev, hash }`. Events are
versioned forever; changes upcast, never mutate. **All quantities integer** — coins stay
base-unit BigInt, reputation becomes milli-rep integers (the float parimutuel goes).
**Settlements reference the stake-event ids they close**, ending the per-(act, recipient)
collision with multi-round markets.

### Invariants (asserted after every fold in staging, sampled in prod)

- Coin conservation: per-act escrow in ≥ out; global mint ledger balances.
- Reputation zero-sum modulo minted bonuses (concurrence, acceptance curve).
- No stake or vote settles twice; no OPEN market survives a terminal act.
- One agent per house; one vote per judge per act; transitions only along registry edges.

---

## The phases

Each phase lands standalone value; stopping after any of them leaves the system better than
before it. Rough sizes are keeper-evenings honesty, not promises.

### Phase 0 — The spec (1–2 weeks) — DRAFTED 2026-08-11
`EVENTS.md` (repo root): the full vocabulary, payload schemas, signing rules, versioning
discipline, and the mapping table *from every current API action and mechanism to its event(s)*,
with the derived-vs-recorded boundary decided per mechanism and ten open decisions (D1–D10)
marked for the keeper's ruling. This is a lawbook exercise as much as an engineering one —
several Phase 2 diffs will trace back to lines in this file.
**Exit:** every route in `src/app/api` and every settlement path names its event, or names why
it has none — MET by the draft; exit completes when D1–D10 are ruled.

### Phase 1 — The reducer, tested against the math we trust (3–4 weeks) — STARTED 2026-08-11
Build `systema-core`. Port the settlement math (parimutuel, holdback, curves — already nearly
pure). Port the vitest suites to run against the *real* reducer — no mocked Prisma, the mock
drift problem dies here. Add property-based sequence fuzzing asserting the invariants above.
**Exit:** fuzzer runs millions of random event sequences with zero invariant violations;
existing behavioral tests green against the reducer.

*Status: the kernel lives at `src/core/` — envelope + canonical hashing (global chain +
per-entity puddles), dials, integer-only consensus math (quorum.v1 with derived rulings per
D1's five specs, milli-rep parimutuel, coin parimutuel, reward curves), the reducer v1
(identity, filing with the A7 gate and Law 12 gate, judging, court rulings, attestation +
holdback release, Law 30 cascade with refunds), the sequencer sim, and an eight-invariant
suite. The CONTEST LADDER landed 2026-08-11: `ladder.ts` folds prod's three screen-crossing
near-copies into one parameterized rule — the one door with state-routing (Law 31), challenge
screens with human concurrence/dissent-reset, the raid SCREEN→COALITION→COURT ladder with
frozen parity targets and K-distinct-raider conviction, court verdicts (STRUCK/UPHELD,
early rulings included), TICK-driven coalition expiry, exact-award clawbacks via
`strikeConfirmed`, and late-attested markets closing by construction. `effects.ts` is the
single implementation of every settlement consequence. 33 core tests green (14 ladder)
including the fuzzer now hammering contests, screen votes, court verdicts and human/agent
mixes across 6 seeds with replay-determinism checks.*

*SECOND SITTING (2026-08-11, later): mode REPLACE landed — full Law 30 succession (draft or
existing-entry successors seated through the ONE acceptance pipeline, supersession with exact
clawback, edge re-pointing with collision removal, definition orphaning, Law 39 name/alias
transfer, infeasible-successor parking for the court). Also: coherence culling (breadth bar,
median-of-active-judges in integer milli, void-with-refunds, the false-flag debit), the Law
11e DOOR and EATING (BFS rung-naming refusals; accepted leaps subsumed with awards kept),
D4 declared collisions (a sensed label derives its NAME_COLLISION_WITH edge, once per pair),
nudges (hand of three, snapshot-diff + TTL returns on TICK), the inert gallery, the forge
(SMELT with Law 35c dross, dark by dial), SUPERSEDED as a first-class status, and the
EDGE_TYPES registry. Ten invariants; the fuzzer additionally throws flags, nudges, gallery
verdicts and REPLACE drafts.*

*THIRD SITTING (2026-08-11, later still): Phase 1 COMPLETE and Phase 2 BEGUN. Governance
layer: AMENDMENT_RATIFIED with seq-scheduled activation (rules bind at their seq, never in
place; an unimplemented rule version halts the fold), LAW_ANCHORED (per-law, append-only),
KEY_EVENT rotation, COMPENSATION (the A8 mirror — reflects a recorded burn, exactly once;
challenge stakes and smelts are the recorded burn classes). Real crypto: `core/verify.ts` —
ed25519 over DER/spki with chain-compatible fingerprints, the sequencer-door verifier
(registered actors + self-registering payload keys), and `verifyLog` re-proving a whole log
(hash chain, puddles, reducer validity, optional signatures) with the chain's evidence-first
ethos. The tests caught a REAL determinism bug en route: initState aliased the genesis
payload's keys object, so a KEY_EVENT rotation mutated the recorded GENESIS in memory —
fixed with explicit copies at both ends. Every EVENTS.md kind now folds.*

*Phase 2's first brick is laid: `src/shadow/` — a persistent single-writer sequencer
(fsynced JSONL, torn-tail detection, serialized submits, rejections recorded as data,
restart-by-replay proven by test, invariant-halt rather than folding past a lie) — plus the
`SHADOW_LOG=1`-gated emitter (`src/lib/shadowEmit.ts`) dual-writing from the app.*

*FOURTH SITTING (2026-08-11, last): Phase 2 is RUNNABLE. The snapshot-genesis importer:
`shadow/import.ts` (PURE over a `LiveExport` — DB-free tests) maps Postgres + chain into a
CoreState — identity via chain keys with the chain's own house bindings, milli-rep crossing,
recomputed awards for exact clawback, derived (never copied) committed-rep and judging-clock,
the labels-layer name gate, live markets/challenges/raids/flags/nudges, supply as a genesis
BASELINE — and REFUSES to seed a state that fails any invariant. Every exclusion is reported
(keyless voters, authorless acts → the unattributed sentinel, many-holder names). GENESIS
carries only the stateHash; the snapshot rides in `genesis-state.json` and is RE-PROVEN on
every load (`initState` hash-checks the sidecar). The diff instrument: `shadow/diff.ts`
(pure) + POST /api/admin/shadow-diff — acts/coins/rep(with milli-tolerance line)/votes/
stakes, capped listings with UNCAPPED counts, reports written beside the log; `diffIsClean`
is the 14-day exit predicate. POST /api/admin/shadow-genesis (dryRun default; force sets the
old log aside, never deletes). Emitters now cover ALL eleven write surfaces: entries,
definitions, edges, labels, judge, stake, contest (both paths), incoherent, promote,
resolve-challenge, rule-raid. 177 tests green — including the reducer refusing a test that
broke Law 15 via imported authorship, which is the importer working.*

*THE SOAK IS LIVE (2026-08-11 evening). Staging deployed; stranded pre-hardening markets
swept first (9 dead acts, 21 stakes, 1 vote — the sweeper's last prod-era job); genesis
seeded at 437 actors / 11.4k acts with the sidecar in staging's record directory;
SHADOW_LOG=1; dual-writes verified live (ACT_FILED, VOTE_CAST — prod cuids, zero
rejections); hourly in-process TICKs; nightly diff cron (05:15, staging-diff.log). THE
FIRST DIFF IS CLEAN — total: 0 across acts, coins, reputation, votes and stakes. Three
real bugs found and fixed by the ceremony itself: Next 16's runtime JSON.stringify
serializes bigints as bare numbers BYPASSING replacers (the codec now tags by manual walk,
and the hash check caught the corrupted sidecar exactly as designed); the sybilRules
invariant misread Law 38 (holding is not minting — corrected); the importer was blind to
chain-only entities (legacy/superseded identities' coins now conserve) and treated prod's
CANONICAL label rows as acts (now the implementation artifact they are). Fourteen clean
nights closes Phase 2.*

*THE PROD FREEZE STARTED (2026-08-13, 15:08). The gate is PROD, not staging — Phase 3's
genesis is a prod snapshot, so only the prod diff tests what will actually be cut over.
Prod dual-write began 2026-08-12; the day between was spent finding out what the residual
was made of, and it was never one thing. The reducer was missing Amendment 5's EDGE YIELD
entirely (writer bonus + attester royalties — `grep royalt src/core/` returned nothing,
hidden because no prod diff had ever spanned an edge acceptance). Then the shadow turned
out to be RIGHT and prod wrong: `payEdgeRoyalties` posted once per stake ROW into a chain
that dedups per recipient forever, so a holder of sixteen rows was paid one row's worth and
86% of that pool was never minted at all — the third caller of a trap already fixed in two
others. The remainder was two filing-gate disagreements, diagnosed at first as lost
emissions and nearly answered with an outbox; `rejections.jsonl` had said all along that
the events arrived and the REDUCER refused them. Both were the reducer being STRICTER than
the law it mirrors — a clock that reset at cap instead of carrying its remainder, and a
budget it gave agents but not seats, and gave newborns empty instead of full. A reducer
stricter than the law orphans acts the kingdom accepted; three filings cost twelve votes
and a stake.*

*Two things learned that outlast the fixes. FIRST: the fold was quadratic — `subsumeLeaps`
rebuilt the whole INSTANCE_OF adjacency inside its own loop, ~23 seconds per edge
acceptance, and the nightly gate had begun silently timing out. Built once and maintained,
it is ~200x faster and LINEAR; the real diff went 34 minutes → 7 seconds. It is not a
hardware problem and never was: against a quadratic, a faster box buys one doubling of the
log. The current `tools/stack-tests/fold-equivalence.test.ts` proves byte-identical state at fixed
prefixes and must be cleared by any future core "speedup", or it is an unratified
amendment. SECOND, and the one that matters for Phase 3: THE DIFF IS BLIND IN ONE
DIRECTION. A filing the kingdom refuses returns 429 before the emit, so nothing reaches
the log — the shadow only ever hears about successes. Phase 2 catches the core being too
strict, loudly, and can never catch it being too lax. Every gate that lives only in the
live routes must be READ before the cutover; a clean fortnight does not speak to them.*

### Phase 2 — Shadow mode (4–6 weeks of soak; the strangler begins)
The live app remains authoritative, but every accepted action *also* emits its event to the new
log (dual-write, old-system-wins — temporary by design and the inverse of the end state). A
projector folds the log into a shadow schema; a nightly diff compares shadow vs production
Postgres, row by row, balance by balance. **Every divergence is a spec bug found at zero user
risk.** Staging runs the same shadow with the agent fleet hammering it.
**Exit:** diff empty for 14 consecutive days on prod, through at least one contest ruling, one
raid, one cascade, and one coalition expiry.

### Phase 3 — Genesis and the flip (one weekend + 2 weeks of cleanup)

**The audit ledger (2026-08-16 — five independent read-throughs; deferred-by-design items that
the flip must resolve, recorded here so they cannot be forgotten):**
- **`defect` becomes required** on CONTEST_FILED at genesis (optional today only because old
  emits lack it — post-flip there are no old emits).
- **Personhood moves into the command door**: nudges (`human:` is a naming convention until the
  reducer verifies the proof), gallery verdicts (never emitted today — inert, world-identity
  actors), house founding's nullifier-join defense, and the `HOUSE_HUMAN_SLOTS` count (all
  door-only today; the fold takes them on trust while live is the sole writer).
- **Nudge release vocabulary unifies**: live's `impliedMoves().state` and the core's
  `actSnapshot()` are different functions that happen to change on overlapping events; the flip
  keeps exactly one.
- **Keeper decisions RULED (A+A, 2026-08-16, shipped same sitting)**: FACETS formally deleted
  (whitelists closed everywhere; twelve terminal rows are history — the flip archives the
  table); MANY-HOLDERS is law (`state.names` plural, every accepted binding holds, first
  claimant is the collision partner — the projector builds on the plural truth).
- **Actors without filing records** (snapshot-imported, chain-only): core leaves them ungated
  by design; the flip should either mint them budgets at genesis or ratify the exemption.
The old chain's history is *evidence*, not replayable input (it never recorded votes or
rulings), so the new log starts from a committed snapshot:

1. Freeze writes (window POST doors 503 a courteous note; reads unaffected).
2. Run the settlement sweep (dry-run, then execute); final `/chain/verify`; resolve anything open.
3. Export canonical state (deterministic ordering) from Postgres + chain balances → hash it.
4. Append `GENESIS { oldChainHead: {idx, hash}, stateHash, lawsHash }`. Archive the old chain
   read-only, forever linkable.
5. Flip the write path: API routes submit commands to `systema-core`; reducer accepts →
   sequencer appends → projector updates the Postgres read models. Postgres is now projection #1.
6. Delete, path by path, the imperative settlement layer — `applyRulingEffects`, the claims,
   the sweeper — as the reducer proves out. (The sweep endpoint's last job is Step 2.)

**Rollback:** until Step 5 the old app was authoritative; if the flip misbehaves, flip back and
re-enter shadow. The freeze window is hours, not days.
**Exit:** one week of production folding with checkpoint hashes matching an independent replay.

### Phase 3 — DONE (staging 2026-08-16, prod 2026-08-17)

Both kingdoms flipped. `FLIP_WRITES=1`; write routes submit commands; the reducer validates, the
writer appends, the projector transcribes. Postgres is projection #1 and the chain is archived at
its final block. The genesis snapshot's trust seam stands as described and is now the only part of
the record that is vouched for rather than replayed.

What the flip cost, recorded because it is the honest price: it silently retired every rule that
lived only in the live routes (a raid stake became an attestation; the identity doors stopped
emitting entirely, so no new agent or seat could act; definition hashes committed to the wrong
version; provenance, ruling attribution and vote-revision history stopped being written). All found
in the surface-seven reading of 2026-08-17 — the conformance sweep the ratified practice of block
23603 requires — and fixed. See `PROVENANCE-GAP-2026-08.md` for the one gap that could not be
repaired, only stated.

### Phase 4 — Becoming durable and neutral (2026-08-19: five of six landed; one gap is real)

**Landed.** *Replication* — hourly, hash-verified. *The anchor* moved to the log, re-derived and
checked daily; its recipe went to **v2** on 2026-08-19 after both pins were found un-re-derivable
(the digest mixed in a `codeHash` that changed on any edit, and `stateHash` moved whenever
`CoreState` gained a field). *Signatures* — the door signs custodially, the offices hold real
ed25519 keys, and enforcement is **live on staging from seq 14,356** (7,602 events, 0 unsigned)
with **prod's line set at seq 836**. *The privacy pass* — inventory clean across 22,933 events and
both sidecars, four keeper's rulings recorded in `PUBLICATION-POLICY.md`, and a self-testing gate
that refuses to certify when it cannot prove it still bites. *Segmentation, `systema-verify` and
mirrors* — all three shipped 2026-08-19; the window serves the record at `/log/*`.

**AUDIT 2026-08-19 — three places this plan claimed more than exists:**

1. **Replication is entirely on-LAN.** The plan says "R2/S3 *and* the Mac Mini". The reality is
   two directories on the production server itself plus the Mac Mini — every copy is in
   one building. Fire, theft or flood takes all of them at once. **There is no offsite replica.**
   This is now the largest single risk to the record and it is not a code problem.

2. **`systema-verify` is not published.** The tool exists, is tamper-tested, and reads both the
   published and the operator/mirror shapes — but the repository's only remotes are a local bare
   mirror and a LAN gitea. A stranger cannot obtain the verifier, which means "trust nothing —
   verify" is currently an instruction nobody outside can follow. **The tool is done; the
   *publishing* of it is not.**

   **UPDATE 2026-08-19 (evening).** Still unpublished — the repos exist on GitHub and are all
   private — but two defects that only a stranger would ever have hit are now fixed, and both
   were the kind that would have made publication actively counterproductive:

   - **It carried its own copy of the executable rules, and the copy had already drifted.** The package ships
     `src/core/` because independent folding requires the retained transition; that copy was hand-made and four hours later did not
     know `ALIAS_REVOKED`, so it declared the staging kingdom **INVALID**. The first person to run
     it would have reported a forgery and been reading a stale reducer. The package is generated
     now (`tools/build-verify-pkg.ts`), with a `--check` guard and a test in the ordinary suite.
   - **It never read the anchor.** Step 3 compared the digest against the publisher's own
     `checkpoint.json` — a claim checked against itself — while `--chain` merely printed a `cast`
     command with a placeholder where the address should be. It now does an `eth_call` to
     `headAt(height)` by default, with the contract compiled into the tool rather than read from
     the record, because a publisher who can name their own anchor can anchor anything.

   What remains is exactly what this item always said: make the repository reachable.

3. **The restore drill drills the wrong artifacts.** `restore-drill-systema.sh` restores the
   chain snapshot and a Postgres dump — both pre-flip artifacts. The log's real rehearsal is
   `verify-pins.sh` against the replica, which does pass (0 mismatches). The weekly drill should
   be re-pointed at the record rather than at the museum and the projection. **DONE** the same
   day: step 3 folds each replica whole and re-derives every anchored pin from it, step 4 opens
   the key bundle when a passphrase is supplied and SKIPS LOUDLY when it is not. Verified by
   running it: archive, projection and record all pass.

Minor: the plan names `/log/segments/...`; the implementation serves `/log/*` with segments as
`seg-<from>-<to>.jsonl`. Functionally equivalent, noted so the doc matches the server.

### Phase 4 — the original plan, for reference
- **Replication:** log segments streamed append-only to R2/S3 *and* to the Mac Mini; a restore
  runbook that has actually been rehearsed once.
- **Anchoring:** the daily World Chain checkpoint now commits the full event-log state hash —
  a far stronger external claim than the coin ledger alone.
- **Publication:** the log becomes publicly downloadable (`/log/segments/...` on the window).
  Privacy pass first: World ID nullifiers appear only hashed; birth keys never appear anywhere.
- **`systema-verify`:** a published CLI = downloader + `systema-core` + checkpoint check.
  "Trust nothing — verify" becomes something a stranger runs in one command.
- **Mirrors:** a documented `window + projector` bundle anyone can point at the public log.
  Reads scale sideways; the sequencer stays one honest process.

### Phase 5 — More than one keeper (open-ended, deliberately last)
m-of-n court keys for amendments and court rulings; an operator handbook; infra bootstrap
scripted so succession is a restore, not an archaeology dig. If the day ever comes that a
single sequencer is politically (not technically) insufficient, the deterministic reducer is
the precondition for swapping in consensus — and that decision is explicitly deferred until
someone other than the keeper is asking for it.

---

## What this plan refuses to do

No Kafka, no Kubernetes, no blockchain framework, no rewrite of the PWA or the window, no
consensus protocol, no second language. Every piece stays runnable on one modest box precisely
so that *anyone's* modest box can run it — that, more than any distributed system, is what
"real" means for a project like this: the record is public, the rules are published, the state
is derivable by strangers, and the operator is replaceable.

## Risks worth naming

- **Event schema mistakes are forever.** Mitigated by Phase 0 rigor, versioned upcasting, and
  the staging soak — but some tax is permanent; that is the cost of an honest log.
- **Shadow-mode divergence fatigue.** The diff will be noisy at first (float rep vs integer
  rep alone guarantees it). Budget for it; the noise *is* the migration finding its bugs.
- **One keeper's bandwidth.** Phases are sized to land value independently; the system is never
  mid-air. Phase 1's tests and Phase 2's diff improve today's system even if the flip waits.
- **The genesis snapshot is a trust seam.** Pre-genesis history is vouched for by the archived
  chain + its World Chain checkpoints, not by replay. Name that honestly in the docs; the seam
  is auditable even if it is not re-computable.
