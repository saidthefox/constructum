import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { getFlipWriterStatus } from "@/lib/recordRuntime"
import { projectionPosition } from "@/projector/cursor"
import { liveDials } from "@/record/liveDials"
import { databaseInstanceId } from "@/lib/databaseInstance"
import { applicationReleaseId } from "@/lib/applicationRelease"

export const dynamic = "force-dynamic"

/** Readiness is the conjunction the game actually needs: proven record head, unhalted writer,
 * and a read model cursor at that same hash. A listening Next process is not sufficient. */
export async function GET() {
  try {
    const writer = getFlipWriterStatus()
    const [cursor, databaseInstance] = await Promise.all([
      projectionPosition(prisma),
      databaseInstanceId(prisma),
    ])
    const environment = process.env.SYSTEMA_ENVIRONMENT ?? null
    const deployed = environment === "production" || environment === "staging"
    const knownEnvironment = deployed || environment === "development" || environment === "test"
    const releaseId = applicationReleaseId({
      required: deployed,
      enforceImmutable: deployed,
      configuredReleaseId: process.env.SYSTEMA_RELEASE_ID ?? null,
    })
    const releaseBound = !deployed || releaseId !== null
    const ready = knownEnvironment && releaseBound && !!writer && !writer.halted && !!cursor &&
      cursor.seq === writer.seq && cursor.eventHash === writer.hash
    return NextResponse.json({
      ready,
      record: writer ? { seq: writer.seq, hash: writer.hash, halted: writer.halted } : null,
      projection: cursor ? { seq: cursor.seq, hash: cursor.eventHash } : null,
      databaseInstance,
      applicationReleaseId: releaseId,
      lag: writer && cursor ? writer.seq - cursor.seq : null,
      runtimePolicy: {
        environment,
        authority: {
          shadowLog: process.env.SHADOW_LOG === "1",
          flipWrites: process.env.FLIP_WRITES === "1",
        },
        // These are constitutional/runtime switches, not credentials. Publishing the exact
        // effective values lets the isolated parity runner compare the app it is observing with
        // the dials in the folded record instead of copying app environment into an ops service.
        dials: liveDials(),
      },
    }, { status: ready ? 200 : 503 })
  } catch {
    return NextResponse.json({
      ready: false,
      error: "readiness proof failed",
    }, { status: 503 })
  }
}
