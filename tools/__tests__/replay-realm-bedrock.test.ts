import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const root = join(__dirname, "..", "..")
const replay = readFileSync(join(root, "tools", "replay-test.sh"), "utf8")

describe("realm-bound reconstruction bedrock", () => {
  it("selects the exact in-release manifest independently for each realm", () => {
    const prod = replay.match(/  prod\)\n([\s\S]*?)    ;;/)?.[1]
    const staging = replay.match(/  staging\)\n([\s\S]*?)    ;;/)?.[1]
    expect(prod).toContain('BEDROCK_MANIFEST="$ROOT/records/systema-bedrock-provenance-v1.json"')
    expect(prod).not.toContain("systema-staging-bedrock-provenance-v1.json")
    expect(staging).toContain('BEDROCK_MANIFEST="$ROOT/records/systema-staging-bedrock-provenance-v1.json"')
    expect(staging).not.toContain('BEDROCK_MANIFEST="$ROOT/records/systema-bedrock-provenance-v1.json"')
    expect(replay).toContain('[ -f "$BEDROCK_MANIFEST" ] && [ ! -L "$BEDROCK_MANIFEST" ] && [ -r "$BEDROCK_MANIFEST" ]')
    expect(replay).toContain('resolved_bedrock=$(realpath -e -- "$BEDROCK_MANIFEST")')
    expect(replay).toContain('[ "$resolved_bedrock" = "$BEDROCK_MANIFEST" ]')
  })

  it("does not let a caller-selected manifest reach the reconstruction", () => {
    expect(replay).toContain(
      'BEDROCK_MANIFEST_PATH="$BEDROCK_MANIFEST" SYSTEMA_ENVIRONMENT="$K" \\\n' +
      '  "$ROOT/tools/clean-reconstruction-test.sh"',
    )
    expect(replay).not.toContain("export BEDROCK_MANIFEST_PATH")
    expect(replay).not.toMatch(/BEDROCK_MANIFEST=.*\$\{?BEDROCK_MANIFEST_PATH/)
  })
})
