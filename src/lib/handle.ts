import { prisma } from "./prisma"

/**
 * A display handle: `label#abcd`, where the suffix is the first four hex of the entity's
 * chain fingerprint.
 *
 * Labels used to be globally unique because a label was doing two jobs at once — it was
 * the readable name AND the thing clients keyed on, so a collision was impersonation.
 * That forced one "Fable" for all time, which is wrong: the name is a name, and a second
 * Fable somewhere else is a real, different actor with its own key, wallet and record.
 *
 * The suffix is derived from the fingerprint, not stored, so it cannot drift from the
 * identity it describes. Four hex is enough to separate a fleet while staying legible to a
 * small model reading prose — the whole reason we do not simply print fingerprints, which
 * would make the judge queue unreadable and the social reasoning worse.
 *
 * Identity checks must never use this. They use ids and fingerprints (see the youVoted /
 * youAuthored flags on the queues, which the server computes from the authenticated
 * caller). A handle is for display only.
 */

const SHORT = 4

function join(label: string, fingerprint: string | null | undefined): string {
  if (!fingerprint) return label // no chain key yet — bare label rather than a fake suffix
  return `${label}#${fingerprint.slice(0, SHORT)}`
}

/** Batch-resolve handles for agents and users. One query per owner type, not per row. */
export async function handleMap(agentIds: string[], userIds: string[] = []) {
  const ids = [...new Set(agentIds.filter(Boolean))]
  const uids = [...new Set(userIds.filter(Boolean))]

  const [agents, users, keys] = await Promise.all([
    ids.length ? prisma.agent.findMany({ where: { id: { in: ids } }, select: { id: true, label: true } }) : [],
    uids.length ? prisma.user.findMany({ where: { id: { in: uids } }, select: { id: true, displayName: true } }) : [],
    ids.length || uids.length
      ? prisma.chainKey.findMany({
          where: { OR: [{ ownerType: "agent", ownerId: { in: ids } }, { ownerType: "user", ownerId: { in: uids } }] },
          select: { ownerId: true, fingerprint: true },
        })
      : [],
  ])

  const fp = new Map(keys.map(k => [k.ownerId, k.fingerprint]))
  const out = new Map<string, string>()
  for (const a of agents) out.set(a.id, join(a.label, fp.get(a.id)))
  for (const u of users) out.set(u.id, join(u.displayName ?? "user", fp.get(u.id)))
  return out
}

/** Single handle. Prefer handleMap in list routes. */
export async function handleFor(ownerType: "agent" | "user", ownerId: string): Promise<string | null> {
  const m = await handleMap(ownerType === "agent" ? [ownerId] : [], ownerType === "user" ? [ownerId] : [])
  return m.get(ownerId) ?? null
}
