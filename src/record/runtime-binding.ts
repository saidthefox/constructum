export interface RuntimeHead {
  seq: number
  hash: string
  databaseInstance: string
}

export interface ProjectionCut {
  atSeq: number
  atHash: string
  databaseInstance: string
}

/** A monotonic local projection sampled after semantic health cannot legitimately be behind the
 * ready app head sampled immediately before it. Requiring the exact hash as well as sequence turns
 * a stale or wrong loopback database into a hard binding failure; ordinary concurrent progress
 * merely makes this diagnostic retry on its next run. */
export function assertExactRuntimeCut(cut: ProjectionCut, runtime: RuntimeHead): void {
  if (cut.atSeq !== runtime.seq || cut.atHash !== runtime.hash ||
      cut.databaseInstance !== runtime.databaseInstance) {
    throw new Error("database instance and cursor do not exactly match the observed canonical runtime")
  }
}
