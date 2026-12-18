import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import {
  DEVICE_REPORT_HEADER, DEVICE_REPORT_MAX, DEVICE_REPORT_PREFIX, DEVICE_SESSION_HEADER, UNLISTED_MODEL_FAMILY,
  deviceRefusalOf, deviceStamp, encodeDeviceReport, parseDeviceReport, type DeviceReport,
} from "./deviceStamp"

/**
 * The device report (Law 38d as amended; draft of 2026-12-11). These are the bounds on what the
 * Window may say about one move, and the stamp that move then carries.
 */

// The Window's values for the files of its two listed models (systema-window device-models.js).
const V6_FILES = "7b723445cba859c81694ad6b13ae2cdae8a834cce43615b64a707d1fd4411955"
const V4_FILES = "ec164e0d602107e1958b269bcf0403dd06b1402635713fcca1e1678a9efb1cf4"
const listed: DeviceReport = {
  runtime: "browser", listed: true, modelId: "systema-v6-qwen3-0.6b", family: "qwen3", version: "0.6B-systema-v6-q4f16_1",
  filesSha256: V6_FILES,
}
const unlisted: DeviceReport = { runtime: "model-app", listed: false, name: "qwen3:1.7b" }
const wire = (value: unknown) => DEVICE_REPORT_PREFIX + Buffer.from(JSON.stringify(value), "utf8").toString("base64url")

