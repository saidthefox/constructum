import { createHash } from "node:crypto"
import { canonical } from "../core/canonical"
import { decryptSecret, encryptSecret } from "../lib/keycrypt"
import { prisma } from "../lib/prisma"

export interface CeremonyHttpResult<T = unknown> {
  body: T
  status: number
  replayed?: boolean
}

interface ReceiptRow {
  requestHash: string
  planCiphertext: string
  responseCiphertext: string | null
  statusCode: number | null
}

type CeremonyRuntime = typeof globalThis & {
  __systemaCeremonyReceiptChainsV1?: Map<string, Promise<unknown>>
}

const runtime = globalThis as CeremonyRuntime
const chains = runtime.__systemaCeremonyReceiptChainsV1 ??= new Map<string, Promise<unknown>>()
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex")

interface SealedReceiptValue<T> {
  v: 1
  receiptId: string
  kind: "plan" | "response"
  value: T
}

function decode<T>(ciphertext: string, receiptId: string, kind: SealedReceiptValue<T>["kind"]): T {
  const sealed = JSON.parse(decryptSecret(ciphertext)) as Partial<SealedReceiptValue<T>>
  if (sealed.v !== 1 || sealed.receiptId !== receiptId || sealed.kind !== kind || !("value" in sealed)) {
    throw new Error(`ceremony ${kind} ciphertext is not bound to this receipt`)
  }
  return sealed.value as T
}

function encode(receiptId: string, kind: SealedReceiptValue<unknown>["kind"], value: unknown): string {
  return encryptSecret(JSON.stringify({ v: 1, receiptId, kind, value } satisfies SealedReceiptValue<unknown>))
}

async function serialize<T>(id: string, work: () => Promise<T>): Promise<T> {
  const prior = chains.get(id) ?? Promise.resolve()
  const running = prior.catch(() => undefined).then(work)
  chains.set(id, running)
  try {
    return await running
  } finally {
    if (chains.get(id) === running) chains.delete(id)
  }
}

/**
 * Execute one DB-first ceremony behind an encrypted, crash-resumable response receipt.
 *
 * Without a caller id this deliberately preserves the v1-era behavior. With an id, the plan is
 * durable before `execute` runs. A process death may therefore repeat the callback, so callbacks
 * must create resources by the IDs in `plan` and use the same command id at the record door.
 */
export async function withCeremonyReceipt<P>(opts: {
  scope: string
  actor: string
  requestId?: string
  request: unknown
  makePlan: () => P
  execute: (plan: P) => Promise<CeremonyHttpResult>
}): Promise<CeremonyHttpResult> {
  if (!opts.requestId) return opts.execute(opts.makePlan())

  const actorHash = sha256(opts.actor)
  const id = sha256(canonical({ scope: opts.scope, actor: actorHash, requestId: opts.requestId }))
  const requestHash = sha256(canonical(opts.request))

  return serialize(id, async () => {
    let row = await prisma.ceremonyReceipt.findUnique({ where: { id } }) as ReceiptRow | null
    if (row && row.requestHash !== requestHash) {
      return { body: { error: "idempotency key already used for a different ceremony request" }, status: 409 }
    }

    if (!row) {
      const plan = opts.makePlan()
      try {
        row = await prisma.ceremonyReceipt.create({
          data: {
            id,
            scope: opts.scope,
            actorHash,
            requestHash,
            planCiphertext: encode(id, "plan", plan),
          },
        }) as ReceiptRow
      } catch {
        // A second app process can race the unique primary key even though ordinary production
        // holds one writer lease. Re-read the winner and apply the same byte-identity check.
        row = await prisma.ceremonyReceipt.findUnique({ where: { id } }) as ReceiptRow | null
        if (!row) throw new Error("ceremony receipt creation failed without a durable winner")
        if (row.requestHash !== requestHash) {
          return { body: { error: "idempotency key already used for a different ceremony request" }, status: 409 }
        }
      }
    }

    if (row.responseCiphertext !== null && row.statusCode !== null) {
      const sealed = decode<{ body: unknown; status: number }>(row.responseCiphertext, id, "response")
      if (sealed.status !== row.statusCode) throw new Error("ceremony response status is not bound to its ciphertext")
      return { body: sealed.body, status: sealed.status, replayed: true }
    }

    const result = await opts.execute(decode<P>(row.planCiphertext, id, "plan"))
    // 5xx is operational and retryable. Everything else is the stable result of this exact
    // authenticated intent, including a constitutional refusal.
    if (result.status < 500) {
      await prisma.ceremonyReceipt.update({
        where: { id },
        data: {
          responseCiphertext: encode(id, "response", { body: result.body, status: result.status }),
          statusCode: result.status,
        },
      })
    }
    return result
  })
}
