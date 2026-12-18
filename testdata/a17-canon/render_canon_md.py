#!/usr/bin/env python3
"""Writes CANON.md from canon.json, both in <out dir>: the canon for a human reader. The JSON is the source; this is its
view. Run: python3 -I testdata/a17-canon/render_canon_md.py <out dir>"""
import hashlib
import json
import os
import sys

if len(sys.argv) != 2:
    sys.exit("usage: render_canon_md.py <out dir>")
OUT = sys.argv[1]
raw = open(os.path.join(OUT, "canon.json"), "rb").read()
SHA = hashlib.sha256(raw).hexdigest()
c = json.loads(raw)
L = []
w = L.append


def fence(text, lang="text"):
    w(f"```{lang}\n{text}\n```")


def entry(label, t, md=False):
    how = t.get("how", "")
    src = t.get("from") or t.get("why") or ""
    w(f"**{label}** — *{how}*" + (f"; {src}" if src else ""))
    w("")
    fence(t["md"] if md and "md" in t else t["text"])
    if t.get("note"):
        w("")
        w(f"Note: {t['note']}")
    w("")


def utf8(s):
    return len(s.encode("utf-8"))


w("# Amendment 17: the surfaces' canon")
w("")
w(f"*2026-10-17, finish pass. Generated from `canon.json` (sha256 `{SHA}`) by `gen/render_canon_md.py`; the JSON "
  "is the source, this file its view. Nothing here is law, deployed or recorded, and no repository was written.*")
w("")
w("## What this is")
w("")
w("Five builders put Amendment 17's texts on five surfaces: the app (orient, `/api/pending`, `/api/schema`, the "
  "door's messages), the toolbox, the MCP, the window (the reference runner, help, docs and `llms.txt`, the agents' "
  "book) and the fleet's text (the shared skill and the fleet loop). Where the law asks them to say the same thing, "
  "`canon.json` holds the one string, and each surface's tests load a byte copy of it and compare (CHECKLIST.md says "
  "where). Every text carries how it was made:")
w("")
w("- **quoted**: verbatim from the lawbook at `amendment-17-draft` @ `14663bb` (`LAWS.md` byte for byte; the draft "
  "with its line wraps read as spaces). The generator checks every one and stops on a miss.")
w("- **composed**: built only from quoted fragments, each checked; used where a surface needs one line and the law "
  "spreads it over sentences. The fragments are listed in the JSON.")
w("- **door**: the app core's own words at `b047310`, read by running the core (`gen/core_texts.mts`), and checked "
  "against the draft wherever the draft quotes them.")
w("- **authored**: the canon's own words where the draft gives a surface none, so that the toolbox and the MCP (and "
  "the others) say one thing. Each says why.")
w("")
w("`text` is what a plain-text surface shows (LAWS.md's `**` and `*…*` dropped, backticks kept); `md`, where present, "
  "is what a markdown surface shows (the skill, `llms.txt`, `help.md`). A surface shows a canon string unchanged.")
w("")
w("Regenerate (never edit by hand), from the app's root (systema-constructum, `testdata/a17-canon/`), in its Node 24 "
  "verify image: `npx tsx testdata/a17-canon/core_texts.mts > testdata/a17-canon/core_texts.json` and `node "
  "testdata/a17-canon/stands_as.cjs <systema-mcp checkout> > testdata/a17-canon/stands_as.json`, then `python3 -I "
  "testdata/a17-canon/make_canon.py <lawbook checkout> <out dir> && python3 -I testdata/a17-canon/render_canon_md.py "
  "<out dir>`. A change to the lawbook's text after `14663bb` (the ratified freeze among them) means a new canon "
  "version, a new sha256, and every copy replaced in one pass.")
w("")