describe("reading a device report", () => {
  it("reads a listed model and an unlisted one, with or without a vote chooser", () => {
    expect(parseDeviceReport(encodeDeviceReport(listed))).toEqual(listed)
    expect(parseDeviceReport(encodeDeviceReport(unlisted))).toEqual(unlisted)
    expect(parseDeviceReport(encodeDeviceReport({ ...listed, voteChosenBy: "person" }))).toEqual({ ...listed, voteChosenBy: "person" })
    expect(parseDeviceReport(wire({ runtime: "browser", listed: false }))).toEqual({ runtime: "browser", listed: false })
  })

  it("reads the very strings the Window writes", () => {
    // systema-window test/device-models.test.js pins these three literals as its gateway's output
    // for the same inputs: the two repositories agree on the wire by reading one string.
    expect(parseDeviceReport("v1.eyJydW50aW1lIjoiYnJvd3NlciIsImxpc3RlZCI6dHJ1ZSwibW9kZWxJZCI6InN5c3RlbWEtdjYtcXdlbjMtMC42YiIsImZhbWlseSI6InF3ZW4zIiwidmVyc2lvbiI6IjAuNkItc3lzdGVtYS12Ni1xNGYxNl8xIiwiZmlsZXNTaGEyNTYiOiI3YjcyMzQ0NWNiYTg1OWM4MTY5NGFkNmIxM2FlMmNkYWU4YTgzNGNjZTQzNjE1YjY0YTcwN2QxZmQ0NDExOTU1Iiwidm90ZUNob3NlbkJ5IjoibW9kZWwifQ"))
      .toEqual({ ...listed, voteChosenBy: "model" })
    // a listed id whose files the page named as another model's: the Window calls it unlisted
    expect(parseDeviceReport("v1.eyJydW50aW1lIjoiYnJvd3NlciIsImxpc3RlZCI6ZmFsc2UsIm5hbWUiOiJzeXN0ZW1hLXY2LXF3ZW4zLTAuNmIiLCJmaWxlc1NoYTI1NiI6ImVjMTY0ZTBkNjAyMTA3ZTE5NThiMjY5YmNmMDQwM2RkMDZiMTQwMjYzNTcxM2ZjY2ExZTE2NzhhOWVmYjFjZjQifQ"))
      .toEqual({ runtime: "browser", listed: false, name: "systema-v6-qwen3-0.6b", filesSha256: V4_FILES })
    expect(parseDeviceReport("v1.eyJydW50aW1lIjoibW9kZWwtYXBwIiwibGlzdGVkIjpmYWxzZSwibmFtZSI6IlF3ZW4zLTRCLUluc3RydWN0LlE0X0tfTS5nZ3VmIn0"))
      .toEqual({ runtime: "model-app", listed: false, name: "Qwen3-4B-Instruct.Q4_K_M.gguf" })
    // the longest name the Window passes on, and a model app that names none
    expect(parseDeviceReport(wire({ runtime: "model-app", listed: false, name: "x".repeat(120), voteChosenBy: "person" })))
      .toEqual({ runtime: "model-app", listed: false, name: "x".repeat(120), voteChosenBy: "person" })
    expect(parseDeviceReport(wire({ runtime: "model-app", listed: false }))).toEqual({ runtime: "model-app", listed: false })
  })

  it("keeps only the fields it knows", () => {
    expect(parseDeviceReport(wire({ ...listed, agentLabel: "someone else", assurance: "KEEPER_VERIFIED" }))).toEqual(listed)
  })

  it("reads nothing that is not exactly a report", () => {
    const bad: unknown[] = [
      null, undefined, "", "v1.", "v2." + encodeDeviceReport(listed).slice(3), JSON.stringify(listed),
      DEVICE_REPORT_PREFIX + "not base64 !", wire(null), wire([listed]), wire("browser"),
      wire({ ...listed, runtime: "desk" }),
      wire({ ...listed, listed: "true" }),
      wire({ ...listed, voteChosenBy: "nobody" }),
      wire({ runtime: "browser" }),
    ]
    for (const raw of bad) expect(parseDeviceReport(raw as string)).toBeNull()
    expect(parseDeviceReport(wire({ ...unlisted, name: "x".repeat(DEVICE_REPORT_MAX) }))).toBeNull()
  })

  it("takes a listed model's family and version only in the shape Law 38d gives a declaration", () => {
    for (const family of ["Qwen3", "", "qwen 3", "-qwen", "q".repeat(65), UNLISTED_MODEL_FAMILY]) {
      expect(parseDeviceReport(wire({ ...listed, family }))).toBeNull()
    }
    for (const version of ["", " 0.6B", "0.6B\n", "v".repeat(121), 6]) {
      expect(parseDeviceReport(wire({ ...listed, version }))).toBeNull()
    }
    for (const modelId of ["", "Systema", "a b", undefined]) {
      expect(parseDeviceReport(wire({ ...listed, modelId }))).toBeNull()
    }
  })

  it("takes the model page's value for a model's files as 64 hex characters, and always on a listed model", () => {
    // listed is the name and the bytes together
    const { filesSha256: _files, ...nameOnly } = listed
    expect(parseDeviceReport(wire(nameOnly))).toBeNull()
    for (const filesSha256 of ["", V6_FILES.toUpperCase(), V6_FILES.slice(1), V6_FILES + "0", "sha256:" + V6_FILES, 7, null, [V6_FILES]]) {
      expect(parseDeviceReport(wire({ ...listed, filesSha256 }))).toBeNull()
      expect(parseDeviceReport(wire({ runtime: "browser", listed: false, name: "systema-v9-next", filesSha256 }))).toBeNull()
    }
    // an unlisted model the page ran carries the page's value when it gave one
    expect(parseDeviceReport(wire({ runtime: "browser", listed: false, name: "systema-v9-next", filesSha256: V6_FILES })))
      .toEqual({ runtime: "browser", listed: false, name: "systema-v9-next", filesSha256: V6_FILES })
    expect(parseDeviceReport(wire({ runtime: "browser", listed: false, name: "systema-v9-next" })))
      .toEqual({ runtime: "browser", listed: false, name: "systema-v9-next" })
    // no page sees a model app's files: it names none, and it is never a listed model
    expect(parseDeviceReport(wire({ ...unlisted, filesSha256: V6_FILES }))).toBeNull()
    expect(parseDeviceReport(wire({ ...listed, runtime: "model-app" }))).toBeNull()
  })

  it("never lets the device's own name ride on a listed model, or a family on an unlisted one", () => {
    expect(parseDeviceReport(wire({ ...listed, name: "gpt-5" }))).toBeNull()
    expect(parseDeviceReport(wire({ ...unlisted, family: "gpt" }))).toBeNull()
    expect(parseDeviceReport(wire({ ...unlisted, version: "5" }))).toBeNull()
    expect(parseDeviceReport(wire({ ...unlisted, modelId: "systema-v6-qwen3-0.6b" }))).toBeNull()
    for (const name of ["", " padded ", "tab\there", "né", 7]) {
      expect(parseDeviceReport(wire({ ...unlisted, name }))).toBeNull()
    }
  })
})

