import { PrismaClient } from "@prisma/client"

// BIGINT columns (coin base units) come back as JS BigInt, which JSON.stringify
// refuses to serialize. Base units live far below 2^53 today, so a plain Number
// is exact — and if that ever stops being true, this throws rather than silently
// serializing a wrong amount. Exact or loud, never quietly off.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
;(BigInt.prototype as any).toJSON = function () {
  const n = Number(this)
  if (!Number.isSafeInteger(n)) {
    throw new TypeError(`BigInt ${this} exceeds Number.MAX_SAFE_INTEGER — refusing lossy JSON serialization`)
  }
  return n
}

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["query", "error", "warn"] : ["error"],
  })

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma
