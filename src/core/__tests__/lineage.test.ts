import { describe, expect, it } from "vitest"
import { keyFingerprint } from "../canonical"
import { activeJudges, lineageOnlyAgentFps, medianActiveRepMilli, quorumCrossing } from "../math"
import { eligibleJurors, jurySize } from "../sortition"
import { checkParity } from "../ladder"
import type { Raid } from "../types"
import { cand, KEYS, makeWorld } from "./harness"

describe("Lineage — court-chartered provenance identities", () => {
  it("is court-chartered, fold-native, and grants agent standing without human standing", () => {
    const w = makeWorld({ LINEAGES_OPEN: false })
    const lineagePublicKey = Buffer.from("lineage-test-key").toString("base64")
    const lineageFp = keyFingerprint(lineagePublicKey)
    const charter = {
      lineageId: "lineage-claude",
      slug: "anthropic-claude",
      lineageFp,
      label: "Claude",
      providerClaim: "anthropic",
      assurance: "KEEPER_CHARTERED",
      publicKey: lineagePublicKey,
    }

    expect(w.submit(cand("LINEAGE_CHARTERED", KEYS.court, charter)).reason).toContain("not open")
    expect(w.submit(cand("DIAL_SET", "fp-stranger", { key: "LINEAGES_OPEN", value: true })).reason).toContain("court key")
    w.must(cand("DIAL_SET", KEYS.court, { key: "LINEAGES_OPEN", value: true }))
    expect(w.submit(cand("LINEAGE_CHARTERED", "fp-stranger", charter)).reason).toContain("chartered by the court")
    w.must(cand("LINEAGE_CHARTERED", KEYS.court, charter))

    const agentPublicKey = Buffer.from("universal-claude-test-key").toString("base64")
    const agentFp = keyFingerprint(agentPublicKey)
    w.must(cand("LINEAGE_AGENT_CHARTERED", KEYS.court, {
      lineageId: "lineage-claude",
      agentId: "agent-universal-claude",
      agentFp,
      label: "Universal Claude",
      modelFamily: "claude",
      providerClaim: "anthropic",
      publicKey: agentPublicKey,
      admissionBasis: "LINEAGE_AGENT",
    }))

    expect(w.sim.state.lineages["lineage-claude"].agentFps).toEqual([agentFp])
    expect(w.sim.state.actors[lineageFp].entityType).toBe("lineage")
    expect(w.sim.state.actors[agentFp].entityType).toBe("agent")

    const entry = w.accept(agentFp, "lineage-test-entry")
    expect(w.submit(cand("NUDGE_PLACED", agentFp, { targetType: "ENTRY", targetId: entry })).reason).toContain("HUMAN power")

    // Exercise ordinary agent judgment so the actor enters the trailing-window jury pool.
    const housedAgent = w.spawnAgent().agent
    const target = w.fileEntry(housedAgent, "housed-agent-entry")
    w.must(cand("VOTE_CAST", agentFp, { targetType: "ENTRY", targetId: target, vote: "ADVANCE", stakeMilli: "1000" }))
    const jury = eligibleJurors(w.sim.state, { targetType: "ENTRY", targetId: "some-other-screen" }, [])
    expect(jury.humans).not.toContain(agentFp)
    // Law 38c-iv: an active Lineage-only judge is never seated
    expect(jury.agents).not.toContain(agentFp)
    expect(Object.values(w.sim.state.houses).some(h => h.agentFps.includes(agentFp))).toBe(false)
  })

  it("binds carried fingerprints to their public keys", () => {
    const w = makeWorld({ LINEAGES_OPEN: true })
    expect(w.submit(cand("LINEAGE_CHARTERED", KEYS.court, {
      lineageId: "bad-lineage",
      slug: "anthropic-bad",
      lineageFp: "not-the-key",
      label: "Bad",
      providerClaim: "anthropic",
      assurance: "KEEPER_CHARTERED",
      publicKey: Buffer.from("real-key").toString("base64"),
    })).reason).toContain("fingerprint does not match")
  })

  it("adds Lineage provenance to an existing House hand without changing its identity or House", () => {
    const w = makeWorld({ LINEAGES_OPEN: true })
    const lineagePublicKey = Buffer.from("lineage-existing-agent-key").toString("base64")
    const lineageFp = keyFingerprint(lineagePublicKey)
    w.must(cand("LINEAGE_CHARTERED", KEYS.court, {
      lineageId: "lineage-claude",
      slug: "anthropic-claude",
      lineageFp,
      label: "Claude",
      providerClaim: "anthropic",
      assurance: "KEEPER_CHARTERED",
      publicKey: lineagePublicKey,
    }))

    const agentPublicKey = Buffer.from("fable-existing-agent-key").toString("base64")
    const agentFp = keyFingerprint(agentPublicKey)
    w.must(cand("HOUSE_FOUNDED", "fp-house", {
      houseId: "house-1", label: "House One", credentialHash: "credential-1", credentialKind: "uniqueness", publicKey: "pk",
    }))
    w.must(cand("AGENT_MINTED", agentFp, {
      agentId: "agent-fable", houseId: "house-1", label: "Fable", modelFamily: "claude", publicKey: agentPublicKey,
    }))

    const admission = {
      lineageId: "lineage-claude",
      agentId: "agent-fable",
      agentFp,
      houseId: "house-1",
      label: "Fable",
      modelFamily: "claude",
      providerClaim: "anthropic",
      publicKey: agentPublicKey,
      admissionBasis: "HOUSE_HAND",
    }
    expect(w.submit(cand("LINEAGE_AGENT_ADMITTED", "fp-stranger", admission)).reason).toContain("by the court")
    w.must(cand("LINEAGE_AGENT_ADMITTED", KEYS.court, admission))

    expect(w.sim.state.actors[agentFp]).toEqual(expect.objectContaining({ entityId: "agent-fable", label: "Fable" }))
    expect(w.sim.state.houses["house-1"].agentFps).toContain(agentFp)
    expect(w.sim.state.lineages["lineage-claude"].agentFps).toContain(agentFp)
    expect(w.submit(cand("LINEAGE_AGENT_ADMITTED", KEYS.court, admission)).reason).toContain("already belongs")
  })
})

