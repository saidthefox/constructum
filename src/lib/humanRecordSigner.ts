import { resolveHouse } from "./house"
import { prisma } from "./prisma"
import { commandState } from "./recordRuntime"

/**
 * Resolve the registered actor that may seal a record fact for an already-authenticated human.
 *
 * A World/session subject with a house uses that house. A legacy application user uses their own
 * registered user key. An unseated human has no key, so governance may attest only to the narrow
 * statement the route already proved (for example, “the person behind identity hash X nudged”).
 * That hash owns scarcity only for governance-attested, unseated humans; a registered signer owns
 * its own hand, while the raw human identity never enters the actor field.
 */
export async function humanRecordSigner(identity: string): Promise<string | null> {
  const house = await resolveHouse(identity)
  if (house?.fingerprint) return house.fingerprint

  if (identity.startsWith("user:")) {
    const ownerId = identity.slice("user:".length)
    if (ownerId) {
      const key = await prisma.chainKey.findUnique({
        where: { ownerType_ownerId: { ownerType: "user", ownerId } },
        select: { fingerprint: true },
      })
      if (key?.fingerprint) return key.fingerprint
    }
  }

  return commandState()?.keys.governance ?? null
}