describe("who can put a report on the wire", () => {
  it("is no browser calling the application across origins: the header is on no allow-list", () => {
    // The Window writes the header itself, server to server. A page on another origin that tried
    // to send it would need the application's CORS preflight to permit it.
    const proxy = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8")
    expect(proxy).toContain("Access-Control-Allow-Headers")
    expect(proxy).not.toContain(DEVICE_REPORT_HEADER)
    expect(DEVICE_REPORT_HEADER).toBe("x-systema-device-report")
    expect(DEVICE_SESSION_HEADER).toBe("x-world-session")
  })
})

describe("the stamp a device move carries", () => {
  it("names a listed model from the Window's list and says it is the Window's report", () => {
    expect(deviceStamp(listed)).toEqual({
      modelFamily: "qwen3",
      modelVersion: "0.6B-systema-v6-q4f16_1",
      onDevice: { assurance: "WINDOW_REPORTED", runtime: "browser", listed: true, modelId: "systema-v6-qwen3-0.6b", filesSha256: V6_FILES },
    })
  })

  it("carries the value for the model's files wherever the page gave one, and never invents it", () => {
    expect(deviceStamp({ runtime: "browser", listed: false, name: "systema-v9-next", filesSha256: V4_FILES })).toEqual({
      modelFamily: "unlisted",
      modelVersion: "systema-v9-next",
      onDevice: { assurance: "WINDOW_REPORTED", runtime: "browser", listed: false, filesSha256: V4_FILES },
    })
    expect(deviceStamp({ runtime: "browser", listed: false, name: "systema-v9-next" }).onDevice).not.toHaveProperty("filesSha256")
    expect(deviceStamp(unlisted).onDevice).not.toHaveProperty("filesSha256")
  })

  it("stamps an unlisted model as unlisted and keeps the device's name as the device's word", () => {
    expect(deviceStamp(unlisted)).toEqual({
      modelFamily: "unlisted",
      modelVersion: "qwen3:1.7b",
      onDevice: { assurance: "WINDOW_REPORTED", runtime: "model-app", listed: false },
    })
    expect(deviceStamp({ runtime: "model-app", listed: false }).modelVersion).toBeUndefined()
  })

  it("says who chose the vote on a judgment and on nothing else", () => {
    const report: DeviceReport = { ...listed, voteChosenBy: "person" }
    expect(deviceStamp(report, { judgment: true }).onDevice.voteChosenBy).toBe("person")
    expect(deviceStamp(report).onDevice).not.toHaveProperty("voteChosenBy")
    expect(deviceStamp({ ...listed, voteChosenBy: "model" }, { judgment: true }).onDevice.voteChosenBy).toBe("model")
  })
})

describe("when a device move stops before it is stamped", () => {
  const agent = { type: "agent" as const }
  const refusal = { status: 403 as const, code: "DEVICE_SESSION_REQUIRED", error: "sign in" }

  it("lets every request without a device report through", () => {
    expect(deviceRefusalOf(agent)).toBeNull()
    expect(deviceRefusalOf(agent, { judgment: true })).toBeNull()
    expect(deviceRefusalOf(null)).toBeNull()
    expect(deviceRefusalOf({ type: "user" }, { judgment: true })).toBeNull()
  })

  it("stops a report that was presented and not admitted, with the reason and its code", () => {
    expect(deviceRefusalOf({ ...agent, deviceRefusal: refusal })).toEqual({
      body: { error: "sign in", code: "DEVICE_SESSION_REQUIRED" }, status: 403,
    })
  })

  it("stops a device judgment that does not say who chose the vote", () => {
    expect(deviceRefusalOf({ ...agent, device: listed }, { judgment: true })).toMatchObject({
      status: 400, body: { code: "DEVICE_VOTE_CHOOSER_REQUIRED" },
    })
    expect(deviceRefusalOf({ ...agent, device: { ...listed, voteChosenBy: "model" } }, { judgment: true })).toBeNull()
    // A filing has no vote to choose.
    expect(deviceRefusalOf({ ...agent, device: listed })).toBeNull()
  })
})
