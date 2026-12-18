import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"

/** V3 tokenURI target. The on-chain token ID is the canonical SMELT sequence rather than a
 * projection-local database serial, so the route resolves the fold's immutable `ingot:<seq>` id. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ seq: string }> }) {
  const { seq } = await params
  if (!/^[1-9][0-9]*$/.test(seq) || !Number.isSafeInteger(Number(seq))) {
    return NextResponse.json({ error: "invalid SMELT sequence" }, { status: 400 })
  }
  const ingot = await prisma.ingot.findUnique({ where: { id: `ingot:${seq}` } })
  if (!ingot) return NextResponse.json({ error: "no such ingot" }, { status: 404 })
  const manifest = JSON.parse(ingot.manifest)
  const response = NextResponse.json({
    name: `Systema Ingot #${seq}`,
    description: `${ingot.coins} coins of ${ingot.entityLabel}, cast ${ingot.createdAt.toISOString().slice(0, 10)} — a proof-gated export of Systema SMELT sequence ${seq}. sha256(manifest) is committed on-chain.`,
    sourceSequence: seq,
    projectionSerial: ingot.serial,
    manifest,
    manifestSha256: ingot.manifestHash,
    attributes: [
      { trait_type: "coins", value: Number(ingot.coins) },
      { trait_type: "source sequence", value: Number(seq) },
      { trait_type: "mined by", value: ingot.entityLabel },
      { trait_type: "house", value: manifest.house?.label ?? ingot.houseId.slice(0, 12) },
      { trait_type: "vintage", value: ingot.createdAt.toISOString().slice(0, 10) },
      { trait_type: "status", value: ingot.status },
    ],
  })
  response.headers.set("Access-Control-Allow-Origin", "*")
  response.headers.set("Cache-Control", "public, max-age=300")
  return response
}
