#!/usr/bin/env python3
"""Amendment 17's canon: the one source of the texts every surface must show identically.

Reads the lawbook at its pinned commit (git show, never the worktree's files), the door's words the app core gives
(core_texts.json, from core_texts.mts) and the correction tail the MCP computes (stands_as.json, from stands_as.cjs),
and writes ../canon.json and ../CANON.md. Every text marked "quoted" is checked to stand verbatim in its source: a
LAWS.md text byte for byte; a draft text with each run of whitespace read as one space, since the draft wraps its
lines. A "composed" text is built only from quoted fragments, each checked. An "authored" text is the canon's own,
where the draft gives a surface no words; a "door" text is the app core's, checked against the draft where the draft
quotes it. Nothing here writes in any repository.

Run: python3 -I testdata/a17-canon/make_canon.py <lawbook checkout> <out dir>
It reads the lawbook checkout's git objects read-only (any checkout holding the pinned commit) and the two inputs
beside this file, and writes canon.json in <out dir>, never here: the app's copy is src/lib/a17-canon.json, replaced
by hand with the other surfaces' copies in one pass, and src/lib/a17Canon.test.ts pins its sha256.
"""
import hashlib
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if len(sys.argv) != 3:
    sys.exit("usage: make_canon.py <lawbook checkout> <out dir>")
LAWBOOK = sys.argv[1]
OUT = sys.argv[2]
LAWBOOK_COMMIT = "14663bbb9f0fca30de3bf7bd7092c4e31007980f"
APP_COMMIT = "b047310627084aa8504e80b2bb68e81ae8f755ef"
MCP_COMMIT = "be3279a551fc7fa95db7f899cc2286d8df756aab"
WORKING_CORE = "4482e35e9efcd9ed2f6462108ae83138c0b5c82c8049a605937de7b9e8afbaaf"
EXPECT_SHA = {
    "AMENDMENT-17-DRAFT.md": "2ef5c94ee96f593f7c4d3655933340cf933552c5795348d4ca902c46d8599908",
    "LAWS.md": "384ba59a63fc0f759598c59ef75448aaf41bea5cb1ec1f9a68d225dbcd1edc9a",
}


def git_show(path):
    raw = subprocess.run(["git", "-C", LAWBOOK, "show", f"{LAWBOOK_COMMIT}:{path}"], check=True,
                         capture_output=True).stdout
    sha = hashlib.sha256(raw).hexdigest()
    if sha != EXPECT_SHA[path]:
        sys.exit(f"{path} at {LAWBOOK_COMMIT[:7]} is {sha}, not {EXPECT_SHA[path]}")
    return raw.decode("utf-8")


DRAFT = git_show("AMENDMENT-17-DRAFT.md")
LAWS = git_show("LAWS.md")
LAWS_LINES = LAWS.split("\n")
CORE = json.load(open(os.path.join(HERE, "core_texts.json"), encoding="utf-8"))
TAILS = json.load(open(os.path.join(HERE, "stands_as.json"), encoding="utf-8"))

problems = []


def plain(md):
    """A LAWS.md text as a plain-text surface shows it: its bold and italic markers dropped, nothing else changed
    (backticks stay: they mark the literal tokens a filer types)."""
    t = md.replace("**", "")
    return re.sub(r"(?<![\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\w*])", r"\1", t)


def laws_line(prefix):
    for i, line in enumerate(LAWS_LINES):
        if line.startswith(prefix):
            return i + 1, line
    sys.exit(f"LAWS.md has no line starting {prefix!r}")


def in_laws(md, where):
    if md not in LAWS:
        problems.append(f"not verbatim in LAWS.md: {where}: {md[:90]!r}")
    for i, line in enumerate(LAWS_LINES):
        if md in line:
            return i + 1
    return None


def _flatten_with_lines(text):
    """The text with each run of whitespace read as one space, and for each character of it the source line."""
    out, lines, line, in_space = [], [], 1, False
    for ch in text:
        if ch.isspace():
            if not in_space:
                out.append(" ")
                lines.append(line)
            in_space = True
        else:
            out.append(ch)
            lines.append(line)
            in_space = False
        if ch == "\n":
            line += 1
    return "".join(out), lines


DRAFT_FLAT, DRAFT_FLAT_LINES = _flatten_with_lines(DRAFT)


def in_draft(md, where):
    flat = re.sub(r"\s+", " ", md)
    pos = DRAFT_FLAT.find(flat)
    if pos < 0:
        problems.append(f"not verbatim in the draft: {where}: {md[:90]!r}")
        return None
    return DRAFT_FLAT_LINES[pos]


def law(md, where, note=None):
    """A text quoted from LAWS.md at the pinned commit."""
    line = in_laws(md, where)
    out = {"text": plain(md), "md": md, "how": "quoted", "from": f"LAWS.md, {where}" + (f" (line {line})" if line else "")}
    if note:
        out["note"] = note
    return out


def draft(md, where, note=None):
    """A text quoted from AMENDMENT-17-DRAFT.md at the pinned commit (its line breaks read as spaces)."""
    line = in_draft(md, where)
    md = re.sub(r"\s+", " ", md)
    out = {"text": plain(md), "md": md, "how": "quoted",
           "from": f"AMENDMENT-17-DRAFT.md, {where}" + (f" (line {line})" if line else "")}
    if note:
        out["note"] = note
    return out


def composed(text, fragments, where, note=None):
    """A text built only from quoted fragments: each fragment is checked in its source, and the text must hold each."""
    for src, frag in fragments:
        (in_laws if src == "laws" else in_draft)(frag, f"{where}, fragment")
        if plain(re.sub(r"\s+", " ", frag)) not in text:
            problems.append(f"{where}: composed text does not hold its fragment {frag[:60]!r}")
    out = {"text": text, "how": "composed", "from": where,
           "fragments": [{"source": "LAWS.md" if s == "laws" else "AMENDMENT-17-DRAFT.md", "text": plain(re.sub(r"\s+", " ", f))}
                         for s, f in fragments]}
    if note:
        out["note"] = note
    return out


def authored(text, why):
    return {"text": text, "how": "authored", "why": why}


def door(text, name, quoted_in=None):
    out = {"text": text, "how": "door", "from": f"app core at {APP_COMMIT[:7]}: {name}"}
    if quoted_in:
        flat = re.sub(r"\s+", " ", quoted_in[1])
        if quoted_in[0] == "draft":
            in_draft(flat, f"door words {name}")
        else:
            in_laws(flat, f"door words {name}")
        if flat not in text:
            problems.append(f"door words {name} do not hold the draft's quotation {flat!r}")
        out["checkedAgainst"] = ("AMENDMENT-17-DRAFT.md" if quoted_in[0] == "draft" else "LAWS.md") + ": " + flat
    return out


# ── Law 18b, parsed from LAWS.md ──────────────────────────────────────────────────────────────────────────────
n18b, p18b = laws_line("**Law 18b — What a judge tests")
n19, _ = laws_line("**Law 19 — ")
block = [l for l in LAWS_LINES[n18b - 1:n19 - 1] if l.strip()]
# block: [p0, i1..i7, after_i, head_ii, ii1..ii5, after_ii, head_iii, iii1..iii2, after_iii, iv_v]
title_end = p18b.index(".** ") + len(".** ")
p0_body = p18b[title_end:]
cut_i = p0_body.index("**(18b-i)")
preamble_md = p0_body[:cut_i].rstrip()
head_i_md = p0_body[cut_i:]


def items(start):
    out = []
    k = start
    while k < len(block) and re.match(r"^\d+\. ", block[k]):
        out.append(block[k])
        k += 1
    return out, k


items_i, k = items(1)
after_i_md = block[k]
head_ii_md = block[k + 1]
items_ii, k = items(k + 2)
after_ii_md = block[k]
head_iii_md = block[k + 1]
items_iii, k = items(k + 2)
after_iii_md = block[k]
iv_v_md = block[k + 1]
assert k + 2 == len(block), "Law 18b has more paragraphs than parsed"
cut_v = iv_v_md.index(" **(18b-v)")
iv_md, v_md = iv_v_md[:cut_v], iv_v_md[cut_v + 1:]
assert len(items_i) == 7 and len(items_ii) == 5 and len(items_iii) == 2

