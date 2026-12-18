# Protocol-v1 retained execution

Protocol-v1 envelopes do not carry a ruleset address. Systema therefore cannot honestly prove
which unrecorded checkout originally admitted every v1 fact. It can prove a narrower and useful
statement: one complete, immutable source artifact reproduces each lived v1 prefix from its exact
genesis to its exact v2 handoff and yields the committed handoff state.

The compatibility executor is
`b4345092bce3a3e1294acfa73ee2e4d7637f80b6e92af7d2f9fa8faf563462e7`. The resolver verifies its
manifest, complete source roster, per-file hashes, and aggregate content address before loading
its initializer, v1 admission rule, or factual transition.

| Realm | Genesis hash | V1 handoff | Handoff state hash (v2) |
| --- | --- | --- | --- |
| production | `1a5bbf1d05ba66b8852ef746654a907428f6ad29a7ad8ccb018bd7df17b52a0b` | `3285:47b4362aed112b5ebf377ab312d523d419e35dc7bf5ceef2adaf496ca8eeef29` | `a6b42005cb27b2defe730385d5dee1c3587c36ac5633ae8c2b46d6e541815d2a` |
| staging | `8e6464aee7a9f9a0219618e41ac1f95574fe65657d50f3d9aca6d4672787f3c7` | `80938:67af2f06582d57862925b1a1f9f0a8f99cde118b8d4e21836508bc51d4a61a44` | `5f9e79586f144477fcfc608691b718a0272a985a56e3bec0756e572d696a0f72` |

Mixed constitutional preflight re-runs retained v1 admission. Factual replay and durable-writer
recovery run the retained factual transition. Neither path falls back to the mutable current
reducer. A v1 or v2 recovery checkpoint is only an acceleration cache after its record head,
state commitment, execution profile, and retained artifact have all matched; older cache formats
are ignored and rebuilt.

## New realms

A new realm is deliberately not inferred from current source. Before its v1-to-v2 handoff, build
and retain the exact current core artifact, independently reproduce the handoff state, then supply
all five public boot bindings:

- `SYSTEMA_V1_BOOTSTRAP_RULESET_HASH`
- `SYSTEMA_V1_BOOTSTRAP_GENESIS_HASH`
- `SYSTEMA_V1_BOOTSTRAP_THROUGH_SEQ`
- `SYSTEMA_V1_BOOTSTRAP_THROUGH_HASH`
- `SYSTEMA_V1_BOOTSTRAP_STATE_HASH`

The configuration is all-or-nothing, may not override either lived Systema genesis, and still
loads execution only from the named content-addressed artifact. The resulting claim is marked
`explicit-bootstrap`, distinct from the retained reproduction profiles above.
