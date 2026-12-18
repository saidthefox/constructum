import { describe, expect, it } from "vitest"
import { sha256 } from "../canonical"
import { checkInvariants } from "../invariants"
import { LogSim } from "../sequencer"
import type { Candidate } from "../types"

const T0 = "2027-01-01T00:00:00.000Z"
const KEYS = { court: "court", governance: "gov", sequencer: "seq" }

const candidate = (
  kind: string,
  actor: string,
  payload: Record<string, unknown>,
  v = 1,
): Candidate => ({ kind, v, actor, payload, sig: "fixture" })

describe("prospective identity safety", () => {
  it("rejects House overwrite, global agent ids, and duplicate per-type entity ids", () => {
    const sim = new LogSim({
      ts: T0, keys: KEYS,
      dials: { A7_ACTIVE: false, HOUSE_AGENT_SLOTS: 2 },
    })
    const submit = (kind: string, actor: string, payload: Record<string, unknown>, v = 1) =>
      sim.submit(candidate(kind, actor, payload, v), T0)
    const found = (actor: string, houseId: string, credentialHash: string) => submit("HOUSE_FOUNDED", actor, {
      houseId, label: houseId, credentialHash, credentialKind: "uniqueness", publicKey: "pk",
    })

    expect(found("house-key-1", "house-1", "credential-1").accepted).toBe(true)
    expect(found("orphan-key", "house-1", "credential-2").reason).toContain("house id already founded")
    expect(sim.state.houses["house-1"].keyFp).toBe("house-key-1")
    expect(sim.state.actors["orphan-key"]).toBeUndefined()

    expect(found("house-key-2", "house-2", "credential-2").accepted).toBe(true)
    expect(submit("AGENT_MINTED", "agent-key-1", {
      agentId: "shared-agent-id", houseId: "house-1", label: "one", publicKey: "pk",
    }).accepted).toBe(true)
    expect(submit("AGENT_MINTED", "agent-key-2", {
      agentId: "shared-agent-id", houseId: "house-2", label: "two", publicKey: "pk",
    }).reason).toContain("agent id already registered")

    expect(submit("ENTITY_REGISTERED", "user-key-1", {
      entityType: "user", entityId: "shared-id", label: "one", publicKey: "pk",
    }).accepted).toBe(true)
    expect(submit("ENTITY_REGISTERED", "user-key-2", {
      entityType: "user", entityId: "shared-id", label: "two", publicKey: "pk",
    }).reason).toContain("user id already registered")
    // Entity ids are namespaced by type; a system id and user id may intentionally coincide.
    expect(submit("ENTITY_REGISTERED", "system-key", {
      entityType: "system", entityId: "shared-id", label: "office", publicKey: "pk",
    }).accepted).toBe(true)
    expect(checkInvariants(sim.state)).toEqual([])
  })

  it("detects broken reverse House, credential, agent, and actor relationships", () => {
    const sim = new LogSim({ ts: T0, keys: KEYS, dials: { A7_ACTIVE: false } })
    expect(sim.submit(candidate("HOUSE_FOUNDED", "house", {
      houseId: "h1", label: "house", credentialHash: "credential", credentialKind: "uniqueness", publicKey: "pk",
    }), T0).accepted).toBe(true)
    expect(sim.submit(candidate("AGENT_MINTED", "agent", {
      agentId: "a1", houseId: "h1", label: "agent", publicKey: "pk",
    }), T0).accepted).toBe(true)

    const wrongCredential = structuredClone(sim.state)
    wrongCredential.credentialToHouse.credential = "missing-house"
    expect(checkInvariants(wrongCredential).join("\n")).toContain("credential map drift")

    const orphanHouse = structuredClone(sim.state)
    delete orphanHouse.actors.house
    expect(checkInvariants(orphanHouse).join("\n")).toContain("has no matching House actor")

    const orphanAgent = structuredClone(sim.state)
    orphanAgent.houses.h1.agentFps = []
    expect(checkInvariants(orphanAgent).join("\n")).toContain("belongs to no House or lineage")

    const orphanSeat = structuredClone(sim.state)
    orphanSeat.actors.seat = {
      ...orphanSeat.actors.agent,
      fp: "seat", entityType: "user", entityId: "u1", houseId: "missing-house",
    }
    expect(checkInvariants(orphanSeat).join("\n")).toContain("human seat seat names missing House")

    const orphanRevocation = structuredClone(sim.state)
    orphanRevocation.revokedCredentials.credential = { houseId: "missing-house", atSeq: 3 }
    expect(checkInvariants(orphanRevocation).join("\n")).toContain("revoked credential credential")

    const duplicateEntity = structuredClone(sim.state)
    duplicateEntity.actors["agent-duplicate"] = {
      ...duplicateEntity.actors.agent,
      fp: "agent-duplicate",
    }
    expect(checkInvariants(duplicateEntity).join("\n")).toContain("duplicate agent entity id a1")
  })

  it("gives a House and its optional seat one nudge hand and one Gallery identity", () => {
    const sim = new LogSim({ ts: T0, keys: KEYS, dials: { A7_ACTIVE: false } })
    const must = (kind: string, actor: string, payload: Record<string, unknown>, v = 1) => {
      const result = sim.submit(candidate(kind, actor, payload, v), T0)
      expect(result.accepted, result.reason).toBe(true)
      return result
    }
    must("HOUSE_FOUNDED", "house", {
      houseId: "h1", label: "house", credentialHash: "credential", credentialKind: "uniqueness", publicKey: "pk",
    })
    must("AGENT_MINTED", "agent", {
      agentId: "a1", houseId: "h1", label: "agent", publicKey: "pk",
    })
    must("ENTITY_REGISTERED", "seat", {
      entityType: "user", entityId: "u1", houseId: "h1", label: "seat", publicKey: "pk",
    })
    for (let i = 1; i <= 5; i++) must("ACT_FILED", "agent", {
      actKind: "ENTRY", actId: `target-${i}`, contentHash: `content-${i}`, name: `target-${i}`, scope: "test",
    })

    for (let i = 1; i <= 2; i++) must("NUDGE_PLACED", "house", {
      targetType: "ENTRY", targetId: `target-${i}`, identityHash: String(i).repeat(64),
    }, 2)
    expect(sim.submit(candidate("NUDGE_PLACED", "seat", {
      targetType: "ENTRY", targetId: "target-1", identityHash: "3".repeat(64),
    }, 2), T0).reason).toContain("already pointing at this")
    must("NUDGE_PLACED", "seat", {
      targetType: "ENTRY", targetId: "target-3", identityHash: "3".repeat(64),
    }, 2)
    expect(sim.submit(candidate("NUDGE_PLACED", "seat", {
      targetType: "ENTRY", targetId: "target-4", identityHash: "4".repeat(64),
    }, 2), T0).reason).toContain("hand is empty")
    expect(Object.values(sim.state.nudges).map(n => n.identityFp)).toEqual(["house", "house", "house"])

    const canonicalHouse = sha256("gallery:house:h1")
    expect(sim.submit(candidate("GALLERY_VERDICT", "house", {
      targetType: "ENTRY", targetId: "target-5", verdict: "ADVANCE", identityHash: "a".repeat(64),
    }, 2), T0).reason).toContain("canonical House-scoped identityHash")
    must("GALLERY_VERDICT", "house", {
      targetType: "ENTRY", targetId: "target-5", verdict: "ADVANCE", identityHash: canonicalHouse,
    }, 2)
    must("GALLERY_VERDICT", "seat", {
      targetType: "ENTRY", targetId: "target-5", verdict: "STRIKE", identityHash: canonicalHouse,
    }, 2)
    must("GALLERY_VERDICT", KEYS.governance, {
      targetType: "ENTRY", targetId: "target-5", verdict: "ADVANCE", identityHash: "b".repeat(64),
    }, 2)
    expect(sim.state.gallery["target-5"]).toEqual({
      [canonicalHouse]: "STRIKE",
      ["b".repeat(64)]: "ADVANCE",
    })
  })
})