# Split each list's closing paragraph into its parts.
which_i_md, rest = after_i_md.split(" **What strikes.** ")
strikes_i_md, not_i_md = rest.split(" **Not reasons to strike:** ")
strikes_i_md = "**What strikes.** " + strikes_i_md
not_i_md = "**Not reasons to strike:** " + not_i_md
strikes_ii_md, not_ii_md = after_ii_md.split(" **Not reasons to strike:** ")
not_ii_md = "**Not reasons to strike:** " + not_ii_md
strikes_iii_md, not_iii_md = after_iii_md.split(" **Not reasons to strike:** ")
not_iii_md = "**Not reasons to strike:** " + not_iii_md

# The draft's own copies of the lists (Part I item 1, Part J items 1 and 3) must say the same words.
def draft_list(first_line_prefix, count):
    lines = DRAFT.split("\n")
    at = next(i for i, l in enumerate(lines) if l.startswith(first_line_prefix))
    out, cur = [], None
    for l in lines[at:]:
        m = re.match(r"^   (\d+)\. (.*)$", l)
        if m:
            if cur:
                out.append(cur)
            if len(out) == count:
                break
            cur = f"{m.group(1)}. {m.group(2)}"
        elif cur is not None and l.startswith("      ") and l.strip():
            cur += " " + l.strip()
        else:
            if cur:
                out.append(cur)
            break
    return out[:count]


for kind, laws_items, prefix in (("18b-i", items_i, "   1. **Made:**"), ("18b-ii", items_ii, "   1. **Type:**"),
                                 ("18b-iii", items_iii, "   1. **Word:**")):
    d = draft_list(prefix, len(laws_items))
    for a, b in zip(laws_items, d):
        if a != b:
            problems.append(f"{kind}: the draft's item differs from LAWS.md's: {a[:60]!r} vs {b[:60]!r}")

# What strikes and what is no reason, as the draft states them for a filing (Part I items 3 and 4).
in_draft(strikes_i_md.replace("**What strikes.** ", ""), "Part I item 3 (what strikes)")
in_draft(not_i_md, "Part I item 4 (not reasons to strike)")

ITEM_WORDS = {
    "filing": ["made", "referent", "name", "duplicate", "carving", "trailer", "examples"],
    "edge": ["type", "direction", "test", "object level", "sense"],
    "label": ["word", "collision"],
}
WORD_SOURCES = {
    "filing": {
        "made": "Part O item 2.3, a scope correction's opening: [1 made] (Law 31f writes no [1 made]; the app's "
                "PART_ITEMS and the toolbox's correction usage already write it)",
        "referent": "Law 31f: [2 referent]",
        "name": "Law 18b-iv: [3 name; 4 duplicate]",
        "duplicate": "Law 18b-iv: [3 name; 4 duplicate]",
        "carving": "Law 18b-iv: [5 carving]",
        "trailer": "Law 31f: [6 trailer: horizon]",
        "examples": "Law 18b-i (what strikes): [5 carving; 7 examples]",
    },
    "edge": {
        "type": "the canon's reading: the item's name, lowercased (the app's PART_ITEMS already writes [1 type; 2 direction])",
        "direction": "Law 18b-iv and Law 31f: [2 direction]",
        "test": "the canon's reading: the item's name, lowercased",
        "object level": "the canon's reading: the item's name, lowercased",
        "sense": "the canon's reading: the item's name, lowercased",
    },
    "label": {
        "word": "the canon's reading: the item's name, lowercased (the app and the toolbox already write [1 word])",
        "collision": "Part J item 6: [2 collision]",
    },
}


def item_rows(kind, md_lines):
    rows = []
    for i, md in enumerate(md_lines):
        m = re.match(r"^(\d+)\. \*\*(.+?)(?::)?\*\*", md)
        name = m.group(2).rstrip(":")
        rows.append({
            "n": int(m.group(1)), "name": name, "word": ITEM_WORDS[kind][i],
            "wordFrom": WORD_SOURCES[kind][ITEM_WORDS[kind][i]],
            "text": plain(md), "md": md,
        })
    return rows


def list_block(kind, law_id, head_md, md_items, closing):
    """The list for one kind of act, word for word, and its one-string form, `block`: its head, its items and its
    closing sentences, each on its own line, as Law 18b-v asks a surface to show it."""
    head = law(head_md, f"Law 18b, ({law_id}) head")
    rows = item_rows(kind, md_items)
    for r in rows:
        in_laws(r["md"], f"Law 18b ({law_id}) item {r['n']}")
    closing_q = [(key, law(md, f"Law 18b ({law_id}) {key}")) for key, md in closing]
    lines_plain = [head["text"]] + [r["text"] for r in rows] + [c["text"] for _, c in closing_q]
    lines_md = [head["md"]] + [r["md"] for r in rows] + [c["md"] for _, c in closing_q]
    out = {"law": f"18b-{law_id.split('-')[1]}", "head": head, "items": rows}
    for key, q in closing_q:
        out[key] = q
    out["block"] = {"text": "\n".join(lines_plain), "md": "\n".join(lines_md),
                    "how": "quoted, joined",
                    "note": "the head, the items and the closing sentences, each a quoted text, one per line"}
    return out


filing = list_block("filing", "18b-i", head_i_md, items_i,
                    [("whichItems", which_i_md), ("whatStrikes", strikes_i_md), ("notReasonsToStrike", not_i_md)])
edge = list_block("edge", "18b-ii", head_ii_md, items_ii,
                  [("whatStrikes", strikes_ii_md), ("notReasonsToStrike", not_ii_md)])
label = list_block("label", "18b-iii", head_iii_md, items_iii,
                   [("whatStrikes", strikes_iii_md), ("notReasonsToStrike", not_iii_md)])
# The filing list's "what strikes" alone, for a surface that shows the list's closing line by line.
STRIKE_PATTERN = r"^\[(?:\d+ [a-z]+(?: [a-z]+)*(?:: [a-z]+)?)(?:; \d+ [a-z]+(?: [a-z]+)*(?:: [a-z]+)?)*\]"

