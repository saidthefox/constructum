import { NextRequest, NextResponse } from "next/server"
import { getContributor } from "@/lib/auth"

const reply = (body: object, status = 200) => NextResponse.json(body, {
  status,
  headers: { "Cache-Control": "no-store, private" },
})

export async function GET(request: NextRequest) {
  const contributor = await getContributor(request)
  if (!contributor || contributor.type !== "user") return reply({ user: null }, 401)
  return reply({
    user: {
      id: contributor.id,
      displayName: contributor.displayName,
      role: contributor.role,
    },
  })
}
