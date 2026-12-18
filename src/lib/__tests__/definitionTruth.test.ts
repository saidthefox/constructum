import { describe, expect, it } from "vitest"
import { canonicalDefinition, definitionDisplay } from "@/lib/definitionTruth"

const definition = (id: string, version: number, status: string, body = id) => ({
  id, version, status, body,
})

describe("canonical public definition truth", () => {
  it("keeps accepted v1 when a later v2 was rejected", () => {
    const accepted = definition(
      "v1",
      1,
      "ACCEPTED",
      "stable carving\n\n[formal: forma prima | substrate: behavior | horizon: centuries | explicit: yes | epoch: 0.24]",
    )
    const rejected = definition(
      "v2",
      2,
      "REJECTED",
      "rejected carving\n\n[formal: forma falsa | substrate: matter | horizon: days | explicit: no | epoch: 0.91]",
    )

    const selected = canonicalDefinition([accepted, rejected])
    expect(selected?.id).toBe("v1")
    expect(definitionDisplay(selected)).toEqual({
      definition: "stable carving",
      definitionId: "v1",
      definitionVersion: 1,
      formal: "forma prima",
      substrate: "behavior",
      horizon: "centuries",
      explicit: true,
    })
  })

  it("shows no definition or rejected metadata when only rejected versions exist", () => {
    const rejected = definition("v1", 1, "REJECTED", "not truth [formal: false | substrate: matter | horizon: days | explicit: yes | epoch: 0.9]")
    const selected = canonicalDefinition([rejected])
    const nothing = {
      definition: "", definitionId: null, definitionVersion: null,
      formal: null, substrate: null, horizon: null, explicit: null,
    }

    expect(selected).toBeNull()
    expect(definitionDisplay(selected)).toEqual(nothing)
    expect(definitionDisplay(rejected)).toEqual(nothing)
  })

  it("uses a provisional definition only when no accepted definition exists, and names it", () => {
    const accepted = definition("accepted-v1", 1, "ACCEPTED")
    const provisional = definition("provisional-v2", 2, "PROVISIONAL")

    expect(canonicalDefinition([accepted, provisional])?.id).toBe("accepted-v1")
    expect(canonicalDefinition([provisional])?.id).toBe("provisional-v2")
    expect(definitionDisplay(provisional)).toMatchObject({ definitionId: "provisional-v2", definitionVersion: 2 })
  })

  it("reads the trailer the way the door does: any case, and only at the end of the body", () => {
    // The door accepts this trailer (core trailerError); the old display regex wanted lowercase
    // `[formal:` and rendered it as no trailer, with substrate defaulted to "mind".
    expect(definitionDisplay(definition("d", 1, "ACCEPTED",
      "A carving.\n[Formal: Res | Substrate: Matter | Horizon: Hours | Explicit: No | Epoch: 0.12]"))).toMatchObject({
      definition: "A carving.", formal: "Res", substrate: "matter", horizon: "hours", explicit: false,
    })
    // A trailer-shaped bracket quoted mid-body is not the trailer.
    expect(definitionDisplay(definition("d", 1, "ACCEPTED",
      "Quotes [formal: alia | substrate: matter | horizon: centuries | explicit: no | epoch: 0.30] and stops."))).toMatchObject({
      definition: "Quotes [formal: alia | substrate: matter | horizon: centuries | explicit: no | epoch: 0.30] and stops.",
      formal: null, substrate: null, horizon: null, explicit: null,
    })
  })

  it("never invents a substrate: no trailer means no trailer fields", () => {
    expect(definitionDisplay(definition("d", 1, "ACCEPTED", "A carving without a trailer."))).toMatchObject({
      definition: "A carving without a trailer.", substrate: null, formal: null,
    })
  })

  it("reads Amendment 17's four-field trailer, the epoch gone, and takes it off the excerpt, once the record holds it", () => {
    const body = "A carving.\ne.g.: a; b\n[formal: res | substrate: matter | horizon: centuries | explicit: no]"
    expect(definitionDisplay(definition("d", 1, "ACCEPTED", body), true)).toMatchObject({
      definition: "A carving.\ne.g.: a; b", formal: "res", substrate: "matter", horizon: "centuries", explicit: false,
    })
    // with the amendment's dial absent, release 50's reading: no trailer, the body whole
    expect(definitionDisplay(definition("d", 1, "ACCEPTED", body))).toMatchObject({
      definition: body, formal: null, substrate: null, horizon: null, explicit: null,
    })
  })

  it("keeps a standing trailer's fields that the door's rules accept and drops the rest", () => {
    expect(definitionDisplay(definition("d", 1, "ACCEPTED",
      "Old carving [formal: vetus | substrate: language | horizon: a day | explicit: yes | epoch: 1.00]"))).toMatchObject({
      definition: "Old carving", formal: "vetus", substrate: null, horizon: null, explicit: true,
    })
  })
})