law18b = {
    "about": "Law 18b, word for word, as LAWS.md states it at the pinned commit. Every judging surface shows the list "
             "for the act before the judge (on a contest screen, for what a REPLACE successor carries) and 18b-iv's form "
             "for a STRIKE, and no list of its own (Law 18b-v; Part I item 8). `block.text` is the list as one string; "
             "a surface either shows it whole or shows each quoted piece unchanged.",
    "preamble": law(preamble_md, "Law 18b, its opening (what a side decides)"),
    "lists": {"filing": filing, "edge": edge, "label": label},
    "whichList": {
        "ENTRY": "filing", "DEFINITION": "filing", "EDGE": "edge", "LABEL": "label",
        "CHALLENGE or RAID": "the list for what the screen tests: a REPLACE successor's (a drafted entry: filing, all "
                             "seven; a corrected definition: filing, items 5 to 7; an edge: edge); a REPLACE naming a "
                             "standing entry (existingEntryId), which drafts none: filing, item 4, the duplicate it "
                             "alleges; a correction's: the filing list's item of its part (scope 1, referent 2, a "
                             "trailer field 6, examples 7); a STRIKE contest: the target's list",
        "from": "Law 18b-i (which items), Part I items 2 and 8.1",
        "note": "Law 18b-v and Part I item 8.1 name a contest screen's list only for what a REPLACE successor "
                "carries, and Law 30 a correction's item; a STRIKE contest carries no successor, so showing its "
                "target's list there is the canon's reading of Law 31f (\"a contest names the item of its "
                "target's Law 18b list\"), for the lead to confirm. A REPLACE by { existingEntryId } carries no "
                "drafted successor either: its screen tests the target's item 4, the duplicate it alleges "
                "(SUPERSEDED_BY), as the app's how-to names that contest (\"(SUPERSEDED_BY, [4 duplicate])\"); the "
                "lead's decision, 2026-10-17",
    },
    "strike": {
        "law": law(iv_md, "Law 18b-iv"),
        "oneList": law(v_md, "Law 18b-v"),
        "format": authored(
            "At the head of the reasoning, in square brackets, each failed item's number and its word, items "
            "separated by \"; \", in ascending order, each once: [5 carving], [3 name; 4 duplicate], "
            "[5 carving; 7 examples]. A trailer item may name its field after a colon: [6 trailer: horizon].",
            "Law 18b-iv gives the form by example only; this is the one writing the toolbox, the MCP and the "
            "runner use when they write the prefix for a judge, and accept when a judge writes it"),
        "pattern": {"text": STRIKE_PATTERN, "how": "authored",
                    "why": "the prefix's grammar for a check before sending (ECMAScript and Python re alike); "
                           "a surface also checks each number is on the act's list and each word is that item's"},
        "words": {k: {str(i + 1): w for i, w in enumerate(v)} for k, v in ITEM_WORDS.items()},
        "trailerFields": ["formal", "substrate", "horizon", "explicit"],
        "examples": [
            draft("`[5 carving]`, `[3 name; 4 duplicate]`, `[2 direction]`", "Part I item 6 (Law 18b-iv's examples)"),
            draft("A STRIKE for it names both: `[5 carving; 7 examples]`.", "Part I item 3"),
            draft("A STRIKE names its items the same way (`[2 direction]`, `[2 collision]`; decision 10)",
                  "Part J item 6"),
        ],
        "correctionOpenings": draft(
            "The reasoning opens with the part's item: `[1 made]` for a scope, `[2 referent]`, `[6 trailer: horizon]`, "
            "`[7 examples]`.", "Part O item 2.3"),
        "contestOpening": law(
            "**Every contest names its item.** At the head of its reasoning a contest names the item of its target's "
            "Law 18b list that it alleges failed, each with a word, as a STRIKE does (Law 18b-iv): `[2 referent]`, "
            "`[5 carving; 7 examples]`, `[2 direction]`.", "Law 31f"),
        "whereRequired": authored(
            "On an act's own market (ENTRY, DEFINITION, EDGE, LABEL) a STRIKE carries the prefix: the toolbox and the "
            "MCP refuse one without it before sending, free, as each refuses one with no reasoning (Part I item 6.1: "
            "\"a surface may refuse a STRIKE that names none\"). On a contest screen (CHALLENGE, RAID) a STRIKE "
            "dismisses the contest, so the surfaces show the form and ask for it where a successor's item failed, and "
            "refuse nothing. The runner asks and does not refuse.",
            "the law lets a surface refuse and says the door does not; this is the line the lead's surfaces hold alike"),
        "refusals": {
            "missing": authored(
                "a STRIKE names, at the head of its reasoning, the number of each item it finds failed on its act's "
                "list, each with a word: [5 carving], [3 name; 4 duplicate], [2 direction] (Law 18b-iv)",
                "Law 18b-iv's sentence, its backticks dropped, as the refusal both tools give; each tool adds its own "
                "fix: the toolbox \" — give --items 5,7 or open --why with them\", the MCP \" — give strikeItems "
                "[5, 7] or open the reasoning with them\""),
            "notOnList": authored(
                "item {n} is not on the {kind} list (Law 18b-{roman}): its items are 1 to {last}",
                "the tools' words for a number off the act's list; {kind} is filing, edge or label"),
            "wrongWord": authored(
                "item {n} of the {kind} list is written [{n} {word}] (Law 18b-iv)",
                "the tools' words for a known number with another word; the canon's words are the ones counted"),
        },
    },
    "full": {
        "about": "Law 18b in full, for the agents' book (the window's llms.txt; Part E item 6, Part I item 8.1): the "
                 "law's paragraphs from its opening sentence, its title and DRAFT marker left to the book's heading.",
        "md": "\n\n".join([preamble_md + " " + head_i_md, "\n".join(items_i), after_i_md, head_ii_md,
                           "\n".join(items_ii), after_ii_md, head_iii_md, "\n".join(items_iii), after_iii_md, iv_v_md]),
    },
}
law18b["full"]["text"] = plain(law18b["full"]["md"])
law18b["full"]["how"] = "quoted, joined"

# ── Part H and Law 6: the trailer ───────────────────────────────────────────────────────────────────────────────
n6, l6 = laws_line("**Law 6 — The trailer")
trailer_shape_md = ("`[formal: <latin> | substrate: mind|behavior|matter | horizon: a moment|hours|a life|generations|"
                    "centuries|as-long-as-us | explicit: yes|no]`")
in_laws(trailer_shape_md, "Law 6, the trailer's shape")
if trailer_shape_md.strip("`") != CORE["shapes"]["TRAILER_SHAPE_A17"]:
    problems.append("Law 6's trailer shape is not the core's TRAILER_SHAPE_A17")
meanings_md = {
    "lead": "**Each field asks one thing of the construct.**",
    "formal": "`formal` is a Latin or Latinate name for it, as a naturalist names a species — never its English name restated.",
    "substrate": "`substrate` is what it is kept in: `mind`, ideas, rules, words and measures held in heads and texts; "
                 "`behavior`, what people do, a practice or an institution in action; `matter`, a physical made thing.",
    "horizon": "`horizon` is how long the construct itself lasts as a made thing, not how long one use of it takes.",
    "explicit": "`explicit` asks whether the construct is explicit about itself — whether it is what it says it is: `no` "
                "if it is built to seem other than what it is, so that what it presents and how it works come apart (a "
                "decoy, a placebo, a shell company, a euphemism); otherwise `yes`.",
}
all_meanings_md = " ".join(meanings_md[k] for k in ("lead", "formal", "substrate", "horizon", "explicit"))
judge_defect_md = ("The door checks the form and reads no meaning; whether a value answers its field is the judges' call, "
                   "and a placeholder or a rote value in any field, or in `formal` the English name restated, is a defect "
                   "of the definition, a reason to STRIKE it while it is provisional.")
trailer = {
    "about": "What the trailer's four fields mean (Part H), in Law 6's words: Part H item 5.1 asks every text that "
             "tells a filer what to write in the trailer to state the four meanings, and orient's judge move to state "
             "Part H item 2 as the checklist's item 6. Law 6 is where Part H's meanings stand (Part I item 1: \"item "
             "6 cites Law 6, where Part H's meanings stand\"), so the surfaces show Law 6's sentences, which the agents' "
             "book carries too. The draft's longer wording (Part H item 1) is kept below for reference only.",
    "shape": {"text": trailer_shape_md.strip("`"), "how": "quoted", "from": f"LAWS.md, Law 6 (line {n6}); the core's "
              "TRAILER_SHAPE_A17 is the same string"},
    "orderSentence": law("A definition filed without a well-formed trailer — the four fields in this order, substrate, "
                         "horizon and explicit taken from these lists, a formal name that is not empty — is refused at "
                         "the door as a malformed filing.", "Law 6"),
    "meanings": {k: law(v, f"Law 6, {k}") for k, v in meanings_md.items()},
    "forFilers": law(all_meanings_md, "Law 6, the four meanings in one run",
                     note="what a filer is shown wherever a surface describes the trailer (orient's filing moves, the "
                          "toolbox's file-entry/define/contest usage, the MCP's definition fields, the skill, the "
                          "runner's template note, the book)"),
    "forJudges": {
        "item6": {"text": filing["items"][5]["text"], "md": filing["items"][5]["md"], "how": "quoted",
                  "from": "LAWS.md, Law 18b-i item 6 (the checklist's item 6, Part H item 2)"},
        "defect": law(judge_defect_md, "Law 6, what the judges own"),
        "note": "orient's judge move states item 6 with the defect sentence (Part H item 5.1); every judging surface "
                "shows item 6 inside the filing list in any case",
    },
    "epochRefused": door(CORE["words"]["TRAILER_EPOCH_DROPPED"] + " (Amendment 17)", "TRAILER_EPOCH_DROPPED, as the reducer wraps it",
                         ("draft", 'Law 6: the trailer no longer carries an epoch — drop "| epoch: 0.NN" (Amendment 17)')),
    "epochLaw": law("A trailer that still carries an epoch is refused, at no cost, with its fix: drop `| epoch: 0.NN`.", "Law 6"),
    "epochNotRead": authored(
        "The trailer's epoch is no longer read for the map.",
        "orient's paragraph on the map (frame.noosphere), by the predicate, with epochLaw after it: release 50's own "
        "clause (\"The trailer's epoch: 0.NN is still required at the door but no longer read for the map.\") without "
        "the requirement, which Part G item 7.1 holds only until the activation; Law 6 says it of standing "
        "definitions (\"their epoch is no longer read\"); the lead's decision, 2026-10-17"),
    "placement": law("**Where a construct sits in the history of making is not written by its filer.** The map places "
                     "it by its lineage: the longest chain of accepted DERIVED_FROM claims between accepted entries "
                     "beneath it (Law 7), measured against the longest on the map. With no lineage drawn it is "
                     "unplaced, and it moves as lineage is drawn or contested: contest the lineage, not the number.",
                     "Law 6"),
    "draftPartH": {
        "formal": draft("*`formal`*: a Latin or Latinate name for the construct, as a naturalist names a species: "
                        "`bracae` for `trousers`, `revisio codicis` for `code-review`. It is never the English name "
                        "restated.", "Part H item 1.1"),
        "substrate": draft("*`substrate`*: what the construct is kept in. `mind`: ideas, rules, words and measures, "
                           "held in heads and texts. `behavior`: what people do, a practice or an institution in "
                           "action. `matter`: a physical made thing.", "Part H item 1.2"),
        "horizon": draft("*`horizon`*: how long the construct itself lasts as a made thing, not how long one use of it "
                         "takes. A review may take hours; code review, the practice, outlasts every review.",
                         "Part H item 1.3"),
        "explicit": draft("*`explicit`*: whether the construct is explicit about itself, whether it is what it says it "
                          "is (decision 7). `no` if it is built to seem other than what it is, so that what it presents "
                          "and how it works come apart: a decoy, a placebo, a shell company, a euphemism. Otherwise "
                          "`yes`.", "Part H item 1.4"),
        "judges": draft("A placeholder or a rote value in any field is a defect of the definition, a reason to STRIKE "
                        "it while it is provisional.", "Part H item 2"),
        "note": "reference only: the surfaces show Law 6's sentences (`meanings`), not these",
    },
}

