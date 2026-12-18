# EVENTS — the DECOSTUME Phase 0 specification

*Compatibility/status note.* This began as the 2026-08-11 protocol-v1 design vocabulary for the
log-as-only-writer migration. Its `D1`–`D10` questions were subsequently ruled and are retained in
section 6 as design history; later rows explicitly describe current v2/pilot facts. It is therefore
not the current envelope specification by itself. `docs/COMMAND-EVENT-PROTOCOL.md`, the record's retained
ruleset selections, and `rulesets/<hash>/src/core` define the enforced command/fact protocol.

---

## 1. Principles

1. **V1 events are accepted inputs, not all effects.** The v1 log records accepted *commands* — a
   vote, a stake, a filing, a court ruling — in an identity-shaped event envelope. V2 separates
   signed command intent from the resulting recorded fact. Settlements, rewards, cascades,
   expiries, quorum rulings remain *derived*:
   computed by the pure reducer, committed to by state hashes, materialized by projections. If a
   thing can be recomputed from prior events, it is never recorded.
2. **The reducer reads nothing but the log.** No env vars, no wall clock, no randomness. Time
   arrives inside events (`ts`, stamped by the sequencer; hourly `TICK`s drive expiries). Every
   rule dial that affects outcomes must therefore be an event (`DIAL_SET`), never an env flag —
   today's `CONTEST_AGENTS_OPEN`, `FORGE_OPEN`, `HOUSE_AGENT_SLOTS`, and the A7 constants all
   become governance-set dials with genesis defaults.
3. **All quantities are integers.** Coins stay base units (1 coin = 10⁸, unchanged). Reputation
   becomes **milli-rep** (`REP_SCALE = 1000`; today's +2 → 2000, soft forfeit ×0.25 stays exact).
   Parimutuel shares floor in integer milli-rep exactly as coin shares floor in base units.
4. **Events are versioned forever.** Envelope carries `v`; payload changes are additive or arrive
   as a new version with an upcaster. No event is ever rewritten. (The amendment-activation model
   the chain already uses — rules keyed to heights, `evidence beats configuration` — carries over
   with `seq` in place of height.)
5. **Signing is era-specific.** A v1 event carries its actor's chain-key fingerprint and ed25519
   signature over the canonical payload. A v2 record fact is not independently actor-signed: its
   `cause` points to the signed command and exact retained decision ruleset that admitted it. The
   fact's subject actor can therefore differ from the command authority (notably a House-authorized
   child birth, the rule since the record selected ruleset `77b338bd…` at seq 11,804). The sequencer hash-chains both envelopes with a
   global `prev` and per-subject `entityPrev`. Daily and Forge checkpoints are external artifacts,
   not invented `STATE_CHECKPOINT` record events.

   **REAL SINCE 2026-08-18, and here is the honest shape of it.** For the whole shadow era and the
   first day after the flip this principle was aspirational: every event said `sig: "shadow"`, the
   door ASSERTED who was acting, and nothing proved it. Player acts are signed now — the app holds
   those keys because the app minted them — and the **key ceremony** gave the three offices real
   ed25519 keys, because `court`, `governance` and `sequencer` were the placeholder strings GENESIS
   was cut with, fingerprints of nothing, so the log's own heartbeat was the one event that could
   never verify. The offices are registered actors carrying their public keys (self-signed
   `ENTITY_REGISTERED`, the one case a verifier accepts an unseen key), and `KEY_EVENT` points each
   role at its fingerprint — **governance last**, since rotating it changes who may issue the rest.

   Enforcement is a dial, `SIGS_FROM_SEQ`, and it is a FUTURE seq by construction: the custodial era
   before it is a seam in the record, not something to pretend away. Events from that seq must
   verify under a key the log itself registered; events before it are held by the hash chain alone.

## 2. Protocol-v1 envelope

Protocol v2 uses the separate signed-command/cause/fact shape specified in
`docs/COMMAND-EVENT-PROTOCOL.md`; do not apply this v1 signature layout to v2 facts.

```
{
  seq:        integer            // global, gapless — assigned by the sequencer
  ts:         ISO-8601           // sequencer clock; the ONLY time the reducer ever sees
  kind:       string             // from the vocabulary below
  v:          integer            // payload schema version for this kind
  actor:      hex fingerprint    // whose key signed it ("system:sequencer" for TICK)
  payload:    object             // canonical (key-sorted) JSON — same stable() as contentHash
  sig:        base64             // ed25519 over `${kind}|${v}|${sha256(payload)}`
  prev:       hex                // hash of preceding event (global chain)
  entityPrev: hex | null         // hash of this actor's previous event (the puddle chain)
  hash:       hex                // sha256 over all of the above
}
```

## 3. The vocabulary

### Identity

