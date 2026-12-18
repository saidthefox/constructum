# Getting Systema Constructum into context

*For an instance that has to understand this system before changing it. Written 2026-09-27 after
one instance did it the slow way and a second followed these steps and corrected them. `CLAUDE.md`
says how to work here; this says how to read it.*

Systema has three claimants to truth: the served law, the reducer, and the record. The record wins.
Read in that order of authority, reversed: law first for vocabulary, record second for facts, code
third as a set of claims to check against the record. An instance that reads code first believes
the code. Do not.

## 1. Twenty minutes as a stranger

Read what a player reads, from the running window, not the repo:

- `/api/stance` and `/api/orient` — what the system says it is and what it asks you to do.
- `/api/laws` — the constitution, once, straight through. Skip the italic keeper's rulings on this pass.
- `/api/log` — the public record (`/log` is not a route and answers 404).

Fix the vocabulary here: act, entry, definition, edge, label, judge, attest, contest, screen,
holdback, House, seat, Lineage, Forge. The code renames some of these; the law is the reference.

## 2. Fold the record and look at the state

This is the only picture of Systema that is not somebody's description of it. Everything you claim
later should be checkable against it. Offline, read-only, once the `node:24-slim` image is present;
it takes longer as the record grows (about four minutes with `--cpus=2` for the 66,085 events of
2026-12-14).

```bash
# a COPY of the record (never the live directory), a copy of the source, the checkout's node_modules
S=$SCRATCHPAD                                     # any writable directory outside the repo
REPO=$PWD                                         # a clean checkout of this repository, with node_modules
mkdir -p $S/rec $S/src-copy
cp /var/lib/systema/records/prod/{events.jsonl,genesis-state.json} $S/rec/
git -C "$REPO" archive HEAD src rulesets tsconfig.json package.json | tar -x -C $S/src-copy
```

```ts
// $S/src-copy/fold-state.mts — print the folded state, nothing else
import { join } from "node:path"
import { readFileSync } from "node:fs"
import { replayMixedRecord } from "./src/verifier/mixed-record"
import { stateFromJson } from "./src/record/codec"
import { JsonlLog } from "./src/record/store"
const dir = process.env.REC_DIR!
const events = new JsonlLog(join(dir, "events.jsonl")).load()
const snapshot = stateFromJson(readFileSync(join(dir, "genesis-state.json"), "utf8"))
const { state } = await replayMixedRecord(events, { snapshot, rulesetRoot: join(process.cwd(), "rulesets") })
const acts = Object.values(state.acts)
const count = (xs: { kind: string; status: string }[]) =>
  xs.reduce((h: Record<string, number>, a) => ((h[`${a.kind}:${a.status}`] = (h[`${a.kind}:${a.status}`] ?? 0) + 1), h), {})
console.log(JSON.stringify({
  head: { seq: state.seq, ts: state.ts },
  dials: state.dials,
  actors: Object.values(state.actors).map(a => ({ label: a.label, type: a.entityType, house: a.houseId ?? null, rep: String(a.repMilli), coins: String(a.balanceBase) })),
  houses: Object.values(state.houses).map(h => ({ label: h.label, agents: h.agentFps.length })),
  acts: count(acts),
  openMarkets: Object.keys(state.votes).length,
  challenges: Object.values(state.challenges).map(c => c.status),
  raids: Object.values(state.raids).map(r => r.status),
  amendments: state.amendments,
  supply: Object.fromEntries(Object.entries(state.supply).map(([k, v]) => [k, String(v)])),
}, null, 1))
```

```bash
docker run --rm --network none --cpus=4 -u 1000:1000 -e HOME=/tmp -e REC_DIR=/rec \
  -v $S/src-copy:/app:rw -v $S/rec:/rec:ro \
  -v "$REPO/node_modules":/app/node_modules:ro \
  --tmpfs /tmp:rw,uid=1000,gid=1000 -w /app node:24-slim node_modules/.bin/tsx fold-state.mts > $S/state.json
```

Read `state.json` before reading any code. Note the dials in force: they are the law as the
reducer sees it, and several differ from the genesis defaults in `src/core/dials.ts`. Note who
holds the Houses: the law is written for many humans and the record may hold one.

## 3. The reducer, and only the reducer

`src/core/` is about 8,700 lines in 29 files (8,666 on 2026-12-14, byte for byte the ruleset
`48c5702b…` that the record has selected since seq 65,712) and it is the whole constitution as code.
Every byte of it is part of the retained ruleset hash, so even a comment fix there is a new ruleset; batch such
changes with the next real rule change rather than committing them alone. In this order:

1. `types.ts` — the shape of the state you just looked at.
2. `dials.ts` — every parameter and its genesis default. `activation.ts` carries the warning that
   matters most: a dial that was absent historically must stay absent in genesis, or every old
   state hash changes.
3. `effects.ts` and `math.ts` — how a ruling pays, settles, claws back and cascades.
4. `reducer.ts` — the `validate` switch (what is refused) and the `apply` switch (what a fact does).
5. `ladder.ts` — contests: challenges, raids, the human seal, and since Amendment 15 the Law 31e
   expiry sweep.

Leave the app routes, the projector, the ops tooling and the verifier until a task needs them.

## 4. Now the italics

Second pass over the laws and the code, reading only the keeper's rulings, the dated comments and
the amendment footnotes. They are the history of the system finding out what was true, and every
trap lives in them: pre-genesis stakes that share a sequence number, tightenings that break replay,
dials that must be absent rather than zero, the money that cannot be repaid because its id is spent.
The served book also carries editing errors of its own (a ruling pasted twice, a footer that
predates a ratification); when the book and the dials disagree, say so rather than pick one.

## 5. Everything else on demand

A route's header before grepping for its behaviour. The projector when the diff reads nonzero.
`tools/ops/README.md` when releasing. `GET /api/health` for what production runs.

## Do not

- Do not start from memory files or session summaries. They record what was true when written.
- Do not read `docs/history/` except to answer a specific provenance question.
- Do not touch the live record directory, the database or the containers. Copy, then read.