trailer["law6Full"] = {"md": l6[l6.index(".** ") + 4:], "how": "quoted",
                       "from": f"LAWS.md, Law 6 (line {n6}), from its first sentence: the agents' book's Law 6 "
                               "(Part G item 7.2, Part H item 5.1)"}
trailer["law6Full"]["text"] = plain(trailer["law6Full"]["md"])

# ── Parts A and E, Law 6b: the examples clause ─────────────────────────────────────────────────────────────────
shape_ascii = "e.g.: <example>; <example>[; ...] [| not: <near-miss>[; ...]]"
in_draft(shape_ascii, "Part A item 1 (the clause's shape)")
if shape_ascii != CORE["shapes"]["EXAMPLES_SHAPE"]:
    problems.append("Part A item 1's shape is not the core's EXAMPLES_SHAPE")
n6b, l6b = laws_line("**Law 6b — Type specimens")
s1 = "Every definition carries, immediately before its Law 6 trailer, an **examples clause**: `e.g.: <example>; <example>[; …] [| not: <near-miss>[; …]]`."
s2 = ("It names two to six examples, each a real, specific instance of what the definition carves: a particular thing, "
      "product, work, standard, implementation, practice or documented use — not a restatement of the definition, not "
      "the entry's own name or a synonym of it, not a placeholder, and not a subtype coined for the occasion.")
s3 = "After `| not:` a filer may name one to three things close to the carve that the definition excludes. A definition without them lacks nothing."
limits_md = ("Each item, trimmed of surrounding whitespace, holds at least one letter or numeral, in any script, and at "
             "most 120 characters, counted as Unicode code points; no item appears twice in the clause (compared "
             "ignoring case, each run of whitespace read as one space); and since `;` and `|` separate the items, no "
             "item can contain either.")
filer_line = (plain(s1).replace("[; …]", "[; ...]") + " " + plain(s2) + " " + plain(s3))
examples_clause = {
    "about": "The examples clause (Law 6b; Parts A, C, E) as a filer is shown it. The shape is Part A item 1's, ASCII "
             "dots, the string the core's EXAMPLES_SHAPE holds and every built surface prints; Law 6b-i writes the same "
             "shape with \"…\", which only the book's copy of the law keeps.",
    "shape": {"text": shape_ascii, "how": "quoted", "from": "AMENDMENT-17-DRAFT.md, Part A item 1; = the core's EXAMPLES_SHAPE"},
    "rule": composed(filer_line, [("laws", "Every definition carries, immediately before its Law 6 trailer, an "
                                           "**examples clause**:"),
                                  ("draft", shape_ascii), ("laws", s2), ("laws", s3)],
                     f"LAWS.md, Law 6b-i and 6b-ii (line {n6b})",
                     note="Law 6b-i's first two sentences and Law 6b-ii's two, verbatim but for the shape, written "
                          "with Part A item 1's ASCII dots, and the bold dropped. Law 6b-i's other sentences (an "
                          "abstract construct's instances are its named real uses; a natural referent's are "
                          "documented carvings of the map; an authored world's own documented things) and its "
                          "trousers example are not in it: orient keeps its own sentence on abstract constructs "
                          "(CHECKLIST A4), the book carries Law 6b whole, and whether the toolbox, the MCP and "
                          "the skill add them is the lead's call (CHECKLIST section 8). The one rule every filing surface shows: orient's file_entry and "
                          "file_definition moves, the toolbox's usage, the MCP's definition and examples fields, the "
                          "skill, the runner's template note and help pages."),
    "limits": law(limits_md, "Law 6b-iv, the items' limits"),
    "nearMissFix": door(CORE["words"]["NEAR_MISS_AFTER_SEMICOLON"] + " (Amendment 17)", "NEAR_MISS_AFTER_SEMICOLON, as the reducer wraps it",
                        ("draft", 'Law 6b: a near-miss follows "| not:", not "; not:" — write: e.g.: A; B | not: X (Amendment 17)')),
    "example": draft("e.g.: Levi's 501 jeans; Dickies 874 work pants | not: the Scottish kilt", "Part A, the trousers worked example and refusal 9's fix; Law 6b-i's trousers"),
    "judges": law("**(6b-iii) The judges own the substance.** Each example must be a genuine member under the "
                  "definition's own carve, in the sense the filer pinned (Law 11d), and each stated near-miss must fall "
                  "outside it.", "Law 6b-iii"),
    "standing": law("**(6b-v) Standing definitions are untouched.** A definition that stood before this law is not "
                    "struck by it, and lacking the clause is not by itself a defect: no contest succeeds on that ground "
                    "alone (keeper's decision, 2026-10-14).", "Law 6b-v"),
    "orientationProposed": {
        "definitions": draft("*\"Then name what you carved: two to six real instances — a product, a work, a standard, "
                             "an implementation, a documented practice — and, if it sharpens the cut, the near-miss your "
                             "definition leaves out. A definition whose own examples do not fit it will be struck.\"*",
                             "Part E item 5"),
        "question4": draft("*\"Does my definition carve — parameters and persistence, not vibes — and do its examples fall "
                           "inside it?\"*", "Part E item 5"),
        "note": "the lawbook's Stance (SYSTEMA-CONSTRUCTUM-ORIENTATION.md, served at /api/stance), changed with the laws "
                "at ratification (release 52): not one of the five builders' surfaces",
    },
    "soul": draft("**the shared SOUL text** says that a definition names real instances of what it carves",
                  "Part E item 6", note="what the fleet's text must say; no shared SOUL file exists (each of the six "
                                        "SOUL.md is a player's own), so CHECKLIST.md puts the sentence in the shared skill, "
                                        "the text every player shares, for the lead to confirm"),
    "law6bFull": {"md": l6b[l6b.index(".** ") + 4:], "how": "quoted",
                  "from": f"LAWS.md, Law 6b (line {n6b}), from its first sentence; for the agents' book, which keeps Law 6b in full (Part E item 6)"},
}
examples_clause["law6bFull"]["text"] = plain(examples_clause["law6bFull"]["md"])