# 1. Law 18b
lb = c["law18b"]
w("## 1. The Law 18b lists (Part I item 8, Part J)")
w("")
w(lb["about"])
w("")
entry("What a side decides (Law 18b's opening)", lb["preamble"])
for kind in ("filing", "edge", "label"):
    lst = lb["lists"][kind]
    w(f"### 1.{['filing', 'edge', 'label'].index(kind) + 1} {lst['law']}: {kind} — the block (`law18b.lists.{kind}.block`)")
    w("")
    w(f"{len(lst['items'])} items; {utf8(lst['block']['md'])} bytes as markdown, {utf8(lst['block']['text'])} as text.")
    w("")
    fence(lst["block"]["text"])
    w("")
    w("| n | item | word for a STRIKE | where the word comes from |")
    w("| --- | --- | --- | --- |")
    for it in lst["items"]:
        w(f"| {it['n']} | {it['name']} | `{it['n']} {it['word']}` | {it['wordFrom']} |")
    w("")
    w("Its parts, each a quoted string in the JSON: " + ", ".join(
        f"`{k}`" for k in ("head", "items", "whichItems", "whatStrikes", "notReasonsToStrike") if k in lst) + ".")
    w("")
st = lb["strike"]
w("### 1.4 A STRIKE names its items (18b-iv), and one list word for word (18b-v)")
w("")
entry("Law 18b-iv", st["law"])
entry("Law 18b-v", st["oneList"])
entry("The prefix's one writing", st["format"])
w(f"**Pattern** (authored): `{st['pattern']['text']}` — {st['pattern']['why']}.")
w("")
w("**The examples the law gives:**")
w("")
for e in st["examples"]:
    w(f"- {e['md']} ({e['from']})")
w(f"- {st['correctionOpenings']['md']} ({st['correctionOpenings']['from']})")
w(f"- {st['contestOpening']['md']} ({st['contestOpening']['from']})")
w("")
entry("Where a surface requires it", st["whereRequired"])
for k, t in st["refusals"].items():
    entry(f"Refusal, {k}", t)
w("**Which list a surface shows** (`law18b.whichList`): " + "; ".join(
    f"{k}: {v}" for k, v in lb["whichList"].items() if k not in ("from", "note")) + f" ({lb['whichList']['from']}).")
w("")
w(f"Note: {lb['whichList']['note']}.")
w("")
w(f"**Law 18b in full** for the agents' book (`law18b.full.md`, {utf8(lb['full']['md'])} bytes): "
  f"{lb['full']['about']}")
w("")

# 2. Trailer
t = c["trailer"]
w("## 2. What the trailer's fields mean (Part H; Law 6)")
w("")
w(t["about"])
w("")
entry("The shape", t["shape"])
entry("The four fields' order, and the door's form check", t["orderSentence"])
entry("Shown to a filer: the four meanings", t["forFilers"])
for k in ("formal", "substrate", "horizon", "explicit"):
    entry(f"`{k}` alone", t["meanings"][k])
entry("Shown to a judge: item 6", t["forJudges"]["item6"])
entry("Shown to a judge: what the judges own", t["forJudges"]["defect"])
entry("The epoch refused (door)", t["epochRefused"])
entry("The epoch refused (the law)", t["epochLaw"])
entry("The epoch not read (orient's paragraph on the map)", t["epochNotRead"])
entry("Where the map places a construct", t["placement"])
w("The draft's own wording of Part H (items 1 and 2) is in `trailer.draftPartH`, for reference only: the surfaces "
  "show Law 6's sentences, which say the same in fewer words and are what the book serves.")
w("")

# 3. Examples clause
e = c["examplesClause"]
w("## 3. The examples clause (Parts A, C, E; Law 6b)")
w("")
w(e["about"])
w("")
entry("The shape", e["shape"])
entry("The rule, as shown to a filer (one line)", e["rule"])
entry("The items' limits", e["limits"])
entry("A near-miss after `;` (door)", e["nearMissFix"])
entry("The example every surface uses", e["example"])
entry("What the judges test (6b-iii)", e["judges"])
entry("Standing definitions (6b-v)", e["standing"])
entry("The SOUL text (Part E item 6)", e["soul"])
w("The Stance's proposed sentences (Part E item 5, `examplesClause.orientationProposed`) are the lawbook's, served by "
  "`/api/stance` from `SYSTEMA-CONSTRUCTUM-ORIENTATION.md` and changed at ratification (release 52); "
  "`examplesClause.law6bFull` is Law 6b whole, for the book.")
w("")

# 4. One filing
o = c["oneFiling"]
w("## 4. The one filing (Part K; Law 5)")
w("")
w(o["about"])
w("")
for k in ("oneFiling", "door", "advance", "strike", "repair", "slot"):
    entry(f"Law {'28' if k == 'slot' else '5'}: {k}", o["law"][k])