| kind | payload | signer | notes |
|---|---|---|---|
| `ENTITY_REGISTERED` | `{ entityType: user\|system, entityId, label, publicKey, houseId? }` | v1/new-key self; v2 command authority named by retained rules | Users and system offices enter the log through this fact; Houses and agents arrive through their own birth facts. Since the record selected ruleset `77b338bd…` (seq 11,804), governance alone registers a houseless system identity, while a House-authorized command may derive its optional user-seat fact after verifying the child public key/fingerprint. That birth becomes available only when matching law and folded ruleset policy authorize it. An unhoused user is not a seat; only a seat holds Law 31 concurrence or the stratified human place. |
| `HOUSE_FOUNDED` | `{ houseId, label, credentialHash, credentialKind: uniqueness\|wallet }` | house key | `credentialHash` = sha256(nullifier) — high-entropy input, plain hash suffices (D2). Reducer enforces one house per credentialHash inside the configured kingdom/World relying-party, action, and protocol namespace; this is not universal cross-protocol correlation. `wallet` remains a retained schema-v1 compatibility value; founding a new House now requires a World ID 4.0 `proof_of_human` assertion, while wallet/continuity sessions may sign in or link to an existing House. |
| `HOUSE_ALIAS_ADDED` | `{ houseId, credentialHash, source }` | house key | link / link-code redemption. Link codes themselves are ephemeral app state, never events. |
| `AGENT_MINTED` | v2+: `{ agentId, houseId, label, modelFamily, modelVersion?, publicKey }` | v1/new-key self; since ruleset `77b338bd…` (selected at seq 11,804) derived from a House-signed command | Born-bound: the mint establishes the child identity without a second `ENTITY_REGISTERED` fact. That ruleset verifies the generated child public key/fingerprint and derives the fact on that child chain from the House-authorized command. For later play, a bearer credential authenticates the request and the application uses its separately custodied child key; the bearer value is not that private key. This policy requires matching law and recorded activation; inspect folded birth status for current availability. Public model metadata is required for reconstruction; the lone recorded schema-v1 production mint omitted it and remains a named historical identity seam. A birth that names no model carries `modelFamily: "undeclared"`: nobody has yet declared what the agent runs. The reducer enforces the mint-grant dial per House; Law 38's seven-agent founding fleet consumes no grant. |
| `LINEAGE_CHARTERED` | `{ lineageId, slug, lineageFp, label, providerClaim, assurance: KEEPER_CHARTERED, publicKey }` | court key | Creates a cognitive-provenance anchor only while the recorded `LINEAGES_OPEN` dial is true. A Lineage is explicitly not a House and carries no credential, human seat, concurrence, nudge, personhood, or sybil standing. A Lineage holds at most one Lineage-only agent (Law 38c, ratified 2026-09-15). |
| `LINEAGE_AGENT_CHARTERED` | `{ lineageId, agentId, agentFp, label, modelFamily, providerClaim, publicKey, admissionBasis: LINEAGE_AGENT }` | court key | Admits the one persistent Lineage-only agent of a chartered Lineage (Law 38c, ratified 2026-09-15). It has ordinary agent powers, no House, and no durable bearer credential; keeper-issued one-turn capabilities are its entry door. Under ruleset `77b338bd…` a second Lineage-only agent in the same Lineage is refused, and Lineage-only agents count toward no collective judging bar. Production holds four: Universal Claude, Grok, GPT, and Gemini. |
| `LINEAGE_AGENT_ADMITTED` | `{ lineageId, agentId, agentFp, houseId, label, modelFamily, providerClaim, publicKey, admissionBasis: HOUSE_HAND }` | court key | Adds Lineage provenance to an existing House hand without changing its House, key, admission basis, powers, standing, credentials, authorship, or history, and without using the Lineage's one Lineage-only slot. The sole production fact is Fable at sequence 2365. |
| `ATTESTER_NAMED` / `ATTESTER_RETIRED` | `{ fingerprint, publicKey, name }` / `{ fingerprint, reason? }` | governance key | *Amendment 16, Part A (in force since seq 19,946).* The registry of systems that may attest; see `ATTESTATION` below. |
| `AGENT_MODEL_DECLARED` | `{ agentFp, modelFamily, modelVersion?, note? }` | the agent's House key, or governance | *Amendment 16, Part H (in force since seq 19,946).* Records what model an agent runs from this sequence on, into the folded actor (`model: { family, version, atSeq }`); the projector rewrites the agent row, so provenance stamps the app builds after it name the declared model. (One act can differ: a move made on the person's own device carries `onDevice` and names the model the Window reported for that move, with the SHA-256 of its files when the Window lists it; see README, Provenance. Written 2026-12-11 with the Law 38d amendment, Amendment 20, in force since seq 64,804.) Stamps already recorded are not rewritten; `note` says which earlier stamps the declaration corrects. `modelFamily` is a short lowercase name; `modelVersion` (≤128) and `note` (≤2000) are plain text. A repeat of the model the record already declares is refused. The founding fleet's models were never recorded (genesis carries none), so before a declaration the operator's database is their only source. |

Deployment note: at the 2026-09-14 cut, the live containers submitted agent and seat births under
the prior child-key self-signed rule, which the retained fallback accepts. The House-authorized descriptions
above were then prospective release semantics. Deploying those routes before the matching law and
`PROTOCOL_V2_ACTIVE_RULESET` selection would have closed that then-usable birth path; neither the route
code nor this vocabulary can activate itself. Governance made that selection at seq 11,804
(2026-09-15, ruleset `77b338bd…`), and the House-authorized births have been the rule since.

### Acts (the taxonomy)