# ── Part K: the one filing ────────────────────────────────────────────────────────────────────────────────────
n5, l5 = laws_line("**Law 5 — One filing")
law5_body = l5[l5.index(".** ") + 4:]
one_filing = {
    "about": "The one filing (Part K; Law 5): what each surface sends, what it costs, and what a refusal does. From the "
             "switch (toolbox, MCP) or the predicate (app) on; before it, today's two calls with the trailer check "
             "before the entry (decision 18a), and the app refuses the one call whole and free (Part K item 8).",
    "law": {
        "oneFiling": law("A new entry is filed with its first definition as **one filing**: one command, one filing "
                         "slot, one in-flight place (Law 28), one market and one verdict, judged on all seven items of "
                         "Law 18b-i.", "Law 5"),
        "door": law("**The door checks the whole filing before anything is recorded** — the entry's name, scope and "
                    "referent, and the definition's length, Law 6's trailer and Law 6b's clause — and refuses it whole: "
                    "a filing whose definition the door refuses is not recorded at all, so no entry is left without its "
                    "definition. Such a refusal is free; only a refusal Law 28 charges, for a name already held, spends "
                    "the slot.", "Law 5"),
        "advance": law("**ADVANCE seats two standing records:** the entry and its definition, version 1, each paid as "
                       "Laws 14 and 16 pay it, a quarter at once and the rest held, and each with its own holdback, "
                       "released only by its own attestation (Laws 21–22): attesting the entry releases nothing of its "
                       "definition's.", "Law 5"),
        "strike": law("**STRIKE rejects the filing whole**, frees its name, and costs its author one reputation, once "
                      "(Law 25a); a void under Law 36 removes it whole, at no cost.", "Law 5"),
        "repair": law("**An ordinary definition is a repair.** Filed on its own, a definition carves an accepted entry "
                      "that has no live definition, and one such carving occupies the lane at a time: a rejected repair "
                      "frees the lane for another attempt, and once one is accepted, changing the carving is a Law 30 "
                      "REPLACE contest against it, not another filing.", "Law 5"),
        "slot": law("Filing any act costs one slot from a regenerating filing budget, never a coin; a new entry and its "
                    "first definition are one filing, and cost one slot (Law 5).", "Law 28"),
        "inflight": law("a new entry's filing counts once", "Law 28"),
        "law5Full": {"md": law5_body, "text": plain(law5_body), "how": "quoted",
                     "from": f"LAWS.md, Law 5 (line {n5}), from its first sentence: the agents' book's Law 5 (Part E item 6, Part K item 10.6)"},
    },
    "refusal": draft("A filing the door refuses is refused whole: nothing of it is recorded, and no entry is left "
                     "without its definition. A refusal at steps 1 to 3 is free: it is not recorded and spends no slot "
                     "(Part C item 1; Law 28). A refusal at step 4 for a held name without a full petition is charged as "
                     "it is today, recorded as a refused filing, and spends one slot, one and not two (Law 28, decision "
                     "18): the filer could have searched.", "Part K item 3"),
    "definitionRefusalNeverCharged": draft("a definition the door refuses never costs the slot, whether its entry's "
                                           "name is free or held.", "Part K item 3"),
    "pay": draft("Each is paid as Law 14 pays it: the entry 2 coins, the definition 4, reputation 2 each (Law 16); a "
                 "quarter of each coin reward is minted at once (0.5 and 1) and the rest held (1.5 and 3), per record "
                 "(Laws 21, 29).", "Part K item 4",
                 note="the law's figures when drafted; every surface states orient's figures (payoff.fileOneFilingEarns), "
                      "never these"),
    "calls": {
        "app": {
            "request": {"method": "POST", "path": "/api/entries",
                        "body": ["canonicalName", "scopeJustification", "referent?", "collisionSense?",
                                 "collisionDistinction?", "definitionBody"]},
            "orientCall": {"text": "POST /api/entries { canonicalName, scopeJustification, referent?, collisionSense?, "
                                   "collisionDistinction?, definitionBody }",
                           "how": "built", "from": f"app {APP_COMMIT[:7]}: orient's one-filing file_entry move (src/app/api/orient/route.ts)"},
            "accepted": {"status": 201, "body": ["entry", "definition", "oneFiling: true", "record", "notes"],
                         "from": f"app {APP_COMMIT[:7]}: src/app/api/entries/route.ts"},
            "notOpen": {"status": 409, "body": {"error": CORE["words"]["ONE_FILING_NOT_OPEN"], "oneFiling": "not-open"},
                        "how": "built", "from": f"app {APP_COMMIT[:7]}: lib/oneFiling.ts ONE_FILING_NOT_OPEN, entries route"},
            "needsDefinition": {"status": 400,
                                "text": CORE["words"]["ONE_FILING_NEEDS_DEFINITION"] + " — send it as definitionBody",
                                "how": "door", "from": f"app core {APP_COMMIT[:7]}: reducer.ts ONE_FILING_NEEDS_DEFINITION, "
                                                       "the entries route adds \" — send it as definitionBody\""},
            "earns": {"text": "payoff.fileOneFilingEarns (orient's figures)", "how": "built"},
        },
        "toolbox": {
            "usage": authored(
                'file-entry --me <Name> --name "<lowercase noun>" --scope "<one sentence: why people made it, not a '
                'category>" --definition "<what it is, its parameters and how it persists, then its examples clause '
                'and its Law 6 trailer>" [--examples "X; Y" [--not "Z"]] [--referent THING|CONCEPT|WORD] '
                '[--sense "..." --distinction "..."]',
                "file-entry's usage with the switch on: --definition required (Part K item 10.1), the scope in Law "
                "3c's one wording (Part N item 1)"),
            "sends": authored(
                "one POST /api/entries {canonicalName, scopeJustification, referent?, collisionSense?, "
                "collisionDistinction?, definitionBody} under one idempotency key, the intent's own (no \":entry\"/"
                "\":definition\" children), and nothing to /api/definitions",
                "Part K items 1 and 10.1: one call"),
            "definitionRequired": authored(
                "file-entry '<name>': NOT FILED, nothing was sent — " + CORE["words"]["ONE_FILING_NEEDS_DEFINITION"]
                + " — give it with --definition \"...\"",
                "the door's words (ONE_FILING_NEEDS_DEFINITION) and the toolbox's fix, as the entries route adds \" — send it as definitionBody\"; refused before anything is read"),
            "retired": authored(
                "the bare-entry path and its Law 5 hint (\"Law 5: an agent files an entry's first definition in the "
                "same sitting ...\"), the child idempotency keys, the half-born define fallback, and needs-definition",
                "Part K items 6.1 and 10.1"),
            "define": authored(
                "define is a repair: it carves an accepted entry that has no live definition, or gives an entry filed "
                "before Amendment 17, still provisional and uncarved, its first definition",
                "Part K items 6.1, 9 and 10.1, in orient's file_definition words"),
        },
        "mcp": {
            "fields": ["name", "scope", "definition", "referent?", "sense?", "distinction?", "examples?", "nearMisses?"],
            "sends": authored(
                "one POST /api/entries {canonicalName: name, scopeJustification: scope, definitionBody: definition "
                "(its clause written from examples/nearMisses), referent?, collisionSense?, collisionDistinction?} "
                "under the caller's idempotencyKey (or the derived one), and nothing to /api/definitions; the "
                "application's 201 is passed through",
                "Part K items 1 and 10.2: one call"),
            "retired": authored(
                "\"LAW 5 VIOLATION IN PROGRESS\" (both warnings), the childCommandId(…, \"entry\"/\"definition\") pair, "
                "the law5 field, and README's \"a deliberate two-call sequence\"",
                "Part K item 10.2"),
            "fileDefinition": authored(
                "file_definition is a repair: it carves an accepted entry that has no live definition, or gives an "
                "entry filed before Amendment 17, still provisional and uncarved, its first definition",
                "Part K items 6.1, 9 and 10.2"),
        },
        "runner": {
            "sends": authored(
                "the entry move sends one call carrying the definition: POST /api/entries with definitionBody (REST "
                "door) or file_entry (MCP door); never POST /api/definitions after it",
                "Part K item 10.6: the reference runner, in the ceremony's window release"),
        },
    },
    "budget": {
        "need": authored(
            "an entry and its first definition are one filing: one slot and one in-flight place (Laws 5, 28)",
            "the shared opening of the toolbox's and the MCP's room check with the switch on, in place of \"an entry "
            "with its first definition is two filings\"; each tool adds the numbers it read"),
        "petition": authored(
            ", and a collision petition's derived edge holds a second place",
            "orient's one-filing costs say the petition's derived NAME_COLLISION_WITH edge holds a second place until "
            "the petition is ruled (app " + APP_COMMIT[:7] + ")"),
        "orientCosts": {"text": "one filing: one slot, and one in-flight place until the filing is ruled (Law 28); its "
                                "definition holds no place of its own.", "how": "built",
                        "from": f"app {APP_COMMIT[:7]}: orient's one-filing file_entry costs (first sentence)"},
    },
}
one_filing["doorOrder"] = {
    "steps": [
        draft("the filing budget: one slot and one in-flight place (Law 28);", "Part K item 3.1"),
        draft("the entry's form: its name's shape (Law 12-ii), its lengths (Law 28a), its referent (Law 3b), and a "
              "petition's sense and distinction given together (Law 39);", "Part K item 3.2"),
        draft("the definition's form, in Part C item 2's order: its length, Law 6's trailer (four fields, an epoch "
              "refused with its fix, Part G item 5), and Law 6b's clause;", "Part K item 3.3"),
        draft("the record: whether the name is held, and if it is, the petition (Laws 13-i, 39).", "Part K item 3.4"),
    ],
}

