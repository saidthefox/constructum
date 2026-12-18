import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { newCommandKey } from "./commandKey"

const V2_COMMAND_ID = /^[A-Za-z0-9._:-]{1,128}$/ // core/protocol.ts commandEnvelopeV2Error
const root = join(__dirname, "..", "..")

describe("browser command keys", () => {
  it("are valid v2 command ids, fresh per call, and keep only safe label characters", () => {
    const a = newCommandKey("admin.challenge")
    const b = newCommandKey("admin.challenge")
    expect(a).toMatch(V2_COMMAND_ID)
    expect(a).not.toBe(b)
    expect(newCommandKey("contribute.ENTRY")).toMatch(/^ui\.contribute\.ENTRY\.[0-9a-f]{32}$/)
    expect(newCommandKey("a b/c?")).toMatch(/^ui\.a-b-c-\.[0-9a-f]{32}$/)
    expect(newCommandKey("x".repeat(500))).toMatch(V2_COMMAND_ID)
  })

  it("is sent by every form that submits a command (the court, lineage and contribute forms)", () => {
    // 2026-10-07: the court's Resolve Challenge button failed with "protocol v2 requires a
    // caller-supplied idempotency key"; so did every other command form in the app.
    for (const file of ["src/components/AdminConsole.tsx", "src/components/LineageConsole.tsx", "src/app/contribute/page.tsx"]) {
      const source = readFileSync(join(root, file), "utf8")
      expect(source, file).toContain('import { newCommandKey } from "@/lib/commandKey"')
      expect(source, file).toMatch(/"Idempotency-Key": newCommandKey\(/)
    }
  })
})