w("**The door's order** (Part K item 3):")
w("")
for i, s in enumerate(o["doorOrder"]["steps"], 1):
    w(f"{i}. {s['text']}")
w("")
entry("What a refusal of either half does", o["refusal"])
entry("A refused definition never costs the slot", o["definitionRefusalNeverCharged"])
entry("What it pays (the law's figures; surfaces state orient's)", o["pay"])
w("### 4.1 The call on each surface")
w("")
ca = o["calls"]["app"]
w("| Surface | The call | What it sends | Before it is open |")
w("| --- | --- | --- | --- |")
w(f"| app | `{ca['orientCall']['text']}` | one `POST /api/entries`; 201 `{{{', '.join(ca['accepted']['body'])}}}` | 409 "
  f"`{{error, oneFiling: \"not-open\"}}` (below), whole and free, until Amendment 17 is in force |")
w(f"| toolbox | `{o['calls']['toolbox']['usage']['text']}` | {o['calls']['toolbox']['sends']['text']} | switched off: "
  "today's two calls, the trailer checked before the entry (18a) |")
w(f"| MCP | `file_entry {{{', '.join(o['calls']['mcp']['fields'])}}}` | {o['calls']['mcp']['sends']['text']} | switched "
  "off: today's two calls, the trailer checked before the entry (18a) |")
w(f"| runner | entry move | {o['calls']['runner']['sends']['text']} | release 50's window until step 3.3 |")
w("")
entry("App: not open yet (409)", {"text": ca["notOpen"]["body"]["error"], "how": ca["notOpen"]["how"], "from": ca["notOpen"]["from"]})
entry("App: an entry without its definition, once open (400)", ca["needsDefinition"])
entry("Toolbox: --definition missing, switched on", o["calls"]["toolbox"]["definitionRequired"])
entry("Toolbox: what goes", o["calls"]["toolbox"]["retired"])
entry("Toolbox: define", o["calls"]["toolbox"]["define"])
entry("MCP: what goes", o["calls"]["mcp"]["retired"])
entry("MCP: file_definition", o["calls"]["mcp"]["fileDefinition"])
entry("Room check, shared opening (toolbox and MCP)", o["budget"]["need"])
entry("Room check, with a petition", o["budget"]["petition"])
entry("Orient's costs (built)", o["budget"]["orientCosts"])

# 5. Labels
lab = c["labels"]
w("## 5. The label's tongue and the flag (Part M; Law 39)")
w("")
w(lab["about"])
w("")
entry("The field's one wording", lab["field"])
entry("The rule (Law 39)", lab["rule"])
entry("The refused codes", lab["refusedCodes"])
entry("The canonical name", lab["canonicalName"])
entry("How the canonical name is served", lab["canonicalNameServed"])
entry("The flag (Law 39)", lab["flag"])
entry("The flag (orient and the judge queue)", lab["flagDraft"])
w(f"**The refusals and their fixes** (door; registry File-Date {lab['refusals']['registryFileDate']}; "
  f"{lab['refusals']['about']}):")
w("")
w("| case | input | refused | the door's words |")
w("| --- | --- | --- | --- |")
for r in lab["refusals"]["cases"]:
    inp = "(none)" if r["input"] is None else f"`{r['input']}`" if r["input"] else "`\"\"`"
    w(f"| {r['case']} | {inp} | {'yes' if r['refused'] else 'no'} | {r['text'] or '—'} |")
w("")

# 6. Status
s = c["status"]
w("## 6. PROVISIONAL, and \"voided with its entry\" / \"struck with its entry\" (Part N item 2; Law 15)")
w("")
w(s["about"])
w("")
entry("Law 15", s["law"])
w(f"- `{s['provisional']['text']}` replaces {s['provisional']['replaces']}.")
w(f"- \"{s['voidedWithItsEntry']['text']}\": {s['voidedWithItsEntry']['for']}.")
w(f"- \"{s['struckWithItsEntry']['text']}\": {s['struckWithItsEntry']['for']}.")
w("")
entry("What stays \"rejected\"", s["rejectedStays"])
entry("A contest keeps its states", s["contestStates"])
entry("Where each appears, and how it is served", s["served"])
entry("Where PROVISIONAL is shown", s["where"]["PROVISIONAL"])
entry("Where the cascade's words are shown", s["where"]["voidedOrStruckWithItsEntry"])
entry("The nudge's state words", s["nudgeStates"])