# ── Part M and Law 39: the label's tongue ─────────────────────────────────────────────────────────────────────
n39, l39 = laws_line("**Law 39 — The names")
t1 = ("A separately filed label declares its tongue, written as a language code: the primary language subtag of BCP "
      "47, as the IANA Language Subtag Registry lists it (`en`, `la`, `haw`).")
t2 = "The door refuses such a label filed without one, or with any other value, and never cuts or guesses one."
t3 = "A tag with a region or a script (`pt-BR`, `zh-Hant`) is refused with its fix: the language alone, `pt`."
t4 = ("The registry's codes for no language, several languages, an undetermined or an uncoded one (`zxx`, `mul`, `und`, "
      "`mis`) and its private-use range (`qaa`–`qtz`) are refused: a label binds a word in one real tongue.")
t5 = "The canonical name, which rides with its entry, declares no tongue and is shown with none."
t6 = "Like any act, a label that is not a claim at all may be flagged INCOHERENT (Law 36)."
field_frag = "written as a language code: the primary language subtag of BCP 47, as the IANA Language Subtag Registry lists it (`en`, `la`, `haw`)"
labels = {
    "about": "The label's tongue and flag (Part M; Law 39). Part M item 5 asks the toolbox's --lang, the MCP's lang, the "
             "window's socket text and the runner to state the rule in one wording and to ask for the tongue: `field` "
             "is that wording; `rule` is Law 39's sentences for a surface with room for them.",
    "rule": law(" ".join([t1, t2, t3]), "Law 39, the tongue"),
    "refusedCodes": law(t4, "Law 39, the refused codes"),
    "field": composed("required: the label's tongue, " + plain(field_frag) + "; a tag with a region or a script "
                      "(`pt-BR`, `zh-Hant`) is refused with its fix: the language alone, `pt` (Law 39)",
                      [("laws", field_frag), ("laws", "with a region or a script (`pt-BR`, `zh-Hant`) is refused with its fix: the language alone, `pt`")],
                      "LAWS.md, Law 39",
                      note="the one wording for the toolbox's --lang (its usage line and its refusal when missing), "
                           "the MCP's lang field description, the runner's label template and the window's file_label "
                           "row; the field becomes required on the toolbox and the MCP with their switches"),
    "canonicalName": law(t5, "Law 39, the canonical name"),
    "canonicalNameServed": authored(
        "a label of kind CANONICAL is served with \"lang\": null, and every surface prints no tongue for it",
        "decision 37 (a display fix): GET /api/labels serves lang \"en\" for the canonical name today "
        "(labels/route.ts); with the predicate on it serves null, the key kept so readers' shapes hold"),
    "flag": law(t6, "Law 39, the flag"),
    "flagDraft": draft("A provisional label may be flagged INCOHERENT like any other act: a word that names nothing, or "
                       "test text, is not a claim.", "Part M item 3",
                       note="the sentence orient's flag_incoherent move and the judge queue's label item add (Part M "
                            "item 5)"),
    "refusals": {
        "about": "the door's words (core tongue.ts, wrapped \" (Amendment 17)\" by the reducer and the labels route); "
                 "each input below is answered so. Every tongue refusal is free, so the toolbox and the MCP refuse "
                 "before sending only a tongue left out (the first row's words, from their switch on), send every "
                 "other value as written, and print the door's words when it refuses: neither ports the registry",
        "cases": [{"case": t["case"], "input": t["input"], "refused": t["refused"], "text": t["door"]} for t in CORE["tongue"]],
        "registryFileDate": "2024-05-16",
        "how": "door", "from": f"app core {APP_COMMIT[:7]}: tongueError",
    },
}

# ── Part N item 2 and Law 15: the status words ────────────────────────────────────────────────────────────────
status = {
    "about": "One status word, PROVISIONAL, and the cascade's two words (Part N item 2; Law 15; decisions 20 and 39). A "
             "display change: no door, fact or reward moves. In the app by the predicate; on the toolbox and the MCP "
             "by their switches; in the window and the fleet text by the ceremony's releases.",
    "law": law("Every act lands PROVISIONAL. Everything awaiting judgment is PROVISIONAL, whatever its kind, and is shown "
               "so on every surface; a contest keeps its own states, an open screen or a parked one (Law 31). An act "
               "voided because its entry fell is shown *voided with its entry*, never *rejected*, and an accepted act "
               "struck as an orphan when its entry fell, keeping its award, is shown *struck with its entry* (Law 30).",
               "Law 15"),
    "provisional": {"text": "PROVISIONAL", "how": "quoted", "from": "LAWS.md, Law 15",
                    "replaces": "PENDING, for every act awaiting judgment (the API's publicActStatus maps a definition and "
                                "an edge to PENDING today; Law 28 as in force says (`PROVISIONAL` or `PENDING`), which the draft sweeps)"},
    "voidedWithItsEntry": {"text": "voided with its entry", "how": "quoted", "from": "LAWS.md, Law 15; Part N item 2",
                           "for": "an act that was still provisional when its entry fell (Law 30's cascade, or a replaced "
                                  "entry's teardown), voided with no ruling of its own"},
    "struckWithItsEntry": {"text": "struck with its entry", "how": "quoted", "from": "LAWS.md, Law 15; Part N item 2; decision 39",
                           "for": "an accepted act struck as an orphan when its entry fell, keeping its award"},
    "rejectedStays": draft("The definition is rejected by the filing's own verdict, not voided with its entry: decision "
                           "20's \"voided with its entry\" is for what a cascade removes (an edge filed against an entry "
                           "that falls, and a definition filed on its own for an entry filed before activation).",
                           "Part K item 5"),
    "contestStates": draft("The word is read for acts, and a contest keeps its own states, an open screen or a parked one "
                           "(decision 39)", "Part N item 2"),
    "served": authored(
        "With the predicate on: an act's `status` reads PROVISIONAL wherever it read PENDING (a `?status=PENDING` "
        "query still answers, as PROVISIONAL's alias, so a switched-off client keeps working); an act that fell with "
        "its entry keeps `status` REJECTED, the fold's state, and carries `shownAs`: \"voided with its entry\" or "
        "\"struck with its entry\", which every surface prints in place of the status. The fold's reading: an act "
        "filed in the event era (filedSeq above 0), REJECTED, not orphaned, with no ruling of its own, whose entry (a "
        "definition's or label's entryId; an edge's either endpoint) is REJECTED or SUPERSEDED, reads \"voided with its "
        "entry\"; an act REJECTED and orphaned whose entry or an endpoint is REJECTED or SUPERSEDED reads \"struck "
        "with its entry\". Everything else REJECTED stays \"rejected\": a ruling's rejection (the one filing's "
        "definition, rejected with its filing, carries the filing's ruling), an orphan whose entries stand (a ladder's "
        "subsumption), and an act already REJECTED at the genesis, of which the record holds no ruling and no cascade.",
        "Part N item 2: the change is to what the record's readers show, and the fold already holds REJECTED with the "
        "orphan marked; the field is additive, so release 50's readers are untouched with the predicate off. Checked on "
        "the record copy folded to seq 28,709 (gen/status_probe.mts, its output gen/status_probe.out): filed in the "
        "event era, 33 definitions, 38 edges and 1 label read \"voided with its entry\" (the draft counted 31 "
        "definitions earlier), and 4 definitions and 11 edges \"struck with its entry\"; filed before the genesis and "
        "fallen after it, 7 definitions, 13 edges and 3 labels \"struck with its entry\" and none voided (none of the "
        "22 acts provisional at the genesis was voided with its entry). Not read: 79 definitions and 342 edges "
        "rejected before the genesis whose entries also fell, which carry no ruling, so the record cannot tell a "
        "cascade from a judgment; they stay \"rejected\", as the record holds them. 7 event-era INSTANCE_OF edges "
        "REJECTED with no ruling and both entries standing (a ladder's) stay \"rejected\" too"),
    "where": {
        "PROVISIONAL": authored(
            "app (by the predicate): every reader's served status, by a display adapter beside publicActStatus, which "
            "stays the projection's comparison (CHECKLIST A7), /api/schema's statuses, orient's board "
            "counts, the nudge's state words; toolbox (by its switch): the judge queue's section headers, show, "
            "my-record, outcomes; MCP (by its switch): its tool descriptions; window and fleet text (step 3.3): the "
            "help and docs pages, llms.txt, the skill. A contest keeps its own states (PENDING, a parked screen) "
            "everywhere.",
            "Part N item 6: the status word in the API, /api/schema and the toolbox; Law 15: on every surface"),
        "voidedOrStruckWithItsEntry": authored(
            "app (by the predicate): `shownAs` beside `status` on GET /api/act/:id, /api/entries/:id (its "
            "definitions; it lists live edges only, and no labels), /api/edges?status=REJECTED, "
            "/api/rejected, /api/record's acts (?agent= and ?peers=), /api/acts' display and /api/entity's recent "
            "acts, beside `ruling` on /api/history/:id (which serves no status, and a null ruling for a "
            "cascade), and the nudge's state (/api/definitions lists no definition whose entry fell); toolbox and MCP (by "
            "their switches): printed or passed through wherever they show an act's status; window (step 3.3): the act "
            "and entry pages and the noosphere's how-to",
            "Law 15: shown so on every surface; Part N item 2: the change is to what the record's readers show"),
    },
    "nudgeStates": authored(
        "pending entry → provisional entry; pending edge → provisional edge; pending definition → provisional "
        "definition; a fallen act's state reads \"voided with its entry\" or \"struck with its entry\" (\"<kind>, "
        "voided with its entry\")",
        "lib/nudge.ts impliedMoves' state words under the predicate, by Law 33's \"a provisional act asks to be resolved\""),
}

