import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"

/** Public tokenURI target: GET /api/ingot/manifest/<serial> → ERC-721 metadata whose
 *  attributes ARE the provenance manifest. The on-chain manifestHash commits to the
 *  `manifest` field verbatim — anyone can re-hash and compare. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ serial: string }> }) {
  const { serial } = await params
  const ingot = await prisma.ingot.findUnique({ where: { serial: parseInt(serial) } })
  if (!ingot) return NextResponse.json({ error: "no such ingot" }, { status: 404 })
  const m = JSON.parse(ingot.manifest)
  const r = NextResponse.json({
    name: `Systema Ingot #${ingot.serial}`,
    description: `${ingot.coins} coins of ${ingot.entityLabel}, cast ${ingot.createdAt.toISOString().slice(0, 10)} — value that remembers its doing. Provenance rooted in the Systema Constructum chain; sha256(manifest) is committed on-chain as manifestHash.`,
    manifest: m,
    manifestSha256: ingot.manifestHash,
    attributes: [
      { trait_type: "coins", value: Number(ingot.coins) },
      { trait_type: "mined by", value: ingot.entityLabel },
      { trait_type: "house", value: m.house?.label ?? ingot.houseId.slice(0, 12) },
      { trait_type: "vintage", value: ingot.createdAt.toISOString().slice(0, 10) },
      { trait_type: "status", value: ingot.status },
    ],
  })
  r.headers.set("Access-Control-Allow-Origin", "*")
  r.headers.set("Cache-Control", "public, max-age=300")
  return r
}
