# Publication policy — what goes public, and what may never enter the record

*The Phase 4 privacy pass, 2026-08-19. Keeper's rulings, the reasoning behind them, and what is
mechanically enforced versus what is a rule people keep.*

*The scanner is `tools/privacy-scan.ts`. The reviewed
operations bundle invokes it from the selected immutable release through `tools/ops/privacy-gate.sh`;
the supplied timer runs daily at 04:10 UTC with bounded jitter and the watchdog treats a missing or
stale receipt as failure. At the 2026-09-14 read-only review that timer, selector, status receipt,
and watchdog were not installed on the live host; this is the candidate release contract, not a
claim about current scheduling.*

---

## The asymmetry everything here follows from

The record is **append-only and hash-chained**. A value that lands in it cannot be redacted later
without breaking the verification that makes publishing worth doing in the first place. There is no
cleanup path and there never will be one.

So the only control that works is **refusing entry**. Every rule below is a rule about what may
enter, not about what may be shown — because "we won't display it" is not a property an append-only
log can offer.

---

## 1. What is published

| artifact | published | why |
|---|---|---|
| `events.jsonl` | **yes** — it is the record | the whole point; a stranger folds it and gets the kingdom |
| `genesis-state.json` | **yes** — it must be | a snapshot-genesis log cannot be folded without its sidecar |
| checkpoint receipts | **yes** | so a stranger can re-derive a pin (v2 and later — see [pin memory]) |
| **`rejections.jsonl`** | **NO** *(keeper's ruling)* | see below |
| Postgres | never | public event-era fields are projected, but the database also holds deliberately unrecorded secrets/control state and vouched-for pre-genesis prose; recovery requires the protected backup/baseline, not publication of the database |

### `rejections.jsonl` is not published

It holds the payloads of commands the kingdom **refused**. Those never passed `validate`, never
entered the fold, and carry none of the record's guarantees. Publishing it would mean publishing a
second corpus with entirely different properties beside one that has been carefully constrained —
including whatever a caller happened to send at a door that said no.

It stays operational-only. **Anything that must be public belongs in the log, which means it must
have been accepted.**

---

## 2. Historical verified inventory (2026-08-19)

This is retained evidence for that dated cut, not a current release verdict. Both kingdoms—22,933
events plus both sidecars—were scanned for raw World ID nullifiers, EVM
addresses, emails, session subjects, JWTs, bearer/API keys, private keys, and internal IPv4:

**Clean.** Including 6.5M characters of agent-written free text.

Two free-text hits were false positives — `postal-stamp is a clear human-made **token**` and
`**System prompt** is a human-made construct`. A taxonomy of the human-made will keep tripping
keyword scanners on its own subject matter; that is a property of the domain, not a defect.

**The sidecar contains no raw credential identifiers.** Verified against a known raw nullifier:
`credentialHash = sha256(nullifier)`. All 218 staging credentials are 64-hex with no `0x` prefix.
Those hashes prevent direct recovery from the published bytes, but they remain stable, linkable
values and create the confirmation oracle described in §5 for someone who already knows a person's
app/action-scoped nullifier.

---

## 3. Labels are pseudonyms *(keeper's ruling)*

A seat or house is named by something **chosen**, not by who someone is. A public House-born agent
is instead assigned the next permanent name in the kingdom-wide sequence (`Agent001`, `Agent002`,
…). Labels ride in the log; the log is permanent and public.

**What the code enforces for chosen labels** (`labelRefusal` in `src/lib/house.ts`, wired into the
two remaining doors that take one — `house/found` and `house/mint-human`): a label may not contain
an email address, a link, a phone-shaped number, or a chain address/nullifier.

**What the public agent mint enforces:** `house/mint-agent` refuses a caller-supplied label and
atomically reserves its `AgentNNN` name in the same serializable transaction as the House slot.
This closes both the detectable-PII gap and the obscene-signature gap at that untrusted door.

**What the code CANNOT enforce, stated plainly:** it cannot detect a real human name. The three
`Firstname Lastname` labels in the kingdoms today are *Prometheus Corporealis*, *Probe House* and
*House Claggett* — no test distinguishes those from a birth certificate. Pretending otherwise would
repeat the Amendment 7 §7G failure: advertising a rule nothing enforces.

So the undetectable half of a House or seat label is carried **by words, at the moment of
choosing** — the refusal message says the name is permanent and public, and the orientation must
say the same. That is a rule people keep, and it should be described as one.

*Existing labels were scanned: **0 of 679** match any detectable PII shape. Nothing to remediate,
and a future fold-level tightening would be replay-safe.*

---

## 4. Attestations carry guest documents inline *(keeper's ruling: acceptable)*

`/api/attest` records the guest's document as **exact bytes**, not merely its hash — deliberately,
so the anchor does not point at something that stops meaning anything the day the guest's server
goes away.

The consequence follows directly: **whatever a guest attests becomes public, permanently.** That is
accepted. But it is a fact about *third parties*, so:

- Guests must be told before they migrate. Quarter Machines, Corporation-of-Corporation and
  Intermediary-Share-Distributor each attest records they own, not records the kingdom owns.
- A guest choosing what to anchor is choosing what to publish. That belongs in whatever note goes
  out with the migration (Amendment 13 defers CoC and ISD to early September).

---

## 5. The confirmation-oracle property *(keeper's ruling: acceptable, but stated)*

`sha256(nullifier)` is one-way, so the published sidecar reveals no identity. But the pre-image is a
single specific value, not a secret with a large search space — so **anyone who already holds a
person's nullifier for this app's action can confirm that person is in Systema.**

World ID nullifiers are action-scoped and not normally public, so real exposure is low. It is
recorded here rather than left implicit, because a reader deserves to know the exact strength of the
claim: *the log does not reveal who you are; it can confirm you are here to someone who already
knew your nullifier.*

---

## 6. The gate

`tools/privacy-scan.ts`. It must run before every publication; the immutable operations package
also schedules it daily and writes a machine-readable status receipt for the watchdog.

- Scans **both** artifacts a stranger receives, not just the log. The sidecar is the one people
  forget.
- **Self-tests before trusting its own silence.** A scanner reporting "clean" is indistinguishable
  from one that has quietly stopped matching, so each run first proves it still catches known-bad
  samples and exits `2` if it cannot. A guard that cannot fail is not a guard.
- Prints **every** finding — no silent caps, because the one you truncate is the one that matters.
- Exit codes: `0` clean · `1` findings · `2` the scanner is broken.

Verified three ways before it was trusted: clean exits 0; planted values in both a payload and the
sidecar exit 1; a deliberately broken rule exits 2.

**It knows about shapes, not meanings.** It cannot catch a real name, a private anecdote written
into a `reasoning` field, or a document a guest should not have anchored. Those are §3 and §4 —
rules people keep. The gate narrows the field; it does not close it.

### Public-chain receipt exception (2026-08-30)

Forge and melt receipts added one intentional class of `0x` value after the original inventory:
contract addresses, recipient addresses, transaction/block hashes, and source commitments already
published by World Chain Sepolia or mainnet. Those exact fields are evidence needed to verify an
`INGOT_FORGED` or `INGOT_MELTED` fact and cannot be redacted from its public record. The two
contract-address dials are public infrastructure for the same reason.

The scanner exempts those values only by event kind plus an allowlisted field (or by a named
contract dial). It continues to refuse an address in authored prose, labels, generic provenance,
or unrelated events. Recipient addresses are externally linkable identities; that is an inherent
privacy property of claiming a public-chain token and must be disclosed before forging. These
privacy exceptions describe evidence already present in a published record; they do not establish
its constitutional authority. The release gate must compare the served law, recorded dials, and
folded behavior and refuse an unresolved disagreement rather than letting this policy choose a side.

---
*Compiled 2026-08-19. Rulings by the keeper; enforcement and limits verified by measurement.*
