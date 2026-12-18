import { PrismaClient } from "@prisma/client"
import { randomBytes, scrypt } from "crypto"

const prisma = new PrismaClient()

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex")
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err)
      else resolve(salt + ":" + key.toString("hex"))
    })
  })
}

const SEED_PROVENANCE = {
  contributorId: "seed",
  contributorType: "system" as const,
  reasoningTrace: "Provisional scaffolding — challenge me.",
  sourcesConsulted: [] as string[],
  timestamp: new Date().toISOString(),
}

async function main() {
  // ── Admin user ───────────────────────────────────────
  const adminPassword = process.env.ADMIN_SEED_PASSWORD
  if (!adminPassword) {
    throw new Error(
      "ADMIN_SEED_PASSWORD env var is required. Set it before running seed.\n" +
      "Example: ADMIN_SEED_PASSWORD=your-strong-password npx prisma db seed"
    )
  }
  const hashedPassword = await hashPassword(adminPassword)
  const admin = await prisma.user.upsert({
    where: { email: "admin@systema.local" },
    update: { hashedPassword }, // update password if re-seeding
    create: {
      email: "admin@systema.local",
      displayName: "System",
      hashedPassword,
      role: "ADMIN",
    },
  })
  console.log("Admin user ready:", admin.email)

  const prov = { ...SEED_PROVENANCE, contributorId: admin.id }

  // ── Kingdom entry: Corporata ─────────────────────────
  let corporata = await prisma.entry.findFirst({ where: { canonicalName: "Corporata" } })
  if (!corporata) {
    corporata = await prisma.entry.create({
      data: {
        canonicalName: "Corporata",
        status: "PROVISIONAL",
        scopeJustification:
          "Corporata is the Kingdom of human-made constructions — the root of the taxonomy itself, defined by human authorship.",
      },
    })
    await prisma.definition.create({
      data: {
        entryId: corporata.id,
        version: 1,
        body: "A human-made framework structured to persist given parameters. The root kingdom: the set of all human constructions, bounded by the natural/constructed distinction.",
        provenance: prov,
        status: "PROVISIONAL",
      },
    })
    await prisma.contribution.create({
      data: {
        actType: "NEW_ENTRY",
        actId: corporata.id,
        provenance: prov,
        authorUserId: admin.id,
      },
    })
    console.log("Seeded: Corporata")
  }

  // ── Starter facets ───────────────────────────────────
  const facetDefs = [
    { name: "economic", description: "Concerned with the production, distribution, or exchange of value. Provisional scaffolding — challenge me." },
    { name: "legal", description: "Constituted by or operative within a system of law. Provisional scaffolding — challenge me." },
    { name: "linguistic", description: "A construct whose substrate is language, symbol, or sign. Provisional scaffolding — challenge me." },
    { name: "political", description: "Concerned with the organization and exercise of collective power. Provisional scaffolding — challenge me." },
    { name: "kinship", description: "Organizes social relations through descent, marriage, or claimed biological connection. Provisional scaffolding — challenge me." },
    { name: "physical-artifact", description: "A human-made material object — shaped, assembled, or produced. Provisional scaffolding — challenge me." },
    { name: "informational", description: "A construct whose primary function is to encode, store, or transmit information. Provisional scaffolding — challenge me." },
    { name: "ritual", description: "A formalized sequence of acts that produces or maintains social reality. Provisional scaffolding — challenge me." },
  ]

  const facets: Record<string, { id: string }> = {}
  for (const fd of facetDefs) {
    const facet = await prisma.facet.upsert({
      where: { name: fd.name },
      update: {},
      create: { name: fd.name, description: fd.description, status: "PROVISIONAL" },
    })
    facets[fd.name] = facet
    console.log("Seeded facet:", fd.name)
  }

  // ── Example entries ──────────────────────────────────
  type ExEntry = {
    canonicalName: string
    scopeJustification: string
    definition: string
    facetNames: string[]
  }

  const examples: ExEntry[] = [
    {
      canonicalName: "nation",
      scopeJustification:
        "A nation is a human-made political and legal construct — a collective agreement about territory, sovereignty, and membership. It persists through institutions, law, and shared narrative.",
      definition:
        "A sovereign political entity constituted by a population, a defined territory, a government, and recognition by other such entities. Its persistence mechanisms include monopoly on legitimate force, legal systems, and the ongoing reproduction of national identity.",
      facetNames: ["political", "legal"],
    },
    {
      canonicalName: "business-corporation",
      scopeJustification:
        "A business corporation is a legal fiction created by human law — a person in the legal sense, with rights and obligations, persisting independently of its individual members.",
      definition:
        "A legally chartered entity that pools capital and labor under a single legal identity, limiting liability and enabling indefinite persistence beyond its founding members. Its parameters are its charter, jurisdiction, and shareholder structure.",
      facetNames: ["economic", "legal"],
    },
    {
      canonicalName: 'the-word-"tree"',
      scopeJustification:
        'The word "tree" is a human-made linguistic construct — a sound-pattern assigned by convention to a category of organisms. The word, not the organism, is the construct.',
      definition:
        'A phonological and orthographic unit in the English language that conventionally refers to a class of perennial plants with woody stems. The construct is the sign; its persistence mechanism is linguistic convention and intergenerational transmission.',
      facetNames: ["linguistic", "informational"],
    },
    {
      canonicalName: "jacket",
      scopeJustification:
        "A jacket is a human-made physical artifact — designed, manufactured, and structured to persist as a garment through material construction.",
      definition:
        "A human-made outer garment covering the torso and arms, constructed from materials shaped and joined by human process. Its parameters are cut, material, and function; its persistence mechanism is physical construction and maintenance.",
      facetNames: ["physical-artifact"],
    },
  ]

  const createdEntries: Record<string, { id: string }> = {}
  for (const ex of examples) {
    let entry = await prisma.entry.findFirst({ where: { canonicalName: ex.canonicalName } })
    if (!entry) {
      entry = await prisma.entry.create({
        data: {
          canonicalName: ex.canonicalName,
          status: "PROVISIONAL",
          scopeJustification: ex.scopeJustification,
        },
      })
      await prisma.definition.create({
        data: {
          entryId: entry.id,
          version: 1,
          body: ex.definition,
          provenance: prov,
          status: "PROVISIONAL",
        },
      })
      // Assign facets
      for (const fn of ex.facetNames) {
        if (facets[fn]) {
          await prisma.entryFacet.upsert({
            where: { entryId_facetId: { entryId: entry.id, facetId: facets[fn].id } },
            update: {},
            create: { entryId: entry.id, facetId: facets[fn].id },
          })
        }
      }
      await prisma.contribution.create({
        data: {
          actType: "NEW_ENTRY",
          actId: entry.id,
          provenance: prov,
          authorUserId: admin.id,
        },
      })
      console.log("Seeded entry:", ex.canonicalName)
    }
    createdEntries[ex.canonicalName] = entry
  }

  // ── Example edge: business-corporation —EXPLICIT_FORM_OF→ nation ──
  const bizCorp = createdEntries["business-corporation"]
  const nation = createdEntries["nation"]
  if (bizCorp && nation) {
    const existingEdge = await prisma.edge.findFirst({
      where: { fromEntryId: bizCorp.id, toEntryId: nation.id, edgeType: "EXPLICIT_FORM_OF" },
    })
    if (!existingEdge) {
      const edge = await prisma.edge.create({
        data: {
          fromEntryId: bizCorp.id,
          toEntryId: nation.id,
          edgeType: "EXPLICIT_FORM_OF",
          note: "The business corporation is a creature of national law — it exists as an explicit institutional form that the nation-state creates and sustains.",
          provenance: prov,
          status: "PROVISIONAL",
        },
      })
      await prisma.contribution.create({
        data: { actType: "EDGE", actId: edge.id, provenance: prov, authorUserId: admin.id },
      })
      console.log("Seeded edge: business-corporation —EXPLICIT_FORM_OF→ nation")
    }
  }

  console.log("Seed complete.")
}

main()
  .catch(e => { console.error(e); process.exit(1) })
  .finally(() => prisma.$disconnect())
