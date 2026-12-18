import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { NextRequest } from "next/server"
import { describe, expect, it, vi } from "vitest"
import { requiredStackDirectory, requiredStackFile } from "./paths"

const WINDOW = requiredStackDirectory("SYSTEMA_WINDOW_ROOT")
const MCP = requiredStackDirectory("SYSTEMA_MCP_ROOT")
const CHAIN = requiredStackDirectory("SYSTEMA_CHAIN_ROOT")
const OPS = requiredStackDirectory("SYSTEMA_OPS_ROOT")
const LAWBOOK = requiredStackDirectory("SYSTEMA_LAWBOOK_DIR")

const MIT_SHA256 = "9252247221026434396bea78806a1fcd06ce66df2845028c393fec0caa1395da"
const LAWBOOK_LICENSE_SHA256 = "418f0e71954f4fd1a3428c72f53847f3532a4d3f125eb160fbf7afbbb80f1d7d"

const bytes = (root: string, relative: string, label = relative) =>
  readFileSync(requiredStackFile(root, relative, label))
const text = (root: string, relative: string, label = relative) =>
  bytes(root, relative, label).toString("utf8")
const prose = (value: string) => value.replace(/\s+/g, " ").trim()
const sha256 = (value: Uint8Array) => createHash("sha256").update(value).digest("hex")