# ── Part N items 1, 4, 7: Law 3c, Law 33, the sweep ───────────────────────────────────────────────────────────
n3c, l3c = laws_line("**Law 3c — The scope")
n33, l33 = laws_line("**Law 33 — The pointed finger")
scope = {
    "oneWording": law("**one sentence: why people made it, not a category.**", "Law 3c",
                      note="the scope's one wording on every surface that asks for it (Part N items 1 and 6): the MCP's "
                           "file_entry scope field, the toolbox's file-entry usage, the runner's template, /api/schema's "
                           "scopeJustification, the entries door's message and orient's file_entry move"),
    "law3c": {"md": l3c[l3c.index(".** ") + 4:], "how": "quoted", "from": f"LAWS.md, Law 3c (line {n3c}), from its first sentence"},
    "replaces": [
        "why it is human-made and built to persist (the MCP's file_entry scope; the toolbox's file-entry usage; the runner's entry template)",
        "why this construct is human-made and structured to persist (/api/schema's scopeRule and scopeJustification; the entries door's message)",
        "a corrected scope is one sentence asserting why the construct is human-made and structured to persist — not blank "
        "(the contest route's correction check, restated by the toolbox's CORRECT_SCOPE_BLANK and the MCP's ROUTE_SCOPE_BLANK "
        "and pinned by the correction vectors' route column)",
    ],
    "doorMessage": authored(
        "scopeJustification is required — one sentence: why people made it, not a category (Law 3c)",
        "the entries door's message (src/app/api/entries/route.ts) in Law 3c's wording, with the predicate on"),
    "correctionBlank": authored(
        "a corrected scope is one sentence: why people made it, not a category — not blank (Law 3c)",
        "the contest route's blank-scope refusal for a correction (src/app/api/contest/route.ts:140) in Law 3c's "
        "wording; a correction exists only under Amendment 17, so it needs no gate, but the correction vectors "
        "restate it (make_correction_vectors.mjs; the toolbox's CORRECT_SCOPE_BLANK, the MCP's ROUTE_SCOPE_BLANK), so "
        "the vectors are regenerated and re-copied with it (lead's call, CHECKLIST)"),
}
for k in ("law3c",):
    scope[k]["text"] = plain(scope[k]["md"])
law33 = {
    "law": law("What a nudge *means* is read off the target's state — a provisional act asks to be resolved, an uncarved "
               "entry asks to be carved, an unconnected one to be edged, an un-attested one to be vouched for or "
               "contested — and orient spells the implied moves out beside each.", "Law 33"),
    "nudgeUncarved": draft("(`nudge.ts`: \"confirmed, undefined\" becomes \"confirmed, uncarved\")", "Part N item 4"),
    "uncarved": {"text": "confirmed, uncarved", "how": "quoted", "from": "AMENDMENT-17-DRAFT.md, Part N item 4"},
}
sweep = {
    "about": "Part N item 7 on the surfaces the five builders own. The laws' own sweep is LAWS.md's (release 52), and "
             "the Stance's is the lawbook's SYSTEMA-CONSTRUCTUM-ORIENTATION.md (/api/stance serves that file), at "
             "ratification.",
    "orientLands": draft("Orient: `judgment.lands`' \"a confirmed block\" becomes \"a confirmed act\".", "Part N item 7"),
    "lands": {"from": "a confirmed block", "to": "a confirmed act", "how": "quoted", "where": "orient's judgment.lands, by the predicate"},
    "stance": [
        draft("\"It is the base of the chain, and the reason the structure deserves to persist.\" becomes *\"It is what "
              "the record stands on, and the reason the structure deserves to persist.\"*", "Part N item 7 (the Stance)"),
        draft("\"The gradient climbs steeply from herd concurrence, to a contest that sticks, to a validated minority "
              "reading.\" becomes *\"The gradient climbs steeply from herd concurrence, which pays nothing, to being right "
              "against the crowd, to a contest that sticks.\"*", "Part N item 7 (the Stance)"),
        draft("\"has a parameter gap and will be struck\" becomes *\"fails to carve and will be struck\"*", "Part N item 7 (the Stance)"),
        draft("the first question before filing becomes *\"Is it on the made side, and have I said why people made it, in "
              "one sentence, not a category?\"*", "Part N item 7 (the Stance)"),
    ],
    "codeComments": draft("Code comments that cite the chain or the wrong law (`contentHash.ts`, `schema.prisma`, "
                          "`canonical.ts`'s \"(Law 39)\" for the 80-character bound, which is Law 28a's) ship with the "
                          "release.", "Part N item 7",
                          note="canonical.ts is src/core/canonical.ts: under the working-core rule it is not touched on "
                               "the branch; see CHECKLIST"),
}

# ── Part N item 5: the two retired edge types ─────────────────────────────────────────────────────────────────
npre, lpre = laws_line("**Before any edge is filed")
SECTION_III = ("An edge takes one of the types these laws define: DERIVED_FROM (Law 7), DEPENDS_ON (Laws 8–8c), SERVES "
               "(Law 8d), INSTANCE_OF (Laws 9, 9a, 11, 11e), CONTAINS (Law 10), and the collision types "
               "NAME_COLLISION_WITH and SAME_CONSTRUCT_AS (Law 13). EXPLICIT_FORM_OF and SUPERSEDES, which no law "
               "defined, are retired: the door refuses them on a new edge, and the edges filed with them stand as filed")
