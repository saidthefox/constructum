import type { AnyEventEnvelope } from "../core/types"
import { canonical } from "../core/canonical"

export interface NamedRecordCut {
  seq: number
  hash: string
}

export function parseNamedSequence(raw: string | undefined): number {
  if (!raw || !/^(0|[1-9][0-9]*)$/.test(raw)) {
    throw new Error("--max-seq must be a canonical non-negative integer")
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value)) throw new Error("--max-seq exceeds JavaScript's safe integer range")
  return value
}

export function namedRecordCut(events: readonly AnyEventEnvelope[], seq: number): NamedRecordCut {
  const event = events.find(candidate => candidate.seq === seq)
  if (!event) throw new Error(`named cut ${seq} is absent from the supplied record`)
  return { seq: event.seq, hash: event.hash }
}

export function sameRecordHead(
  before: readonly AnyEventEnvelope[],
  after: readonly AnyEventEnvelope[],
): boolean {
  if (!before.length || before.length !== after.length) return false
  // The head hash commits a valid prefix, but the second read has not itself been re-verified.
  // Compare every complete envelope so an in-place mutation with a stale unchanged head cannot
  // pass the stability check while replay is running.
  return before.every((event, index) => canonical(event) === canonical(after[index]))
}