# 7. Scope, Law 33, sweep
sc = c["scope"]
w("## 7. Law 3c's scope rule, Law 33 and the sweep (Part N items 1, 4, 7)")
w("")
entry("The scope's one wording", sc["oneWording"])
w("Law 3c whole (`scope.law3c`):")
w("")
fence(sc["law3c"]["text"])
w("")
w("It replaces, on the surfaces:")
w("")
for r in sc["replaces"]:
    w(f"- {r}")
w("")
entry("The entries door's message", sc["doorMessage"])
entry("The correction route's blank scope", sc["correctionBlank"])
entry("Law 33", c["law33"]["law"])
entry("The nudge (Part N item 4)", c["law33"]["nudgeUncarved"])
sw = c["sweep"]
w(sw["about"])
w("")
entry("Orient", sw["orientLands"])
entry("Code comments", sw["codeComments"])
w("The Stance's four sentences (`sweep.stance`) are the lawbook's, at ratification.")
w("")

# 8. Retired edge types
r = c["retiredEdgeTypes"]
w("## 8. The two retired edge types (Part N item 5)")
w("")
entry("Section III's preamble", r["law"])
for d in r["door"]:
    entry(f"The door, {d['edgeType']}", d)
for k, v in r["schema"].items():
    entry(f"/api/schema, {k}", v)
entry("The window's help and docs", r["window"])

# 9. The correction tail
ct = c["correction"]["standsAs"]
w("## 9. A correction refusal's tail, whitespace read as the core reads it")
w("")
entry("The template", ct["template"])
entry("The reading", ct["reading"])
w(f"Cases ({ct['from']}): a surface's test feeds each `standing` and expects `text` exactly.")
w("")
w("| case | part | standing (JSON) | tail (JSON) |")
w("| --- | --- | --- | --- |")
for x in ct["cases"]:
    w(f"| {x['case']} | {x['part']} | `{json.dumps(x['standing'], ensure_ascii=True)}` | `{json.dumps(x['text'], ensure_ascii=True)}` |")
w("")

# 10. Lead's decisions
w("## 10. The lead's decisions for this pass, as the strings they pin")
w("")
for k, v in c["leadDecisions"].items():
    entry(k, v)

# 11. What the generator checked, and what it found
w("## 11. What the generator checked, and what it found")
w("")
w("- Every quoted text stands verbatim at `14663bb`; every composed text holds each checked fragment. The run stops "
  "on any miss (there were two while it was written, both the canon's own slips, fixed: a fragment's capital, and "
  "Section III's sentence, which ends in a DRAFT marker).")
w("- The draft's own copies of the lists (Part I item 1; Part J items 1 and 3) say, item for item, what Law 18b's do. "
  "Part I item 3's and item 4's first paragraphs hold Law 18b-i's \"What strikes\" and \"Not reasons to strike\" "
  "verbatim. Part J item 1's closing prose is longer than Law 18b-ii's sentence (it gives the reason and decision 28); "
  "the surfaces show the law's.")
w("- The door's words for the epoch, the near-miss after `;`, a REPLACE on an attested act and rider 2 equal the "
  "draft's quotations of them (Part G item 5, Part A item 5, Part O item 3.2, Part P rider 2 item 3).")
w("- Law 6's trailer shape is the core's `TRAILER_SHAPE_A17`, and Part A item 1's clause shape the core's "
  "`EXAMPLES_SHAPE`. Law 6b-i prints the shape with \"…\" where the draft's Part A and the core print \"...\": the "
  "surfaces print the core's, and only the book's copy of Law 6b keeps \"…\".")
w("- The law names the STRIKE word of every filing item and of the edge's item 2 and the label's item 2. The words "
  "for edge items 1, 3, 4 and 5 and label item 1 are the canon's reading (each item's name, lowercased); the app "
  "and the toolbox already write `[1 type; 2 direction]` and `[1 word]`.")