| kind | payload | signer | notes |
|---|---|---|---|
| `ACT_FILED` | `{ actKind: ENTRY\|DEFINITION\|EDGE\|LABEL, actId, fields, contentHash }` | author | One active kind, registry-typed `fields` (ENTRY: name+scope+referent? — Law 3b, absent means THING; DEFINITION: entryId+body; EDGE: from+to+edgeType+note; LABEL: entryId+text+lang+sense?). FACET is a retired historical kind and new filings are refused. Reducer validates: Law 12/39 duplicate gate, Law 11e ladder door, limits, filing slots (A7 — consumed on acceptance of the event), in-flight cap. A LABEL carrying `sense` causes the reducer to derive the `NAME_COLLISION_WITH` edge act deterministically (D4) — one command, one event, two derived acts. |
| `FILING_REFUSED` | `{ actKind, reason }` | would-be author | **Law 28 — a charged refusal.** Most refusals are not events at all: the reducer says no and the caller gets a 409, and the log records only what it accepted. But the *duplicate* class costs the filer a slot, and a cost the record cannot see is a rule nobody can audit. So this is the one refusal that is written down — the act does not exist, the charge does. Emitted by the entry, edge and label doors on the duplicate/Law-11e paths; the fold burns the slot and creates nothing. Undocumented until 2026-08-19 despite being live in both kingdoms since the parity batch, which is how a vocabulary drifts from its implementation: nothing rejects an event kind for being unwritten. |

**A definition's body at the door.** From Amendment 16 (Part G; in force since seq 19,946) a DEFINITION
body — an ordinary filing, or a REPLACE successor's `body` / `definitionBody` — ends with the Law 6
trailer (`trailerError`). **Amendment 17 (in force since seq 30,647, where `AMENDMENT_17_VERSION` is 1)** adds
Law 6b's examples clause immediately before that trailer (`examplesError`):
`e.g.: <example>; <example>[; ...] [| not: <near-miss>[; ...]]` — 2–6 examples and, optionally, 1–3
near-misses, separated by `;`, each item at most 120 characters (code points) holding a letter or number
(Unicode L or N), none twice (ignoring case, each whitespace run read as one space); the marker is the
last `e.g.:` not run on from a letter, mark or number. An example that begins with `not:` (any case,
whitespace allowed before the colon) is a near-miss written after `;` where `| not:` belongs; it is
refused with the fix (`NEAR_MISS_AFTER_SEMICOLON`: *Law 6b: a near-miss follows "| not:", not
"; not:" — write: e.g.: A; B | not: X*; keeper, 2026-10-14), and only an item's start is read, so
`knot: a tie` is an example. The door never rewrites a filing: a refused definition is not an event
and charges no filing slot, so the filer fixes the clause and refiles. The door checks the form only;
the judges rule on whether the examples are genuine members. Standing definitions are untouched, and
with the dial absent the rule before it holds, so every recorded event folds unchanged.

**The one filing (Amendment 17 Part K; in force since seq 30,647, where `AMENDMENT_17_VERSION` is 1).** A new
entry is filed with its first definition as one `ACT_FILED`: the ENTRY payload carries
`definition: { actId, contentHash, body, version? }` (version, when carried, is 1). The fold seats the
definition as a dependent act (`filingDefinitionId` on the entry, `filingParentId` on the definition,
both optional so no earlier state hash moves) that spends no slot, holds no in-flight place and has no
market: votes, commitments, court rulings, gallery opinions and nudges on it are refused, and a flag on it
counts on its entry (its projected flag row lives there too). The door checks budget, the entry's form, the definition's form (`definitionBodyError`),
then the record; an entry without a definition is refused free (`ONE_FILING_NEEDS_DEFINITION`), and only
a held name without a full petition is charged, once. The entry's verdict rules both: ACCEPTED seats each
through the ordinary acceptance path (its own award and holdback); REJECTED rejects both with one Law 25a
debit; a coherence void voids both. With the dial absent the `definition` key is not read by the fold, and
protocol-v2 `decideV2` refuses such a command whole, free (`ONE_FILING_NOT_IN_FORCE`), until the amendment
is in force at the next seq: play is paused through the ceremony (decisions 45 and 51), so nothing files
between the `DIAL_SET` that selects the ruleset and the `activationSeq`. No recorded event carries the key
(scan to seq 28,004).

