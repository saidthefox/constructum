# Governance ceremony door

The release has one private door for the governance acts of a cutover:
`POST /api/internal/governance-ceremony`. It signs with the custodial governance key through the
running canonical writer, so it is a real authority surface. The keeper approved it on 2026-09-14
with two commands; Amendments 16 and 17 widened it. Its shape today (release 51):

- **Six commands.** `SelectRuleset` records `DIAL_SET PROTOCOL_V2_ACTIVE_RULESET` for a retained
  ruleset this release supports (House-authorized births and the Law 38c Lineage bounds).
  `AnchorLaw` records `LAW_ANCHORED {lawId, docHash}` for an already-approved law artifact.
  `RatifyAmendment` records the amendment document's hash, its `activationSeq` and the dials it sets.
  `DeclareAgentModel` records an agent's model family and version. `NameAttester` and
  `RetireAttester` keep the attester roster (Amendment 16).
- **The selector has no backward guard.** The door admits every retained ruleset on its roster,
  including every earlier one (`77b338bd…`, `5c529ff6…`, `5b95185d…`). Submitting a stale hash
  selects it and rolls the law back for every command after it. Never copy a hash from a page;
  take it from the amendment being ratified, preview it, and read the hash back before submitting.
- **Token-bound and absent by default.** The route answers `404` unless
  `GOVERNANCE_CEREMONY_TOKEN_FILE=/run/secrets/systema-governance-ceremony/token` names a mounted
  token of at least 32 bytes, and the tier and issuer agree. Mount it only for the maintenance
  window. The Window never forwards `/api/internal/*`.
- **Bound to a reviewed head.** Every request carries `expectHead {seq, hash}`. If the record has
  moved, the route refuses with `409` and the current head, so a captured request cannot be
  replayed later, including by resubmitting it after acceptance.
- **Preview before signing.** `mode: "preview"` returns the exact kind, payload, governance actor,
  and request digest without signing. `mode: "submit"` signs and appends that same fact.

## Procedure

Run with public writes stopped, on the installed release, after migrations and the judgment
evidence are in place. The scripted form of this procedure lives in the ceremony recipes under the
ops rollout directory on the production host (`root-86` for Amendment 17); this page is the door's contract.

1. Mount a fresh random token at the path above and restart only the app.
2. Read the current head: `tail -n 1 <record>/events.jsonl` (`seq`, `hash`).
3. Preview and submit the selector for the ruleset the amendment retains. The hash comes from the
   amendment's build (`rulesets/<hash>/manifest.json` in the release), never from this page:

   ```json
   {"mode":"preview","command":"SelectRuleset","rulesetHash":"<the amendment's retained ruleset>","expectHead":{"seq":<seq>,"hash":"<hash>"}}
   ```

   The selector takes effect for the command after it. Confirm with the standalone verifier that
   the record's next-command ruleset is now that hash from a recorded dial.
4. Preview and submit `RatifyAmendment` with the frozen amendment document's `docHash`, its
   `activationSeq` and its dials.
5. For each approved law artifact, in the approved order, compute `docHash` as the SHA-256 of the
   exact frozen bytes, then preview and submit `AnchorLaw`:

   ```json
   {"mode":"preview","command":"AnchorLaw","lawId":"<approved id>","docHash":"<sha256>","expectHead":{"seq":<seq>,"hash":"<hash>"}}
   ```

   Record each returned `seq`, and use the new head for the next request.
6. Remove the token mount and restart the app, so the door is gone again.

This is the order the Amendment 17 ceremony used on 2026-10-19: `SelectRuleset 4482e35e…` at seq
30,616, `RatifyAmendment` at 30,617, twenty-nine `AnchorLaw` at 30,618–30,646, activation at 30,647.

Every request and response (they contain no secrets) belongs in the private ceremony dossier.
Selecting a ruleset is forward-only: after step 3, never boot a release that does not retain it.
As of 2026-10-23 the record selects `4482e35e…` and only release 51's tree retains it.