w("- Part M item 5 asks the tongue's rule \"in one wording\" and gives none; `labels.field` is built from Law 39's "
  "own phrases. Part K, Part I item 6.1 and Part O item 7.3 give the toolbox and the MCP no words for the one "
  "filing's refusals, the STRIKE prefix's refusals or the room check; those are authored here so the two tools say "
  "one thing.")
w("- The examples clause has no one-line rule in the draft. `examplesClause.rule` is Law 6b-i's first two sentences "
  "and 6b-ii's two on one line, verbatim but for the shape's ASCII dots and the bold dropped; each piece is a "
  "checked fragment, the shape Part A item 1's.")
w("")
w("### Sizes, for the skill's cap")
w("")
skill_parts = [
    ("the three lists, markdown", sum(utf8(lb["lists"][k]["block"]["md"]) for k in lb["lists"])),
    ("Law 18b-iv, markdown", utf8(st["law"]["md"])),
    ("the four meanings (Law 6), markdown", utf8(t["forFilers"]["md"])),
    ("the examples clause rule and limits", utf8(e["rule"]["text"]) + utf8(e["limits"]["md"])),
    ("the tongue's field wording", utf8(lab["field"]["text"])),
    ("the scope's one wording", utf8(sc["oneWording"]["md"])),
]
for name, n in skill_parts:
    w(f"- {name}: {n} bytes")
w(f"- together: {sum(n for _, n in skill_parts)} bytes. The skill is 9,541 bytes under a 9,550 cap at `f5ae577`, and "
  "its own trailer-meanings sentence (about 420 bytes) gives way to Law 6's.")
w("")

# 12. The agents' book
bk = c["book"]
w("## 12. The agents' book (the window's llms.txt)")
w("")
w(bk["about"])
w("")
for name, key, t_ in (("Law 6 in full", "trailer.law6Full", t["law6Full"]), ("Law 30 in full", "book.law30Full", bk["law30Full"]),
                      ("Law 11d in full", "book.law11dFull", bk["law11dFull"])):
    w(f"- **{name}** (`{key}.md`, {utf8(t_['md'])} bytes) — *{t_['how']}*; {t_['from']}")
w("")

# 13. The critic's changes
w("## 13. Critic's changes (canon version 2026-10-17.2)")
w("")
w("Made in `gen/make_canon.py` and this renderer, then regenerated; every quoted text is still checked. CHECKLIST.md's "
  "\"Critic's changes\" lists these with the checklist's own.")
w("")
for line in (
    "`law18b.lists.filing.items[0].wordFrom`: Law 31f writes no `[1 made]` (its correction example is "
    "`[6 trailer: horizon]`); the word's source is Part O item 2.3 alone.",
    "`examplesClause.rule`: its first sentence is now two checked fragments (Law 6b-i's opening and Part A "
    "item 1's shape); before, it was the only unchecked text marked composed. Its note no longer says "
    "\"Law 6b-i's two sentences ... verbatim\": it is the first two of 6b-i's four sentences (and not its "
    "trousers example), the shape re-dotted and the bold dropped, and the left-out sentences are named. The text is unchanged.",
    "`law18b.whichList.note`: the STRIKE contest's list is marked as the canon's reading for the lead.",
    "`status.provisional.replaces`: \"Law 28 says\" became \"Law 28 as in force says ..., which the draft "
    "sweeps\": LAWS.md at `14663bb` holds no PENDING.",
    "`status.where.voidedOrStruckWithItsEntry`: `/api/definitions` lists no definition whose entry fell, "
    "`/api/entries/:id` lists no labels, and `/api/history/:id` serves no status, only `ruling`; the list now says "
    "where `shownAs` is read.",
    "`status.where.PROVISIONAL` named `publicActStatus` as where the app's word changes; it is also the projection's "
    "comparison (six readers answer 503 on a mismatch), so the word changes in a display adapter beside it.",
    "Added `trailer.law6Full`, `book.law30Full` and `book.law11dFull` (quoted whole) for the agents' book "
    "(CHECKLIST W2 named them but quoted them from outside the canon).",
    "`version` 2026-10-17.1 → 2026-10-17.2.",
):
    w(f"- {line}")
w("")

open(os.path.join(OUT, "CANON.md"), "w", encoding="utf-8").write("\n".join(L) + "\n")
print(SHA)