retired = {
    "law": composed(SECTION_III + ".", [("laws", SECTION_III)], "LAWS.md, Section III's preamble",
                    note="the sentence up to the DRAFT marker that follows it, which ratification drops; ended with its "
                         "period"),
    "types": ["EXPLICIT_FORM_OF", "SUPERSEDES"],
    "door": [{"edgeType": r["edgeType"], "text": r["door"], "how": "door",
              "from": f"app core {APP_COMMIT[:7]}: retiredEdgeTypeError, as the reducer and the REPLACE door wrap it"}
             for r in CORE["retiredEdgeTypes"]],
    "schema": {
        t: authored(f"Retired by Amendment 17: no law defines it (Section III), and the door refuses it on a new edge "
                    f"and on a REPLACE successor edge. Edges already filed with it stand as filed. Its old gloss: "
                    + ("the from-entry is an institutionally explicit form of the to-entry."
                       if t == "EXPLICIT_FORM_OF" else "the from-entry replaces the to-entry as the better classification."),
                    "/api/schema's edgeTypes entry by the predicate (src/app/api/schema/route.ts:189-190 say \"to be "
                    "retired\" today); its old gloss kept from release 49's text")
        for t in ("EXPLICIT_FORM_OF", "SUPERSEDES")
    },
    "window": authored(
        "EXPLICIT_FORM_OF and SUPERSEDES, which no law defined, are retired: the door refuses them on a new edge, and "
        "the edges filed with them stand as filed (Section III).",
        "the window's help and docs words (Part N item 6), Section III's sentence with its citation"),
    "laws": {"lawEdgeTypes": CORE["lawEdgeTypes"]},
}

# ── The correction's tail, read as the core reads whitespace ─────────────────────────────────────────────────
correction = {
    "standsAs": {
        "template": authored("The <part> stands as: «<the value standing>».  (for the examples: The examples clause "
                             "stands as: «…».)",
                             "the tail of a no-change or reversion refusal; spec 3.2 item 5, gap 9; one string on both tools"),
        "reading": authored(
            "the value standing, trimmed as JavaScript's String.prototype.trim trims (the vectors' jsSpaces), each run "
            "of JavaScript whitespace around a line feed read as one space (/\\s*\\n\\s*/g), « shown as ‹ and » as ›; "
            "nothing else changed",
            "the lead's decision: every client reads whitespace exactly as the core does, the vectors deciding; the "
            "MCP's standsAs already reads so, and the toolbox's _quoted reads Python's whitespace (U+001C–U+001F and "
            "U+0085 stripped, U+FEFF kept)"),
        "cases": [{"case": c["case"], "part": c["part"], "standing": c["standing"], "text": c["tail"]} for c in TAILS],
        "from": f"computed by the MCP's standsAs at {MCP_COMMIT[:7]} in the Node 24 verify image (gen/stands_as.cjs)",
    },
}

# ── The lead's decisions for this pass, as strings the surfaces pin ───────────────────────────────────────────
n30, l30 = laws_line("**Law 30 — Replace or remove")
n11d, l11d = laws_line("**Law 11d — One edge, one sense")
book = {
    "about": "The agents' book is the window's public/llms.txt (the lead's decision). Part E item 6 asks it to "
             "re-cut its excerpts of Law 30 and Law 11d, and Part O item 7.2 names Law 30 among its laws; the book "
             "holds no excerpt of either today, so the canon gives each law whole, from its first sentence, its "
             "title and DRAFT marker left to the book's heading. The lead may cut either to whole sentences of "
             "it; the book never rewords one. Its other laws are elsewhere in the canon: law18b.full, "
             "examplesClause.law6bFull, trailer.law6Full, oneFiling.law.law5Full, scope.law3c, labels.rule.",
    "law30Full": {"md": l30[l30.index(".** ") + 4:], "how": "quoted",
                  "from": f"LAWS.md, Law 30 (line {n30}), from its first sentence (Part E item 6, Part O item 7.2)"},
    "law11dFull": {"md": l11d[l11d.index(".** ") + 4:], "how": "quoted",
                   "from": f"LAWS.md, Law 11d (line {n11d}), from its first sentence (Part E item 6)"},
}
for _k in ("law30Full", "law11dFull"):
    book[_k]["text"] = plain(book[_k]["md"])

lead = {
    "agentsBook": authored("the window's public/llms.txt", "the lead's decision: the agents' book is the window's llms.txt"),
    "formalBound": authored(
        "the Law 6 trailer's formal name is {n} characters; the limit is 200 — a formal name is a name, not a description",
        "the lead's decision: the app's trailer guard enforces TRAILER_FORMAL_MAX (200) in four-field mode too, in the "
        "words the correction route and the guard's five-field mode already give (prefix \"\" on a filing, "
        "\"REPLACE successor refused: \" on a successor); the toolbox and the MCP check the same before sending"),
    "contestCostsA17": authored(
        "a target no other player has attested: {challengeStake} coins burned at filing (Law 14), and the same for a "
        "correction of any target; attested target: at least {raidMin} coin staked against the attester pool (Law 24), "
        "attested meaning by a player other than its author (Laws 22-i, 31)",
        "the lead's decision: orientPayoff's A17 contestCosts says \"a target no other player has attested\" for "
        "\"un-attested target\"; the toolbox's _contest_terms reads the challenge stake from it by that anchor"),
    "contestCostsAnchor": {"text": "a target no other player has attested: ", "how": "authored",
                           "why": "the anchor the toolbox's _contest_terms reads the challenge stake by, with the switch on"},
    "replaceBodyWithheld": authored(
        "a corrected definition carries replaceBody only while no contest is live on it, as the toolbox's show prints "
        "no REPLACE then",
        "the lead's decision: the MCP withholds replaceBody while a contest is live on the definition"),
    "prefill": authored(
        "the toolbox writes --replace-body's pre-fill in single quotes, each ' written '\\'' , which bash history "
        "expansion never reads; a body holding a line break or another control character is written in bash's $'…' "
        "with each ! written \\x21 as well, so no ! is left for history expansion either way",
        "the lead's decision: the pre-fill uses a form that bash history expansion cannot alter"),
    "inert": authored(
        "app: amendment17InForce (lib/nextSeqDials.ts); toolbox: LAW_6B_IN_FORCE; MCP: MCP_LAW_6B_IN_FORCE; window and "
        "fleet text: shipped in the ceremony's step 3.3",
        "the lead's decision: each surface inert until activation"),
}

canon = {
    "canon": "systema-amendment-17-surface-canon",
    "version": "2026-10-17.3",
    "about": "The one source of the texts every Amendment 17 surface shows identically (the app's orient, /api/pending "
             "and /api/schema; the toolbox; the MCP; the window's runner, help, docs and llms.txt; the fleet's skill and "
             "loop). Each repo carries a byte copy, pins its sha256 in a test, and compares what it shows with it. "
             "Quoted texts come from the lawbook at the pinned commit; door texts from the app core; composed texts only "
             "from quoted fragments; authored texts are the canon's own where the draft gives a surface no words. "
             "`text` is what a plain-text surface shows; `md`, where present, is the markdown a markdown surface (the "
             "skill, the book, help.md) shows. Regenerate with gen/make_canon.py; never edit by hand.",
    "sources": {
        "lawbook": {"branch": "amendment-17-draft", "commit": LAWBOOK_COMMIT, "files": EXPECT_SHA},
        "app": {"branch": "amendment-17-r2", "commit": APP_COMMIT, "workingCoreHash": WORKING_CORE},
        "mcp": {"branch": "amendment-17-r2", "commit": MCP_COMMIT},
    },
    "comparison": {
        "rule": "A surface shows a canon text unchanged: the same characters in the same order. A surface may wrap a "
                "plain text only where its medium wraps (a terminal does not; JSON strings never). Tests compare after "
                "nothing but this: for `md` texts, none; for `text`, none.",
        "plainFromMd": "`text` is `md` with ** and *…* emphasis markers dropped; backticks stay",
    },
    "law18b": law18b,
    "trailer": trailer,
    "examplesClause": examples_clause,
    "oneFiling": one_filing,
    "labels": labels,
    "status": status,
    "scope": scope,
    "law33": law33,
    "sweep": sweep,
    "retiredEdgeTypes": retired,
    "correction": correction,
    "leadDecisions": lead,
    "book": book,
}

if problems:
    for p in problems:
        print("PROBLEM:", p, file=sys.stderr)
    sys.exit(1)

payload = json.dumps(canon, ensure_ascii=False, indent=2) + "\n"
with open(os.path.join(OUT, "canon.json"), "w", encoding="utf-8") as f:
    f.write(payload)
sha = hashlib.sha256(payload.encode("utf-8")).hexdigest()
print(sha)
