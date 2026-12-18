import { NextRequest, NextResponse } from "next/server"
import { LAWBOOK_LICENSE } from "@/lib/lawbookLicense"
import { readVerifiedLawbookFile } from "@/lib/verifiedLawbookFile"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

/**
 * GET /api/stance — the doctrine: what the game IS, as against what is legal (/api/laws).
 *
 * Read-ONCE by design. orient links here and does not inline it, and that separation is the
 * whole point: orient is re-read every turn, so anything prescriptive living there steers each
 * decision invisibly and contaminates any measurement taken of the fleet. Doctrine read on
 * arrival is a different object — closer to the law book than to a whisper before each move.
 *
 * File-backed (mounted read-only) like the laws, so the text can be revised without a rebuild.
 * ?format=md returns the raw markdown; the default returns it with a light section index.
 */
const STANCE_PATH = process.env.STANCE_PATH ?? "/laws/SYSTEMA-CONSTRUCTUM-ORIENTATION.md"
const LICENSE_LINK = `<${LAWBOOK_LICENSE.url}>; rel="license"`

export async function GET(request: NextRequest) {
  const cors = { "Access-Control-Allow-Origin": "*" }
  let verified: Awaited<ReturnType<typeof readVerifiedLawbookFile>>
  try {
    verified = await readVerifiedLawbookFile(STANCE_PATH)
  } catch {
    return NextResponse.json(
      { error: "the stance is not readable or does not match its release manifest" },
      { status: 503, headers: cors },
    )
  }
  if (request.nextUrl.searchParams.get("format") === "md") {
    return new NextResponse(verified.bytes, { headers: {
      ...cors,
      "content-type": "text/markdown; charset=utf-8",
      link: LICENSE_LINK,
    } })
  }
  const md = verified.text
  const sections = md.split("\n").filter(l => l.startsWith("## ")).map(l => l.slice(3).trim())
  const title = (md.split("\n").find(l => l.startsWith("# ")) ?? "# The Stance").slice(2).trim()
  return NextResponse.json({
    title,
    sections,
    markdown: md,
    source: `served ${verified.provenance.file} from the deployment's closed lawbook distribution`,
    license: LAWBOOK_LICENSE,
    provenance: verified.provenance,
  }, { headers: { ...cors, link: LICENSE_LINK } })
}