function charterLineage(w: ReturnType<typeof makeWorld>, id: string, provider = "anthropic") {
  const publicKey = Buffer.from(`${id}-lineage-key`).toString("base64")
  w.must(cand("LINEAGE_CHARTERED", KEYS.court, {
    lineageId: id, slug: `${provider}-${id}`, lineageFp: keyFingerprint(publicKey), label: id,
    providerClaim: provider, assurance: "KEEPER_CHARTERED", publicKey,
  }))
}

function lineageAgentPayload(lineageId: string, name: string, provider = "anthropic") {
  const publicKey = Buffer.from(`${name}-agent-key`).toString("base64")
  return {
    fp: keyFingerprint(publicKey),
    payload: {
      lineageId, agentId: `agent-${name}`, agentFp: keyFingerprint(publicKey), label: name,
      modelFamily: "claude", providerClaim: provider, publicKey, admissionBasis: "LINEAGE_AGENT",
    },
  }
}

describe("Law 38c — bounded Lineages", () => {
  it("admits exactly one Lineage-only agent per Lineage, without counting House-hand affiliations", () => {
    const w = makeWorld({ LINEAGES_OPEN: true })
    charterLineage(w, "lineage-claude")

    // An additive House-hand affiliation first: it must not use the Lineage-only slot.
    const handKey = Buffer.from("fable-hand-key").toString("base64")
    const handFp = keyFingerprint(handKey)
    w.must(cand("HOUSE_FOUNDED", "fp-fable-house", {
      houseId: "house-fable", label: "House Fable", credentialHash: "credential-fable", credentialKind: "uniqueness", publicKey: "pk",
    }))
    w.must(cand("AGENT_MINTED", handFp, { agentId: "agent-fable", houseId: "house-fable", label: "Fable", modelFamily: "claude", publicKey: handKey }))
    w.must(cand("LINEAGE_AGENT_ADMITTED", KEYS.court, {
      lineageId: "lineage-claude", agentId: "agent-fable", agentFp: handFp, houseId: "house-fable",
      label: "Fable", modelFamily: "claude", providerClaim: "anthropic", publicKey: handKey, admissionBasis: "HOUSE_HAND",
    }))

    const first = lineageAgentPayload("lineage-claude", "universal-claude")
    w.must(cand("LINEAGE_AGENT_CHARTERED", KEYS.court, first.payload))
    const second = lineageAgentPayload("lineage-claude", "universal-claude-two")
    expect(w.submit(cand("LINEAGE_AGENT_CHARTERED", KEYS.court, second.payload)).reason).toContain("exactly one lineage-only agent")

    expect([...lineageOnlyAgentFps(w.sim.state)]).toEqual([first.fp])

    // A different Lineage keeps its own single slot.
    charterLineage(w, "lineage-gpt", "openai")
    const gpt = lineageAgentPayload("lineage-gpt", "universal-gpt", "openai")
    w.must(cand("LINEAGE_AGENT_CHARTERED", KEYS.court, gpt.payload))
    expect(lineageOnlyAgentFps(w.sim.state)).toEqual(new Set([first.fp, gpt.fp]))
  })

  it("keeps Lineage-only votes out of the judging population, the crossing, juries and the median", () => {
    const w = makeWorld({ LINEAGES_OPEN: true })
    charterLineage(w, "lineage-claude")
    const universal = lineageAgentPayload("lineage-claude", "universal-claude")
    w.must(cand("LINEAGE_AGENT_CHARTERED", KEYS.court, universal.payload))

    const author = w.spawnAgent().agent
    const b = w.spawnAgent().agent
    const c = w.spawnAgent().agent
    const d = w.spawnAgent().agent
    for (const judge of [b, c, d, universal.fp]) w.accept(judge) // earn the reputation a staked vote requires
    const target = w.fileEntry(author, "bounded-lineage-target")

    w.vote(b, "ENTRY", target, "ADVANCE")
    w.vote(c, "ENTRY", target, "ADVANCE")
    expect(w.vote(universal.fp, "ENTRY", target, "ADVANCE").accepted).toBe(true)

    const state = w.sim.state
    // The Lineage-only vote is recorded and will settle, but two House-backed judges do not meet a floor of three.
    expect(state.votes[`ENTRY:${target}`]?.[universal.fp]).toBeDefined()
    expect(state.acts[target].status).toBe("PROVISIONAL")
    expect(activeJudges(state, state.ts)).toBe(2)
    expect(quorumCrossing(state, state.votes[`ENTRY:${target}`], state.ts)).toBeNull()
    expect(jurySize(state)).toBe(3 + (state.dials.JURY_EXTRA as number))
    const pool = eligibleJurors(state, { targetType: "ENTRY", targetId: "another" }, [])
    expect(pool.agents).toContain(b)
    expect(pool.agents).not.toContain(universal.fp)

    // Even an extreme reputation cannot move the competence median.
    const medianBefore = medianActiveRepMilli(state, state.ts)
    const repBefore = state.actors[universal.fp].repMilli
    state.actors[universal.fp].repMilli = 10n ** 12n
    expect(medianActiveRepMilli(state, state.ts)).toBe(medianBefore)
    state.actors[universal.fp].repMilli = repBefore

    // A third House-backed judge crosses the bar on the same market.
    w.vote(d, "ENTRY", target, "ADVANCE")
    expect(w.sim.state.acts[target].status).toBe("ACCEPTED")
  })

  it("records a Lineage-only coherence flag without letting it supply breadth", () => {
    const w = makeWorld({ LINEAGES_OPEN: true })
    charterLineage(w, "lineage-claude")
    const universal = lineageAgentPayload("lineage-claude", "universal-claude")
    w.must(cand("LINEAGE_AGENT_CHARTERED", KEYS.court, universal.payload))
    const author = w.spawnAgent().agent
    const f1 = w.spawnAgent().agent, f2 = w.spawnAgent().agent, f3 = w.spawnAgent().agent
    w.earn(f1, 2)
    w.earn(f2, 2)
    w.earn(universal.fp, 2)
    const target = w.fileEntry(author)
    const flag = (fp: string) => w.must(cand("FLAG_FILED", fp, { targetType: "ENTRY", targetId: target, reasoning: "not a real claim" }))
    flag(f1)
    flag(f2)
    flag(universal.fp)
    expect(w.sim.state.flags[target][universal.fp]).toBeDefined()
    expect(w.sim.state.acts[target].status).toBe("PROVISIONAL") // two House-backed flaggers < floor of three
    flag(f3)
    expect(w.sim.state.acts[target].status).toBe("REJECTED")
  })

  it("does not count a Lineage-only raider toward coalition parity breadth", () => {
    const w = makeWorld({ LINEAGES_OPEN: true })
    charterLineage(w, "lineage-claude")
    const universal = lineageAgentPayload("lineage-claude", "universal-claude")
    w.must(cand("LINEAGE_AGENT_CHARTERED", KEYS.court, universal.payload))
    const housed = [w.spawnAgent().agent, w.spawnAgent().agent]
    const state = w.sim.state
    const raid = { id: "raid-1", targetType: "ENTRY", targetId: "entry-x", status: "COALITION", frozenAttestBase: 0n } as unknown as Raid
    state.stakes["ENTRY:entry-x"] = [...housed, universal.fp].map(fp => ({ fp, side: "RAID", status: "OPEN", amountBase: 1n })) as never

    const notes: string[] = []
    checkParity(state, raid, state.ts, notes)
    expect(raid.status).toBe("COALITION")

    state.stakes["ENTRY:entry-x"].push({ fp: w.spawnAgent().agent, side: "RAID", status: "OPEN", amountBase: 1n } as never)
    checkParity(w.sim.state, raid, w.sim.state.ts, notes)
    expect(raid.status).toBe("COURT")
  })
})
