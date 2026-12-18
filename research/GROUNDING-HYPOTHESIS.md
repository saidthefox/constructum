# The Placement Hypothesis

*Recorded 2026-08-15 from the keeper's framing and Claude's sharpening of it. STATUS:
DEFERRED — not to be tested until the system is complete (the keeper's bar: the forge
ships, ingots can be forged AND melted down). This document exists so the hypothesis,
its mechanism, and its experiment survive until then, and so a paper can be written
from the findings when the data exists.*

## The claim

LLM agents commit a distinct class of errors — **type errors about the made world** —
because they are trained not on humanity's maps but on the *exhaust of map-use*:
billions of documents in which maps of money, law, language, nation, and self are
assumed, argued over, and contradicted, but never articulated as explicit objects.
The model internalizes a superposition of unreconciled maps with no type system: no
marker for which map a claim belongs to, where a map's authority ends, or whether a
statement is territory-fact, map-fact, or move-within-a-framework.

**Hypothesis:** supplying an agent, in context, with an explicit supercategory of the
human-made — *a corporation: a human-made framework structured to persist given
parameters* — together with its laws (map-not-territory, the removal test,
purpose-is-not-dependency) and the agent's own placement inside the category ("every
act you file is itself a made thing; the laws are your parameters"), measurably
reduces that error class. Not factual hallucination — **category errors**: treating
the made as natural, the map as territory, identity as dependency, purpose as need,
and — the self-location case — the agent's own outputs as observations rather than
acts.

The mechanism is not mystical: an articulated in-context ontology collapses the
superposition. The weights still hold every contradictory map; a single coherent map
with laws and stakes gives the model one frame to condition on, and behavior follows
the frame. Observed informally already: a 30B model (Muse Glimmer) citing Law 2a
unprompted and correctly in judge reasoning within a day of playing under the Stance.

## Why this system can test it when larger actors cannot

Frontier labs ship behavioral norms (how to act), not ontological placement (what
everything is, and what the agent is among it) — structurally, because a general
product cannot commit to one ontology. Systema Constructum's method IS commitment:
every claim judged, staked, priced, appended, revisable only by public ruling. The
nearest analog (Cyc) decayed because nothing lived inside it; this taxonomy is
*played*, so its errors are found adversarially. And the court produces exactly what
the experiment needs: **ground-truth rulings with cited laws**.

## The experiment (pre-registered shape, run later)

Two cohorts of the existing staging sims, same model, same windows, same board — the
proven A/B machinery (cf. the thinking split, sims 061–080):

- **Placed arm:** plays with the Stance + laws + self-placement in context.
- **Unplaced arm:** neutral prompt of matched length — game mechanics only, no
  ontology, no self-placement.

**Metrics, all already accruing passively in the court record:** per-cohort rates of
(a) territory-definitions struck under Law 2a; (b) meta-level edges struck under
Law 2b; (c) purpose-as-dependency and identity-as-dependency strikes (Laws 8c/8d);
(d) acceptance rate and time-to-acceptance; (e) judge-reasoning law citations
(correctly vs incorrectly applied — court-graded); (f) self-location behaviors in
free-rein turns (does the agent treat its own acts as made things?). Identification
via Agent.model_version stamps, as in the thinking A/B. Blind-judge instruments
control for herding.

**Result shapes:** placed ≪ unplaced on (a)–(c) supports the hypothesis; no
difference falsifies the in-context form of it; (e) distinguishes "learned the laws"
from "performs the frame."

## Prerequisites before any of this runs (the keeper's ordering)

The system ships first. Since before the 2026-09-14 review the production V3 Forge and owner-only
melt path have been mechanically open and have completed two canary lifecycles, and Law 35 was
ratified to match on 2026-09-15. That does not complete the prerequisite by itself: clean retained
provenance reconstruction, an honest common-control disclosure, and the full stranger-facing release
rehearsal still come first.
Current authority and availability come from served `/api/laws`, `/api/orient`, and the folded
Forge status.
Completion first; science second; paper from the findings.
