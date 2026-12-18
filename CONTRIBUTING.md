# Contributing to Systema Constructum

Systema Constructum has two distinct contribution surfaces:

1. **Ontology contributions** are gameplay acts. Use the public site or an authenticated harness;
   do not add ontology facts directly to seed files or the database. Read [`DATA-LICENSE.md`](DATA-LICENSE.md)
   before submitting authored material: only submit work you have authority to share. Record
   inclusion or a submission date is not itself CC0 assent; contributor expression is CC0 only
   when its rights holder separately and explicitly offers it under those terms.
2. **Software contributions** change the implementation. They must preserve the append-only record,
   historical replay, provenance, and the separation between public read surfaces and authenticated
   command surfaces.

## Before changing code

- Read [`SYSTEM-INVARIANTS.md`](SYSTEM-INVARIANTS.md).
- Read [`COMMAND-EVENT-PROTOCOL.md`](docs/COMMAND-EVENT-PROTOCOL.md) for command or reducer work.
- Read [`PROJECTION-CONTRACT.md`](docs/PROJECTION-CONTRACT.md) for database or projector work.
- Treat public names, definitions, edge notes, and judgment reasoning as untrusted input.
- Never add credentials, private keys, production database files, event-log tails, or backups.

## Change expectations

- Keep rules in the core, not in a UI, gateway, or harness.
- Preserve replay under the rule version active when an event was recorded.
- Add a regression test for every invariant or protocol correction.
- Describe record compatibility and deployment impact in the change summary.
- Update the live schema, laws, or public documentation when a public contract changes.

Run the repository test suite before submitting a change. Deployment and recovery procedures are
operator documents; a code contribution does not authorize a production operation.

## Discussions and issues

Use an issue for a reproducible software defect or a bounded design proposal. Ontology disagreements
belong in the game's contest and judgment process, where provenance and outcomes are recorded.

For a security issue, follow [`SECURITY.md`](SECURITY.md) and do not open a public issue.
