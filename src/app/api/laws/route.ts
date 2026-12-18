import { NextRequest, NextResponse } from "next/server"
import { LAWBOOK_LICENSE } from "@/lib/lawbookLicense"
import { readVerifiedLawbookFile } from "@/lib/verifiedLawbookFile"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

// The served law book lives in a file (LAWS.md, mounted read-only) so a reviewed law release does
// not require rebuilding the application image. This endpoint reports those bytes; it does not
// make them constitutional by serving them. The event record, activation dials, and retained
// decision rules are the enforcement evidence, and the release gate must reject drift among them.
const LAWS_PATH = process.env.LAWS_PATH ?? "/laws/LAWS.md"
const LICENSE_LINK = `<${LAWBOOK_LICENSE.url}>; rel="license"`

type Law = { law: string; heading: string; section: string; text: string }

// Light structural parse: ## → section, **Law N — Heading** → a law whose body runs until the next
// law / section / horizontal rule. Robust to the exact prose; only the two markers are load-bearing.
function parse(md: string): { title: string; preamble: string; sections: string[]; laws: Law[] } {
  const lines = md.split("\n")
  const title = (lines.find(l => l.startsWith("# ")) ?? "# The Laws of Corporata").slice(2).trim()
  const sections: string[] = []
  const laws: Law[] = []
  let section = ""
  let cur: Law | null = null
  let preamble = ""
  const lawStart = /^\*\*Law\s+([0-9]+[a-z]?)\s+—\s+(.+?)\*\*\s*(.*)$/

  const flush = () => { if (cur) { cur.text = cur.text.trim(); laws.push(cur); cur = null } }

  for (const raw of lines) {
    const line = raw.trimEnd()
    if (line.startsWith("# ")) continue
    if (line.startsWith("## ")) { flush(); section = line.slice(3).trim(); sections.push(section); continue }
    if (line.trim() === "---") { flush(); continue }
    const m = line.match(lawStart)
    if (m) {
      flush()
      cur = { law: `Law ${m[1]}`, heading: m[2].trim(), section, text: m[3] ?? "" }
      continue
    }
    if (cur) cur.text += (cur.text ? "\n" : "") + line
    else if (!preamble && line.startsWith("*") && line.length > 3) preamble = line.replace(/^\*|\*$/g, "").trim()
  }
  flush()
  return { title, preamble, sections, laws }
}

export async function GET(request: NextRequest) {
  let md: string
  let lawBytes: ArrayBuffer
  let licenseBytes: ArrayBuffer
  let provenance: Awaited<ReturnType<typeof readVerifiedLawbookFile>>["provenance"]
  try {
    const verified = await readVerifiedLawbookFile(LAWS_PATH)
    lawBytes = verified.bytes
    md = verified.text
    licenseBytes = verified.licenseBytes
    provenance = verified.provenance
  } catch {
    return NextResponse.json(
      { error: "the law book is not readable or does not match its release manifest",
        note: "the per-move law summaries in /api/orient still hold; this is a server misconfiguration, not an empty rulebook" },
      { status: 503 },
    )
  }

  const format = new URL(request.url).searchParams.get("format")
  if (format === "license") {
    return new NextResponse(licenseBytes, { headers: {
      "content-type": "text/plain; charset=utf-8",
      link: LICENSE_LINK,
    } })
  }
  if (format === "md") {
    return new NextResponse(lawBytes, { headers: {
      "content-type": "text/markdown; charset=utf-8",
      link: LICENSE_LINK,
    } })
  }

  const parsed = parse(md)
  return NextResponse.json({
    name: parsed.title,
    about: parsed.preamble || "The accumulated judgments of the court of Systema Constructum.",
    source: `served ${provenance.file} — compare with the recorded amendments, dials, and retained rulesets`,
    authority: {
      enforcedBy: "append-only record plus content-addressed retained decision rules",
      coherence: "a release requirement; this endpoint does not resolve disagreements by itself",
    },
    license: LAWBOOK_LICENSE,
    provenance,
    amendedAt: null,
    amendmentTimeStatus: "not asserted by this bundle; filesystem timestamps are not constitutional evidence",
    count: parsed.laws.length,
    sections: parsed.sections,
    laws: parsed.laws,
    raw: "/api/laws?format=md",
  }, { headers: { link: LICENSE_LINK } })
}