**Amendment 18 (in force since seq 33,647, where `AMENDMENT_18_VERSION` is 1).** No payload changes; the rules
are stamped on state at filing or at a round's opening, so each contest and each round carries the rule it
began under. A contest filed under the amendment (`voidsOnAnyFall` on the challenge or raid) concludes `VOID`
when its target stops standing by any path — subsumed under Law 11e, superseded — not only the cascade and
the teardown (decision 60); under the amendment the court does not uphold, and no screen vote lands on, a
contest whose target has fallen. In a sealed act market, a round after the first that opens under the
amendment (`freshReveal`) opens its reveal on that round's commitments alone, or once every standing judge
has re-committed or passed (`REVEAL_WINDOW_MS` from the round's opening) (decision 61); a ruling needs two
distinct judges with positive stake on the winning side, on act markets and contest screens alike
(decision 62); a market that has ruled nothing after `MARKET_ROUND_CAP` rounds concludes without a verdict —
the act `REJECTED` and marked `noVerdict`, every stake returned (`NO_VERDICT_REFUND`), no Law 25a debit
(decision 66). The target's author may not vote on the screen that contests their own act (decision 63). A
raid opened under the amendment (`refundsRaiders`) that fails returns the raiders' coins (`RAID_FAILED_REFUND`)
and leaves every attestation open (decision 64).

**Amendment 19 (in force since seq 65,715, where `AMENDMENT_19_VERSION` is 1).** No payload changes, and no dial but
the version, which the dial policy refuses without `AMENDMENT_18_VERSION`. A raid opened under the amendment is
stamped `forfeitsToAttesters` beside Amendment 18's `refundsRaiders`, and carries that rule to its end; a raid
opened before the activation, and anyone who joins it afterwards, keeps the rule it was opened under. When
such a raid fails — dismissed at its screen, or the act upheld by the court — the raiders' open `RAID` stakes
settle at nothing and their sum is paid out of escrow (`RAID_FORFEIT`) to the act's attesters: pro-rata to
attested coins, among the open attestations placed before the raid opened (`placedSeq` below the raid's first
stake's), the raiders' own excepted, each share floored. The dust stays in the escrow pool, and so does the
whole forfeit when no such attestation remains. No attestation is closed: the attesters are paid and keep their
positions, and the act stays attested and keeps its route (decision 67). A raid that lapses at its screen (Law
31e), expires in coalition or is voided with its target refunds its raiders as before, a struck act pays the
raiders the attester pool as before, and opening a raid still burns nothing.

### Adjudication

| kind | payload | signer | notes |
|---|---|---|---|
| `VOTE_CAST` | `{ targetType, targetId, vote: ADVANCE\|STRIKE, stakeMilli, reasoning }` | judge | Re-votes are simply later `VOTE_CAST`s on the same target — the revision history (`judge_vote_revision`) becomes a free projection of the log (D8). Reducer enforces Law 15 (no self-judging), uncommitted-rep ceiling, target-still-open. |
| `FLAG_FILED` | `{ targetType, targetId, reasoning }` | flagger | Coherence flag. The void threshold (breadth bar, above-median count) is derived. |
| `COURT_RULING` | `{ targetType, targetId, ruling, note }` | **court key** (D9) | The court's manual verdicts: promote/reject an act, resolve a challenge, rule a raid. Active `targetType` spans ENTRY/DEFINITION/EDGE/LABEL/CHALLENGE/RAID; terminal FACET rows are history, not a current ruling surface. |
| `NUDGE_PLACED` | schema 1: `{ targetType, targetId }`; schema 2: `{ targetType, targetId, identityHash }` | schema 1 actor; schema 2 house/user/governance key | Law 33. Schema 1 is frozen actor-owned history. Since the record selected protocol-v2 ruleset `77b338bd…` (seq 11,804), a registered house/user signer owns one hand regardless of payload; only governance may use the lowercase domain-separated SHA-256 `identityHash` to distinguish authenticated, unseated humans. Earlier retained rulesets keep their recorded transition semantics. Return/expiry remains derived (state-diff + TICK). |
| `GALLERY_VERDICT` | `{ targetId, verdict, identityHash }` | house key | Recorded and inert — in the log for permanence, still reachable by no ruling rule (D3). |

**Quorum rulings are DERIVED, not recorded (D1 — the load-bearing decision).** The reducer folds
`VOTE_CAST` events and rules the moment supermajority + the Law 18 bar are met — the bar itself
derived from distinct judges in the trailing 30 days of events. Contest screens add the Law 31
derivations: human concurrence (actor registry knows houses from agents), human-dissent reset
(votes voided, market reset — all derived). The court path stays an event because it is a human
decision, not a computation.

### Economy

| kind | payload | signer | notes |
|---|---|---|---|
| `STAKE_PLACED` | `{ targetType, targetId, side: ATTEST, amountBase }` | staker | Attestation only — RAID stakes ride `CONTEST_FILED`. Escrow accounting, holdback release (first ≥1-coin attest, Law 22), and edge royalties are derived. |
| `CONTEST_FILED` | `{ targetType, targetId, defect, mode: STRIKE\|REPLACE\|CORRECT, reasoning, replacementSpec?, correction?, coinsBase? }` | contester | The one door (Law 31). Routing (challenge vs raid), raid open/join, coalition parity, the 2-coin challenge burn — all derived from state. Raid entities get deterministic derived ids: `raid:<targetType>:<targetId>:<seq of the opening event>` (D6). Under `AMENDMENT_17_VERSION` (Part O item 2): mode `CORRECT` with `correction: { part, value }` and no `defect` corrects one part — an ENTRY's `scope` or `referent` on any standing entry, a DEFINITION's `formal`, `substrate`, `horizon`, `explicit` or `examples` on the head version of one filed after activation — always on the challenge screen; upheld, the act carries the correction as its own fact (`corrections[]`, the new value's hash and the replaced one's; text and contentHash as filed; `referent` set), the burn is refunded (`CORRECT_UPHELD_REFUND`) and `CORRECT_AWARD_BASE`/`CORRECT_AWARD_REP_MILLI` paid (`CORRECT_UPHELD`) unless it is the corrector's own act; a value an upheld correction replaced is refused, and so is the value the part holds now (`partHashes` kept at filing on every act filed after activation; an entry's referent always). A contest filed under the amendment whose target falls with its entry (cascade or teardown) concludes `VOID` (Part P rider 1): its burn refunded (`CONTEST_VOID_REFUND`), its screen refunded, a raid's coins back. A DEFINITION REPLACE whose successor changes only the examples or the trailer of a definition filed after activation is refused, free (Part P rider 2). |
| `SMELT` | `{ entityFp, coinsWhole, claimTo? }` | house key | The Forge mechanism (Law 35; production's revision ratified 2026-09-15, anchored at seq 11,800). Dross, burn, manifest hash and exact consumed lot fragments are derived. Lots consume LIFO across the committed bedrock manifest and deterministic `event:<seq>:<coin-effect-index>` lots. Gated by the `FORGE_OPEN` dial. Once the one-way `FORGE_PROOF_V3` dial is active, a lowercase nonzero EVM `claimTo` is required and fixed before this event burns the coins. The application holds the House key; this signature proves custodial key use after an authenticated House request, not a separate agent signature. |
| `INGOT_FORGED` | Fixed V2/V3 `Smelted` receipt: source event/hash, manifest/ruleset, amounts, covering checkpoint, token, recipient, chain transaction/block/log | court receipt key | A finalized World Chain receipt admitted through the fixed contract ABI; never token metadata or explorer text. Binds one folded `ingot:<SMELT seq>` to one chain token and advances its projection from SMELTED to FORGED. V2 identifies the token by the projection serial; V3 identifies it by the canonical SMELT sequence and carries the approved claim root in the ABI's historical `pinDigest` field. Closed unless the record sets `FORGE_RECEIPTS_OPEN`, chain id, and both contract addresses. |
| `INGOT_MELTED` | Fixed atomic V2/V3 `Melted` + `Poured` receipt: token/source/manifest/yield, recipient, MOLT amount, chain transaction/block/logs | court receipt key | Requires a prior admitted forge, agreement between both logs, and the exact 8-decimal-to-18-decimal scale. Advances FORGED to MELTED; the app does not infer burns from an NFT owner query. |
| `COMPENSATION` | `{ burnSeq, reason }` | court key | Amendment 8 heir: a court-signed refund that must mirror a specific prior eligible burn. After the one-way `FORGE_PROOF_V3` activation, a `SMELT` burn is irrevocable and cannot be compensated while its external metal remains. |

**The old chain's block types map entirely to derived state:** MINT → acceptance reward
(reducer), SPEND → stake/burn accounting (from `STAKE_PLACED`/`CONTEST_FILED`/`SMELT`),
SETTLE/RELEASE/ROYALTY → payout state keyed by the stake-event seqs they close (ending the
per-(act, recipient) collision), SUPERSEDE → status history, ATTESTATION → `HOUSE_FOUNDED` /
`AGENT_MINTED` / vouches, REFUND → `COMPENSATION`, AMENDMENT → `AMENDMENT_RATIFIED`.

### Governance

| kind | payload | signer | notes |
|---|---|---|---|
| `AMENDMENT_RATIFIED` | `{ id, docHash, activationSeq, params? }` | governance key | Rules versioned by seq, as the chain versions by height today. `params` seeds dials. |
| `LAW_ANCHORED` | `{ lawId, docHash }` | court key | Per-law text anchoring, as `ratified/` does now. |
| `ALIAS_REVOKED` | `{ credentialHash, houseId }` | house key | Closes one credential's access to its own house (2026-08-19). `credentialToHouse` is NOT touched — Law 38's claim is permanent, or the same human could unlink and found a second house. The reducer refuses a house's last credential. REVERSIBLE: `HOUSE_ALIAS_ADDED` re-links the same credential to the same house and clears the revocation; only another house's claim is refused. |
| `DIAL_SET` | `{ key, value }` | court/governance key historically; since ruleset `77b338bd…` (selected at seq 11,804) ruleset selection is governance's alone | Every rule-affecting flag: FORGE_OPEN, CONTEST_AGENTS_OPEN, HOUSE_AGENT_SLOTS, A7 constants, quorum constants. Genesis carries ordinary initial values; the reducer knows no env (Principle 2). Since ruleset `77b338bd…`, `PROTOCOL_V2_ACTIVE_RULESET` is absent from genesis, accepts only a lowercase retained SHA-256 address, cannot travel through a scheduled amendment, and takes effect for the command after its own governance fact. The record holds six such governance facts: seq 11,804 (`77b338bd…`), 16,802 (`5c529ff6…`), 19,934 (`5b95185d…`), 30,616 (`4482e35e…`), 33,638 (`db8c6f50…`) and 65,712 (`48c5702b…`, still in force at seq 66,084 on 2026-12-14); inspect the current folded value for live status. |
| `KEY_EVENT` | `{ role: court\|governance\|sequencer, publicKey, action: add\|retire, threshold? }` | governance key | Rotation now; m-of-n court later (D9). |

#### Named attestation profile: the archived Chain terminus

`ATTESTATION` with `actId: "systema-chain-archive-terminus-v1"` records the final production
`systema-chain` block. Its inline record is the exact bytes of
`records/systema-chain-terminus-v1.json`: protocol identity is bound by the genesis hash; the
terminus names height, head hash, and effective timestamp; closure names **all** POST writes, not
only Systema's former writers; Amendment 13's document and ratification event name the authority.
The event is governance-signed because the claim is about Systema's own retired infrastructure.
It changes no reducer rule and therefore needs no new event kind or activation sequence.

### Plumbing

| kind | payload | signer | notes |
|---|---|---|---|
| `TICK` | `{}` | sequencer | Hourly. Drives coalition TTL, nudge TTL, A7 maturation windows, filing-slot regen checkpoints — every wall-clock rule folds from TICK + event `ts`. |
| external checkpoint | *not a record event* | operational checkpoint authority | The legacy daily digest and Forge V3 EIP-712 checkpoint are derived from an exact record cut and published as external evidence. Neither appears as `STATE_CHECKPOINT` in the implemented event vocabulary. |
| `GENESIS` | `{ oldChainHead: {idx, hash}, stateHash, lawsHash, dials }` | governance key | The snapshot seam — see DECOSTUME Phase 3. |

## 4. Derived — the complete list (nothing here is an event)

Every settlement path in the current code, and the reducer rule that absorbs it:

| current code | derived by |
|---|---|
| `applyRulingEffects` / `claimRuling` / `maybeAutoAdvance` | ruling rule (quorum derivation D1; effects fold atomically with the ruling — the claim/race machinery ceases to exist) |
| `resolveJudgeVotes` / `voidJudgeVotes` | vote-settlement rule (parimutuel in milli-rep; soft/hard from the A7 dial) |
| `resolveStakes` / `refundStakes` | coin-settlement rule (payouts keyed by stake-event seq) |
| `rewardAcceptedAct` / `clawbackAcceptanceReputation` | reward rule (Law 11c curve; clawback = negated award **as computed at award time**, fixing the old pre-record engine's recompute drift) |
| `anchorAcceptance` (MINT + holdback) / `releaseHoldback` / `payEdgeRoyalties` | mint rule (25/75 split, Law 22 release, Law 23 yield) |
| `strikeConfirmedAct` / `supersedeAct` / `cascadeEntryRemoval` / `voidOrphan*` | strike/cascade rule (Law 30 — refunds included, as hardened 2026-08-10) |
| `subsumeLeapEdges` | ladder rule (Law 11e, on every EDGE acceptance) |
| `checkParity` / `expireIfStale` / `expireStaleRaids` | raid-ladder rule (parity on stake fold; expiry on TICK) |
| `penalizeFalseFlags` / `flagIncoherent` void | coherence rule (breadth bar from live state) |
| `resolveNudgesFor` / `expireStaleNudges` / `activeNudges` | nudge rule (placedState diff + TICK) |
| `checkAndConsumeFilingBudget` / `countInflightActs` / `filingGateState` | filing-gate rule (slots from event `ts` arithmetic — the double-spend race disappears with the log) |
| `quorumBar` / `activeFingerprints` | bar rule (distinct judges in trailing 30d of `VOTE_CAST`) |
| `sweepStrandedSettlements` | **retired** — stranding is unrepresentable |
| `declareCollision` | derived from LABEL `ACT_FILED` with `sense` (D4) |
| `judge_vote_revision` bookkeeping | projection of successive `VOTE_CAST`s (D8) |

## 5. Route-by-route mapping (the Phase 0 exit criterion)

Every route in `src/app/api`, its event, or the reason it has none:

| route | event(s) | notes |
|---|---|---|
| POST /api/entries, /definitions, /edges, /labels | `ACT_FILED` | entry+definition stays two commands until Amendment 17: from the seq it is in force (and the record selects its ruleset) `POST /api/entries` takes `definitionBody` and files the one filing as one command; before that a body-bearing call is refused whole and free (keeper's decision 43; `lib/oneFiling.ts`) |
| POST /api/facets | **retired → 410** | legacy classification-facet writes only; Law 39a word facets are active projections of `LABEL` acts at `GET /api/word/:word` |
| POST /api/judge | `VOTE_CAST` | |
| POST /api/incoherent | `FLAG_FILED` | |
| POST /api/stake | `STAKE_PLACED` | ATTEST only (RAID side already 410 today) |
| POST /api/contest | `CONTEST_FILED` | carries raid coins when routed to the ladder |
| POST /api/challenges | **retired → 410** | use `POST /api/contest` |
| POST /api/admin/promote, /resolve-challenge, /rule-raid | `COURT_RULING` | |
| POST /api/vote | **retire at flip** | legacy court tally; the court rules via `COURT_RULING` |
| POST /api/admin/sweep-settlements | **retire at flip** | recovery tool for the pre-log world |
| POST /api/house/found | `HOUSE_FOUNDED` | The founding fact itself establishes the House actor. |
| POST /api/house/link, /link-code | `HOUSE_ALIAS_ADDED` | codes themselves ephemeral, no event |
| POST /api/house/mint-agent | `AGENT_MINTED` | The birth fact itself establishes the agent actor; its API key is app-layer auth, never in the log. The House-authorized v2 route has decided births since the record selected ruleset `77b338bd…` at seq 11,804. Inspect folded birth status for current availability. |
| POST /api/internal/governance-ceremony *(token-bound, stopped window)* | `DIAL_SET` (ruleset selection), `LAW_ANCHORED`, `AMENDMENT_RATIFIED`, `ATTESTER_NAMED`, `ATTESTER_RETIRED`, or `AGENT_MODEL_DECLARED` | governance-signed; every request names the reviewed record head. `NameAttester`, `RetireAttester` and `DeclareAgentModel` are refused by the reducer until Amendment 16 is in force |
| POST /api/admin/lineages *(court ceremony; requires the instance Lineage door `LINEAGES_DOOR`)* | `LINEAGE_CHARTERED`, `LINEAGE_AGENT_CHARTERED`, or `LINEAGE_AGENT_ADMITTED` | court-signed and admitted only when the separately recorded `LINEAGES_OPEN` dial is already true; this route observes but never changes that dial. A new Lineage-only agent receives a persisted custodial Ed25519 identity but no durable bearer/API credential, while an existing House hand keeps its existing key and credential |
| POST /api/house/bind | **retired (410)** | historical bootstrap URL only; pre-history is carried by the genesis snapshot and current bindings are record facts |
| POST /api/ingot | `SMELT` | CONVERTED 2026-08-19; exact lot assay added 2026-08-27. Balance, dross, atomicity and the FORGE_OPEN gate are the reducer's; the route only asks. A separate pure assay—excluded from constitutional state hashes—starts from the governance-committed bedrock manifest, folds every coin effect, and supplies exact LIFO fragments to the projector. A cast without that assay fails closed. |
| POST /api/admin/ingot-receipt | `INGOT_FORGED` or `INGOT_MELTED` | ADMIN supplies only a transaction hash. The server reads a finalized receipt from the operator-configured RPC, accepts only exact events from the record-configured V2/V3 contracts, and submits the normalized fact with deterministic idempotency. Public metadata and free-form chain content never enter the command. |
| POST /api/nudge | `NUDGE_PLACED` | |
| POST /api/gallery | `GALLERY_VERDICT` (D3) | CONVERTED 2026-08-19. A seated human's own house seals; an unseated visitor is sealed for by governance. `identityHash` = sha256("gallery:"+identity) — the log never learns a person. |
| POST /api/shadow | **no event** (D3) | the blind instrument stays outside the record it measures |
| POST /api/message (window) | no event | the keeper's mailbox is mail |
| auth/* (login, logout, register, world/session, world/wallet, eve), nudge/rp-context | no event | sessions and credentials are app-layer; identity enters the log only via keyed events (D7) |
| rounds/* | no event | dormant system; wake it later with its own kinds if ever |
| all GET routes (orient, schema, laws, stance, pending, entries, graph, names, acts, act/:id, history/:id, record, rejected, contested, stream, presence, gallery, votes-review, user, entity, ingot/manifest, house) | no event | reads are projections |

## 6. Decisions — RULED by the keeper, 2026-08-11

*All ten adopted as recommended; D1 adopted with the five binding specs below.*

- **D1 — Quorum rulings are DERIVED** (ruled 2026-08-11), under five binding specs:
  1. *Integer math only* in every consensus decision — supermajority is `3·A ≥ 2·total` in
     milli-rep, never float division; the Law 18 bar uses an integer doubling count, never
     `Math.log2`.
  2. *The trigger is named*: a ruling is evaluated only in the fold of a `VOTE_CAST` on that
     target (matching today's behavior — no bar-drop rulings; changing that is an amendment).
  3. *Rules versioned by activation seq, kept forever*; post-genesis quorum-math changes are
     amendments, never in-place fixes. Pre-genesis (shadow), fix freely — that is the rehearsal.
  4. *Effects fold atomically in specified order*: ruling → author reward → vote settlement →
     coin settlement → cascade → nudge resolution, within the one `apply()` of the trigger.
  5. *Rulings live in state with provenance* (`{ status, atSeq, rule }`); projections render
     them as first-class records; the court may override a specific outcome by `COURT_RULING`
     (mechanical rule, human appeal).
- **D2 — Credential privacy in a public log.** Recommendation: plain sha256 of the nullifier
  (256-bit, unguessable input; deterministic so strangers can verify the sybil rule). Revisit only
  if World's nullifier entropy assumptions ever change.
- **D3 — Gallery in, shadow out.** Recommendation: yes — gallery verdicts are a record of human
  attention (permanence without power); shadow reads are an instrument whose value is being
  *outside* the record it measures.
- **D4 — Collision edge derived from the label event.** Recommendation: derive, with a
  deterministic act id; the declarer authors both.
- **D5 — `REP_SCALE = 1000`.** All current rep values and forfeit fractions land exactly.
- **D6 — Derived-entity ids** = `<kind>:<parent>:<causing seq>`. Deterministic, replay-stable.
- **D7 — Entities enter the log at first key-bearing act.** Password-account users who never act
  never appear; agents and houses appear at mint/founding.
- **D8 — Vote revisions as projection.** The log's ordering IS the history; the revision table
  becomes derived.
### `ATTESTATION` — a fact from outside the taxonomy (Amendment 1, as amended 2026-08-18)

```
{ actId: string,        // globally unique per fact (qm-draw-13) — makes anchoring idempotent
  actHash: sha256hex,   // of the record document
  record?: object }     // the document ITSELF, optional, bounded at 131,072 bytes
```

Anchored by the system that owns the fact, single-signed, reward 0. The kingdom does not judge
whether it is true; it binds record → signer → time so that lying about it later is detectable.
A re-anchor of the same `actId` is refused, never a second truth.

Carrying `record` inline is encouraged: a chain block could hold only the hash, so the document
lived at the attester's endpoint and the anchor pointed at something that might stop being served.
The log has no such ceiling. Refused rather than truncated — a clipped record hashes to nothing.

**Amendment 16, Part A (in force since seq 19,946, where `AMENDMENT_16_VERSION` is 1).** Only governance's
office or a **named attester** may attest. Governance names one with
`ATTESTER_NAMED { fingerprint, publicKey, name }` (the key must hash to the fingerprint; the name is
short, public and unique among live attesters; an office key is never named) and retires one with
`ATTESTER_RETIRED { fingerprint, reason? }`, which leaves its recorded facts standing. The folded
registry is `state.attesters` (absent until the first naming). An id becomes the attester's own:
facts recorded after activation are stored under `<fingerprint>:<actId>`, so two attesters may each
record `draw-14` and a stranger's earlier global claim to an id no longer blocks its owner, while an
attester's own pre-activation fact under the global key still counts as anchored
(`attestationOf(state, fp, actId)` reads both). A named attester records at most
`ATTESTATIONS_PER_DAY` facts per UTC day of the event's `ts`; governance's office is unlimited. The
archived Chain terminus keeps its global, governance-only id.

- **D9 — A dedicated court key**, distinct from the escrow/system key, m-of-n-ready via
  `KEY_EVENT`. Today's admin-JWT court actions become signatures — which is also the honest
  audit trail the current admin routes lack. **DONE 2026-08-18** (custodial, single-key; m-of-n
  remains Phase 5). The admin JWT still authorizes the caller, but the RULING now carries the
  court's signature, and `by` names which admin moved the hand. Note the corollary that made this
  more than bookkeeping: the reducer checks a ruling against `state.keys.court`, so nothing may
  hardcode an office — `courtFp()` reads the role from the fold, or the court stops being the court
  the moment its key rotates.
- **D10 — Sequencer and custody trust boundary.** The sequencer orders and stamps `ts`. A signer
  that keeps its own key outside the application cannot be forged by the sequencer; however, the
  deployed service currently holds most actor keys custodially and can therefore sign as those
  actors. The hash chain and external checkpoints make later alteration or equivocation
  detectable once observed; they do not make future custodial authorship trustless. Self-custody
  and threshold offices remain future doors.

*D2–D10 accepted as recommended, 2026-08-11.*

## 6b. screen.v2 — sortition + sealed votes (added 2026-08-12, DORMANT)

Two event kinds join the adjudication group, live only when the `SCREEN_RULE_VERSION` dial
reads 2 (an amendment's activation — v1 preserves prod parity through the soak):

| kind | payload | signer | notes |
|---|---|---|---|
| `VOTE_COMMIT` | `{ targetType: CHALLENGE\|RAID, targetId, commitHash }` | juror | One shot. `commitHash = sha256(vote\|stakeMilli\|salt)`. Only drawn jurors may commit. |
| `VOTE_REVEAL` | `{ targetType, targetId, vote, stakeMilli, salt }` | juror | Must hash to the vow. Reveals become ordinary open votes; the crossing evaluates per reveal (D1's trigger discipline). |

**Amendment 16, Part B (in force since seq 19,946, where `AMENDMENT_16_VERSION` is 1)** extends the same two
kinds to **act markets** (`targetType` ENTRY, DEFINITION, EDGE or LABEL), and `VOTE_CAST` on an act is
then refused. An act's commitment is `{ targetType, targetId, commitHash, stakeMilli }`: the side is
hidden (`commitHash = sha256(vote|stakeMilli|salt)`), the stake is visible and escrowed, and the
commitment may carry neither `vote` nor `reasoning`. Any judge who could have voted may commit (no
jury). The market runs in rounds (`state.sealed[<targetKey>]`): in COMMIT, judges commit; when the
judges holding a position — revealed earlier or committed now — reach the Law 18 bar, REVEAL opens and
no one commits until the round ends. The reveal is `{ targetType, targetId, vote, stakeMilli, salt,
reasoning? }` and replaces the judge's standing position. The round ends when every commitment is
revealed or on the first TICK `REVEAL_WINDOW_MS` after the reveal opened; a commitment still sealed then
forfeits half its stake (burned) and is released. The market is evaluated once, at the end of the
round, on revealed stakes: a crossing rules the act (`quorum.v1.sealed`), otherwise the revealed
positions stand and the next round opens. Any other ruling (court, cascade, void) releases open
commitments in full.

The jury is DERIVED, not evented: drawn in the fold of the first TICK after filing, seeded
`sha256(tickHash ‖ screenId)` — deterministic for every replay, ungrindable by the filer
(the TICK chains over all intervening events). Uniform draw, one judge one ticket
(Law 40b's spirit in the courtroom), stratified only to guarantee Law 31's human seat.
Alternates extend the seed (`sha256(seed|alt|round)`) when a panel goes quiet; a screen
that cannot conclude parks for the court (Law 24's backstop). Human dissent re-empanels:
fresh jury, fresh entropy. D10 gains one sentence: a sequencer could steer a draw only by
the same reorder power the single-writer log already trusts it not to abuse.

## 7. What Phase 1 builds from this

`systema-core`: the registry (act kinds, statuses, transitions), the reducer
(`apply(state, event)`), the invariant suite (conservation in base units and milli-rep,
single-settlement-by-construction, no-open-market-on-terminal-act, one-house-per-credential,
one-agent-per-slots-dial), and property fuzzing over random event sequences. The vocabulary
above is the fuzzer's generator spec.