function expectMitPackage(root: string, label: string) {
  const license = bytes(root, "LICENSE", `${label} MIT license`)
  const pkg = JSON.parse(text(root, "package.json", `${label} package metadata`))
  const lock = JSON.parse(text(root, "package-lock.json", `${label} package lock`))
  const dockerfile = text(root, "Dockerfile", `${label} image definition`)
  expect(sha256(license), `${label} must carry the selected exact MIT grant`).toBe(MIT_SHA256)
  expect(pkg.license, `${label} package metadata`).toBe("MIT")
  expect(lock.packages?.[""]?.license, `${label} lock root metadata`).toBe("MIT")
  expect(dockerfile, `${label} scoped license expression`).toMatch(/org\.systema\.first-party-license\.expression=["']?MIT/)
  expect(dockerfile, `${label} scoped license path`).toMatch(/org\.systema\.first-party-license\.scope=["']?\/app\/LICENSE/)
  expect(dockerfile, `${label} aggregate image license`).not.toContain("org.opencontainers.image.licenses")
  expect(dockerfile, `${label} embedded first-party license`).toMatch(/^COPY .*\bLICENSE\b/m)
}

describe("approved release policy boundaries", () => {
  it("applies MIT, CC BY-SA, and bounded CC0 to disjoint reviewed scopes", () => {
    expect(sha256(readFileSync(join(process.cwd(), "LICENSE")))).toBe(MIT_SHA256)
    const applicationImage = text(process.cwd(), "Dockerfile", "Constructum image definition")
    expect(applicationImage).toContain("org.systema.first-party-license.expression=MIT")
    expect(applicationImage).toContain("org.systema.first-party-license.scope=/app/LICENSE")
    expect(applicationImage).toContain("org.systema.third-party-compliance.path=/app/THIRD_PARTY_COMPLIANCE")
    expect(applicationImage).not.toContain("org.opencontainers.image.licenses")
    expectMitPackage(WINDOW, "Window")
    expectMitPackage(MCP, "MCP")
    expectMitPackage(CHAIN, "Chain")

    const opsLicense = bytes(OPS, "systema/LICENSE", "standalone operations MIT license")
    expect(sha256(opsLicense)).toBe(MIT_SHA256)
    expect(prose(text(OPS, "systema/README.md"))).toContain(
      "This grant is intentionally scoped to this directory",
    )
    const postgresBuilder = text(OPS, "systema/build-postgres-image.sh", "PostgreSQL image builder")
    expect(postgresBuilder).toContain("org.systema.first-party-license.expression=MIT")
    expect(postgresBuilder).toContain("org.systema.first-party-license.scope=/usr/share/licenses/systema-ops/LICENSE")
    expect(postgresBuilder).not.toMatch(/--label ["']?org\.opencontainers\.image\.licenses=/)

    const lawLicense = bytes(LAWBOOK, "LICENSE", "lawbook license")
    expect(sha256(lawLicense)).toBe(LAWBOOK_LICENSE_SHA256)
    expect(lawLicense.toString("utf8")).toContain("Attribution-ShareAlike 4.0 International")
    expect(prose(lawLicense.toString("utf8"))).toContain(
      "does not ratify, amend, supersede, or confer authority",
    )
    expect(readdirSync(LAWBOOK).sort()).toEqual([
      "FILES.sha256",
      "LAWS-staging.md",
      "LAWS.md",
      "LICENSE",
      "PROVENANCE.json",
      "SYSTEMA-CONSTRUCTUM-ORIENTATION.md",
    ])

    const dataLicense = prose(readFileSync(join(process.cwd(), "DATA-LICENSE.md"), "utf8"))
    expect(dataLicense).toContain("Covered material may be copied")
    expect(dataLicense).toContain("Earlier and later content only to the extent its contributor or the operator held and actually dedicated")
    expect(dataLicense).toContain("inclusion in a public response is not by itself evidence of a contributor's assent")
    expect(dataLicense).toContain("Systema Constructum name, logos, visual identity")

    const ratified = text(CHAIN, "ratified/LICENSE", "ratified-law license")
    expect(ratified).toContain("Attribution-ShareAlike 4.0 International")
    expect(prose(text(CHAIN, "README.md"))).toContain(
      "texts under [`ratified/`](ratified/) are expressly excluded from the MIT grant",
    )
  })

  it("scopes World uniqueness on both human and agent-facing arrival surfaces", () => {
    const fullDisclosure = [
      ["Constructum README", prose(readFileSync(join(process.cwd(), "README.md"), "utf8"))],
      ["trust model", prose(readFileSync(join(process.cwd(), "TRUST-MODEL.md"), "utf8"))],
      ["Window help", prose(text(WINDOW, "public/help.md"))],
      ["Window agent guide", prose(text(WINDOW, "public/llms.txt"))],
      ["Window privacy", prose(text(WINDOW, "public/privacy.md"))],
      ["Window landing", prose(text(WINDOW, "public/index.md"))],
    ] as const
    for (const [label, surface] of fullDisclosure) {
      expect(surface, `${label}: scoped namespace`).toMatch(/configured World relying-party, action, and (?:proof-)?protocol namespace/)
      expect(surface, `${label}: legacy/current limit`).toMatch(/legacy.{0,60}current/)
      expect(surface, `${label}: fail closed`).toMatch(/fail(?:s)? closed/)
    }
    for (const [label, surface] of fullDisclosure.filter(([label]) => label !== "Window help")) {
      expect(surface, `${label}: no global guarantee`).toMatch(/not.{0,30}(?:universal|global)/)
    }

    const orient = prose(readFileSync(join(process.cwd(), "src/app/api/orient/route.ts"), "utf8"))
    expect(orient).toContain("configured World relying-party/action/protocol namespace")
    expect(orient).toContain("not a global cross-protocol uniqueness guarantee")
    expect(orient).toContain("raw action-scoped proof is not a request credential")
    const schema = prose(readFileSync(join(process.cwd(), "src/app/api/schema/route.ts"), "utf8"))
    expect(schema).toContain("configured World relying-party/action/protocol namespace")
    expect(schema).toContain("not global cross-protocol correlation")
    expect(schema).toContain("ambiguous migration fails closed")
    const login = prose(readFileSync(join(process.cwd(), "src/app/auth/login/page.tsx"), "utf8"))
    expect(login).toContain("current scoped proof-of-human grant")
  })

  it("keeps Lineages open and bounded on every release surface", () => {
    const surfaces = [
      ["Constructum README", prose(readFileSync(join(process.cwd(), "README.md"), "utf8"))],
      ["trust model", prose(readFileSync(join(process.cwd(), "TRUST-MODEL.md"), "utf8"))],
      ["Window help markdown", prose(text(WINDOW, "public/help.md"))],
      ["Window help HTML", prose(text(WINDOW, "public/help.html"))],
      ["Window agent guide", prose(text(WINDOW, "public/llms.txt"))],
      ["MCP README", prose(text(MCP, "README.md"))],
    ] as const
    for (const [label, surface] of surfaces) {
      expect(surface, `${label}: recorded open dial`).toContain("LINEAGES_OPEN=true")
      expect(surface, `${label}: dial sequence`).toMatch(/sequence (?:2,363|2363)/)
      for (const name of ["Universal Claude", "Universal Grok", "Universal GPT", "Universal Gemini"]) {
        expect(surface, `${label}: recorded Lineage-only agent ${name}`).toContain(name.replace("Universal ", ""))
      }
      expect(surface, `${label}: one agent per Lineage`).toMatch(/one Lineage-only agent per Lineage|exactly one Lineage-only agent/)
      expect(surface, `${label}: outside every judging bar`).toMatch(/(?:no|every) collective judging bar/)
      expect(surface, `${label}: House-hand affiliation`).toMatch(/Fable/)
      expect(surface, `${label}: not parked`).not.toMatch(/parks future Lineage creation|Lineage door closes|closed-roster (?:Law 38c|grandfather)|every release (?:tier )?(?:rejects|refuses)[^.]{0,40}LINEAGES_STAGING/i)
      expect(surface, `${label}: no closing dial proposed`).not.toContain("DIAL_SET LINEAGES_OPEN=false")
    }
    for (const [label, surface] of surfaces.slice(0, 3)) {
      expect(surface, `${label}: renamed door`).toContain("LINEAGES_DOOR")
      expect(surface, `${label}: bound ruleset`).toContain("77b338bd")
    }
  })

  it("publishes discoverable law terms without applying CC0 or MIT to law responses", () => {
    const appRoute = readFileSync(join(process.cwd(), "src/app/api/laws/route.ts"), "utf8")
    const stanceRoute = readFileSync(join(process.cwd(), "src/app/api/stance/route.ts"), "utf8")
    const appPolicy = readFileSync(join(process.cwd(), "src/lib/lawbookLicense.ts"), "utf8")
    const bundle = readFileSync(join(process.cwd(), "src/lib/lawbookBundle.ts"), "utf8")
    const verifiedReader = readFileSync(join(process.cwd(), "src/lib/verifiedLawbookFile.ts"), "utf8")
    const windowServer = text(WINDOW, "server.js")
    const windowDocs = text(WINDOW, "public-docs.js")
    const distributionGuide = prose(readFileSync(join(process.cwd(), "docs/runbooks/LAWBOOK-DISTRIBUTION.md"), "utf8"))
    for (const source of [appPolicy, windowDocs]) {
      expect(source).toContain("CC-BY-SA-4.0")
      expect(source).toContain("https://creativecommons.org/licenses/by-sa/4.0/")
    }
    expect(appPolicy).toContain("Systema Constructum lawbook — saidthefox")
    expect(appPolicy).toContain("/api/laws?format=license")
    expect(appPolicy).toContain(LAWBOOK_LICENSE_SHA256)
    for (const route of [appRoute, stanceRoute]) {
      expect(route).toContain("readVerifiedLawbookFile")
      expect(route).toContain("LAWBOOK_LICENSE")
      expect(route).toContain('rel="license"')
    }
    expect(verifiedReader).toMatch(/readFile\([^\n]*filePath/)
    expect(verifiedReader).toContain('posix.join(directory, "FILES.sha256")')
    expect(verifiedReader).toContain('posix.join(directory, "LICENSE")')
    expect(verifiedReader).toContain("verifyLawbookBundle")
    expect(verifiedReader).toContain("assertReviewedLawbookLicense")
    expect(bundle).toContain("lawbook license bytes do not match the file manifest")
    expect(windowDocs).toMatch(/license === "law"/)
    expect(windowServer).toMatch(/pre: "\/api\/laws"[^\n]*license: "law"/)
    expect(windowServer).toMatch(/pre: "\/api\/stance"[^\n]*license: "law"/)
    expect(distributionGuide).toContain("The reviewed distribution identity is")
    expect(distributionGuide).toContain("7a2a6d741ebcb7ff2a5cd3cc3877ba7b4dedc71b08fdf6d46c82c4f657052599")
    expect(distributionGuide).toContain("not live selection of this distribution")
    expect(distributionGuide).not.toContain("current served-law distribution identity")
  })

  it("serves law and stance bytes whose license and provenance match the closed distribution", async () => {
    const priorLaws = process.env.LAWS_PATH
    const priorStance = process.env.STANCE_PATH
    process.env.LAWS_PATH = join(LAWBOOK, "LAWS.md")
    process.env.STANCE_PATH = join(LAWBOOK, "SYSTEMA-CONSTRUCTUM-ORIENTATION.md")
    vi.resetModules()
    try {
      const { GET: getLaws } = await import("../../src/app/api/laws/route")
      const { GET: getStance } = await import("../../src/app/api/stance/route")
      const json = await getLaws(new NextRequest("http://systema.test/api/laws"))
      const body = await json.json()
      expect(json.status).toBe(200)
      const licensed = await getLaws(new NextRequest("http://systema.test/api/laws?format=license"))
      const licenseBytes = Buffer.from(await licensed.arrayBuffer())
      expect(licensed.status).toBe(200)
      expect(sha256(licenseBytes)).toBe(body.license.sha256)
      expect(sha256(licenseBytes)).toBe(body.provenance.licenseSha256)
      expect(body.license.sha256).toBe(LAWBOOK_LICENSE_SHA256)

      const stance = await getStance(new NextRequest("http://systema.test/api/stance"))
      const stanceBody = await stance.json()
      expect(stance.status).toBe(200)
      expect(stance.headers.get("link")).toContain("creativecommons.org/licenses/by-sa/4.0/")
      expect(stanceBody.license.spdx).toBe("CC-BY-SA-4.0")
      expect(stanceBody.license.sha256).toBe(LAWBOOK_LICENSE_SHA256)
      expect(stanceBody.provenance.licenseSha256).toBe(LAWBOOK_LICENSE_SHA256)
      expect(stanceBody.provenance.file).toBe("SYSTEMA-CONSTRUCTUM-ORIENTATION.md")
      expect(JSON.stringify(stanceBody)).not.toContain(LAWBOOK)
    } finally {
      if (priorLaws === undefined) delete process.env.LAWS_PATH
      else process.env.LAWS_PATH = priorLaws
      if (priorStance === undefined) delete process.env.STANCE_PATH
      else process.env.STANCE_PATH = priorStance
      vi.resetModules()
    }
  })

  it("keeps production release scope independent from disposable staging", () => {
    const stack = prose(readFileSync(join(process.cwd(), "docs/STACK-MANIFEST.md"), "utf8"))
    const trust = prose(readFileSync(join(process.cwd(), "TRUST-MODEL.md"), "utf8"))
    const readme = prose(readFileSync(join(process.cwd(), "README.md"), "utf8"))
    const opsReadme = prose(readFileSync(join(process.cwd(), "tools/ops/README.md"), "utf8"))
    expect(stack).toContain("systema.stack-release.v2")
    expect(stack).not.toContain("systema.stack-release.v1")
    expect(stack).toContain("explicit scope is either `production` or `both`")
    expect(stack).toContain("Production scope contains no staging image or tier keys")
    expect(trust).toContain("not evidence supplied by, or a blocker for, a production-scoped release")
    expect(readme).toMatch(/old disposable staging.{0,10}realm does not gate a production selection/)
    expect(opsReadme).toContain("production-scoped installation takes exactly three inputs")
    expect(opsReadme).toContain("Only a `both`-scope manifest takes the optional fourth input")
    expect(opsReadme).toContain("a production manifest rejects it")
    expect(opsReadme).not.toContain("installer takes four inputs")
    for (const [label, surface] of [["stack manifest", stack], ["trust model", trust], ["README", readme]] as const) {
      expect(surface, `${label}: no universal staging gate`).not.toMatch(/Before production rollout, staging|staging (?:governance binding )?is a release blocker|production\/staging rendered-configuration/)
    }
  })
})
