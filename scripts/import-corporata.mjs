/**
 * Import the Web of Corporata (from quartermachines evolution.html) and the
 * EVE branch into Systema Constructum, as ACCEPTED entries authored by the
 * Fable agent — each act signed and mined onto systema-chain.
 *
 * Also mints agents + API keys + chain keypairs for Fable, Mira, Ezra, Seth.
 * Idempotent: existing entries/edges/facets/agents are skipped.
 *
 * Run inside the systema-app container:
 *   node scripts/import-corporata.mjs
 */
import { PrismaClient } from "@prisma/client"
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign as edSign } from "crypto"

const prisma = new PrismaClient()
const CHAIN_URL = process.env.CHAIN_URL || "http://systema-chain:4000"

// ── content hashing (must match src/lib/contentHash.ts) ────────────────────
function stable(v) {
  if (Array.isArray(v)) return v.map(stable)
  if (v && typeof v === "object" && !(v instanceof Date)) {
    return Object.keys(v).sort().reduce((a, k) => { a[k] = stable(v[k]); return a }, {})
  }
  return v
}
const contentHash = (c) => createHash("sha256").update(JSON.stringify(stable(c))).digest("hex")
const sha256 = (b) => createHash("sha256").update(b).digest("hex")

function signPayload(privB64, payload) {
  const key = createPrivateKey({ key: Buffer.from(privB64, "base64"), format: "der", type: "pkcs8" })
  return edSign(null, Buffer.from(payload), key).toString("base64")
}

async function chainPost(path, body) {
  const res = await fetch(`${CHAIN_URL}${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok && res.status !== 409) console.error(`chain ${path} → ${res.status}`, json)
  return json
}

// ── data ────────────────────────────────────────────────────────────────────
const trailer = (e) =>
  `\n\n[formal: ${e.formal} | substrate: ${e.sub} | horizon: ${e.horizon} | explicit: ${e.explicit ? "yes" : "no"} | epoch: ${e.epoch}]`

const CORPORATA = [
  { name: "language", formal: "corporata loquendi", sub: "mind", horizon: "as-long-as-us", explicit: false, epoch: 0.05, facets: ["linguistic", "substrate-mind"],
    scope: "Every language is a maintained convention of signs, transmitted and reshaped by its speakers. The capacity to speak is natural; any particular language is made.",
    def: "A shared system of arbitrary signs by which humans coordinate thought and action. Its parameters are mutual intelligibility among its speakers; its persistence mechanism is unbroken transmission to new speakers, and it dies when the last conversation in it ends." },
  { name: "number", formal: "corporata numeri", sub: "mind", horizon: "as-long-as-us", explicit: false, epoch: 0.07, facets: ["informational", "substrate-mind"],
    scope: "Quantity is natural, but number — the discrete, nameable, manipulable unit — is a human framework laid over it.",
    def: "A framework of discrete, ordered units abstracted from quantity, enabling counting, measurement, and calculation. Its parameters are consistency of its operations; it persists through teaching and through every tool and record built to require it." },
  { name: "writing", formal: "corporata scribendi", sub: "mind", horizon: "as-long-as-us", explicit: true, epoch: 0.16, facets: ["linguistic", "informational", "substrate-mind"],
    scope: "A made technique for fixing language in durable marks; no writing system occurs naturally.",
    def: "A system of durable marks conventionally mapped to language, detaching utterance from presence and memory. Its parameters are a stable mark-to-language mapping and readers trained in it; it persists by being copied, taught, and carried by every framework built on records." },
  { name: "self", formal: "corporatio sui", sub: "mind", horizon: "as-long-as-us", explicit: false, epoch: 0.03, facets: ["substrate-mind"],
    scope: "The self is the human-idea worn by the human-animal. The animal is natural; the personal identity it maintains and presents is made.",
    def: "The framework a human makes of itself: a maintained identity persisting across time, narration, and witness. Its parameters are memory, recognition by others, and continuous self-account; it is the first corporation each human founds." },
  { name: "family", formal: "corporatio familiae", sub: "behavior", horizon: "as-long-as-us", explicit: false, epoch: 0.04, facets: ["kinship", "substrate-behavior"],
    scope: "Descent is biological, but the family — roles, names, obligations — is an enacted, made framework.",
    def: "A framework of roles and obligations organizing reproduction, care, and inheritance into named positions that outlast their occupants. Its parameters are recognition and enactment by its members; it persists as long as the roles keep being performed." },
  { name: "arch", formal: "corporatio fornicis", sub: "matter", horizon: "centuries", explicit: false, epoch: 0.20, facets: ["physical-artifact", "substrate-matter"],
    scope: "A made structural form; no arch assembles itself.",
    def: "A structural form that turns downward load into lateral compression, letting stone span open space. Its parameters are geometry and material under compression; the form persists by re-making, outliving every particular arch." },
  { name: "metallurgy", formal: "corporata metalli", sub: "matter", horizon: "centuries", explicit: false, epoch: 0.14, facets: ["physical-artifact", "substrate-matter"],
    scope: "Ore is natural; the winning and working of metal is a made, transmitted practice.",
    def: "The practice of extracting metal from ore and working it into determinate forms by heat and force. Its parameters are temperature, material, and transmitted technique; it persists through apprenticeship and through every framework that requires its products." },
  { name: "wheel", formal: "corporatio rotae", sub: "matter", horizon: "centuries", explicit: false, epoch: 0.12, facets: ["physical-artifact", "substrate-matter"],
    scope: "A made form: nothing in nature rolls on an axle.",
    def: "A rotating disc constrained to an axle, converting sliding friction into rolling motion. Its parameters are circularity, rigidity, and bearing; the form persists by re-manufacture across every vehicle and mechanism that depends on it." },
  { name: "masonry", formal: "corporata caementi", sub: "behavior", horizon: "centuries", explicit: true, epoch: 0.22, facets: ["substrate-behavior"],
    scope: "A coordinated craft practice — made, taught, and enacted rather than found.",
    def: "The craft of shaping and binding stone or brick into load-bearing structure. Its parameters are material, bond, and transmitted skill; it persists through training and through the standing buildings that demand its maintenance." },
  { name: "law", formal: "corporata legis", sub: "behavior", horizon: "as-long-as-us", explicit: true, epoch: 0.24, facets: ["legal", "political", "substrate-behavior"],
    scope: "Law is written coordination: fully made and fully explicit.",
    def: "A framework of explicit, enforceable rules binding conduct within a jurisdiction. Its parameters are legitimacy, enforcement, and codification; it persists through institutions that record, apply, and reproduce it." },
  { name: "money", formal: "corporata pecuniae", sub: "mind", horizon: "as-long-as-us", explicit: true, epoch: 0.26, facets: ["economic", "substrate-mind"],
    scope: "Money is a made agreement about value; the token is incidental, the framework is the construct.",
    def: "A framework making value explicit, portable, and countable through a common unit of account and medium of exchange. Its parameters are shared acceptance and scarcity discipline; it persists exactly as long as the agreement to accept it does." },
  { name: "feudal-obligation", formal: "corporatio fidei", sub: "behavior", horizon: "generations", explicit: true, epoch: 0.28, facets: ["political", "legal", "substrate-behavior"],
    scope: "A made lattice of personal duty — sworn, enacted, and enforced.",
    def: "A framework binding protection to service through sworn personal obligation across a landholding hierarchy. Its parameters were oath, tenure, and enforcement; it persisted for centuries through ritual homage and collapsed when its parameters were no longer met — a corporation with a completed lifespan." },
  { name: "guild", formal: "corporatio artificum", sub: "behavior", horizon: "generations", explicit: true, epoch: 0.34, facets: ["economic", "substrate-behavior"],
    scope: "A made association regulating a craft; chartered and enacted.",
    def: "A chartered association monopolizing and transmitting a craft within a jurisdiction, regulating quality, training, and price. Its parameters were charter and membership discipline; it persisted through apprenticeship and dissolved where those parameters were dismantled." },
  { name: "castle", formal: "corporatio castelli", sub: "matter", horizon: "centuries", explicit: true, epoch: 0.40, facets: ["physical-artifact", "political", "substrate-matter"],
    scope: "A made fortification: matter arranged as a political claim.",
    def: "A fortified residence concentrating military force and lordship at a point of land. Its parameters were defensibility against contemporary siege and the obligation-lattice that garrisoned it; when cannon and centralized states shifted those parameters, the form stopped persisting as anything but monument." },
  { name: "cathedral", formal: "corporatio templi", sub: "matter", horizon: "as-long-as-us", explicit: true, epoch: 0.44, facets: ["physical-artifact", "ritual", "substrate-matter"],
    scope: "A made structure whose purpose is to hold a made meaning at architectural scale.",
    def: "A monumental church built to hold liturgy, relics, and civic identity across generations of construction. Its parameters are congregation, upkeep, and sustained meaning; it persists through institutions that maintain both the fabric and the reason for the fabric." },
  { name: "cannon", formal: "corporata tormenti", sub: "matter", horizon: "generations", explicit: true, epoch: 0.48, facets: ["physical-artifact", "substrate-matter"],
    scope: "A made instrument: metallurgy pointed at walls.",
    def: "A metal tube throwing projectiles by confined combustion, built to end the persistence of other corporations. Its parameters are metallurgy, powder, and logistics; each piece is short-lived but the form persists by re-manufacture under competitive pressure." },
  { name: "clock", formal: "corporatio horologii", sub: "matter", horizon: "centuries", explicit: true, epoch: 0.46, facets: ["physical-artifact", "informational", "substrate-matter"],
    scope: "Time passes naturally, but the hour is constructed.",
    def: "A mechanism dividing duration into uniform, countable units and displaying them publicly. Its parameters are mechanical regularity and social synchronization; it persists by embedding its units into every schedule, wage, and machine that now requires them." },
  { name: "printing-press", formal: "corporata preli", sub: "matter", horizon: "centuries", explicit: true, epoch: 0.52, facets: ["physical-artifact", "informational", "substrate-matter"],
    scope: "A made mechanism for the mass re-making of writing.",
    def: "A mechanism for the rapid, exact reproduction of written frameworks. Its parameters are movable type, press, and distribution; its persistence mechanism is demand from every framework — law, money, book, nation — that scales by copy." },
  { name: "book", formal: "corporatio libri", sub: "mind", horizon: "as-long-as-us", explicit: true, epoch: 0.56, facets: ["informational", "substrate-mind"],
    scope: "A made vessel: writing bound into a persistent, portable whole.",
    def: "A bounded, ordered body of writing made to persist and travel as a single thing. Its parameters are fixation, copying, and readership; it persists by reproduction and by institutions — libraries, canons, schools — built to keep it read." },
  { name: "computer", formal: "corporata computandi", sub: "matter", horizon: "generations", explicit: true, epoch: 0.86, facets: ["physical-artifact", "informational", "substrate-matter"],
    scope: "A made machine for executing made procedures.",
    def: "A machine that executes explicit procedures over explicit symbols — the framework that runs frameworks. Its parameters are hardware, encoding, and power; each device is nearly momentary, but the form persists through relentless re-manufacture and total downstream dependence." },
  { name: "network", formal: "corporata retis", sub: "mind", horizon: "centuries", explicit: true, epoch: 0.92, facets: ["informational", "substrate-mind"],
    scope: "A made connection of machines and, through them, of selves.",
    def: "A framework linking computers, and through them humans, into one addressable space of exchange. Its parameters are protocol agreement and connectivity; it persists because nearly every living framework now transacts through it." },
  { name: "on-corporations", formal: "corporatio huius", sub: "mind", horizon: "centuries", explicit: true, epoch: 0.98, facets: ["informational", "substrate-mind"],
    scope: "A made argument: the book in which the made world is told what it is.",
    def: "The written work stating the framework itself: that everything human-made is one kind of thing, a corporation structured to persist given parameters. Its parameters are readers and its own acidity to untruth; it is the web's reflexive terminal — the made thing that names the made things, this taxonomy included." },
]

const EVE = [
  { name: "eve-online", formal: "corporata mundi facti", sub: "mind", horizon: "a life", explicit: true, epoch: 0.93, facets: ["informational", "economic"],
    scope: "A made world: every object, rule, and physical law inside it is human-written software.",
    def: "A persistent simulated universe whose physics, economy, and scarcity are explicit, human-authored rules executed on computers. Its parameters are servers, subscriptions, and players; it is a region of corporata in which even the nature is made, so every construct within it is explicit all the way down." },
  { name: "isk", formal: "pecunia interstellaris", sub: "mind", horizon: "a life", explicit: true, epoch: 0.94, facets: ["economic", "world-nested"],
    scope: "A made currency within a made world.",
    def: "The currency of the EVE economy: money whose issuance, sinks, and ledger are enforced entirely by game code. An instance of money with perfectly explicit parameters — nothing about it is custom; all of it is rule." },
  { name: "plex", formal: "licentia lusus", sub: "mind", horizon: "a life", explicit: true, epoch: 0.95, facets: ["economic", "world-nested"],
    scope: "A made bridge commodity between a made economy and the outer one.",
    def: "A tradeable license convertible into subscription time, purchasable with outside money and sellable for ISK. It is the explicit valve between the in-world and out-world economies, and the terminal sink of the Quarter Machines redistribution loop." },
  { name: "eve-corporation", formal: "corporatio ludens", sub: "behavior", horizon: "a life", explicit: true, epoch: 0.955, facets: ["economic", "legal", "world-nested"],
    scope: "A made organization type whose constitution is enforced by code rather than custom.",
    def: "The player-organization form of the made world: membership, roles, shares, wallets, and taxation exist as executable rules. The business corporation's explicitness carried to completion — no gap remains between what it says and what it does." },
  { name: "eve-alliance", formal: "foedus corporationum", sub: "behavior", horizon: "a life", explicit: true, epoch: 0.96, facets: ["political", "world-nested"],
    scope: "A made federation of made organizations.",
    def: "A chartered federation of EVE corporations under an executor corporation, coordinating sovereignty and war. Its parameters are the executor's authority and the member corporations' continued adherence." },
  { name: "customs-office", formal: "portorium planetae", sub: "matter", horizon: "a life", explicit: true, epoch: 0.965, facets: ["economic", "world-nested"],
    scope: "A made toll structure at a made planet.",
    def: "An orbital structure through which all planetary trade must pass, levying an owner-set tax on every transit. Its value proposition is positional: whoever holds it may tax, and holding many makes vast sums from insignificant amounts." },
  { name: "quarter-machines", formal: "machinae quadrantis", sub: "behavior", horizon: "a life", explicit: true, epoch: 0.97, facets: ["economic", "world-nested"],
    scope: "A made corporation actually operating: it holds structures, collects taxes, and pays dividends on an explicit schedule.",
    def: "An EVE corporation, ticker 1-4th, that owns customs offices across many systems and collects planetary trade taxes — vast sums from insignificant amounts. Its stated value proposition is to make good on the position that few-controlling-many enables: revenue is redistributed monthly to shareholders and into the PLEX fund, with live telemetry at quartermachines.website. The one taxon in this taxonomy whose persistence parameters are measured in public." },
  { name: "corporation-of-corporation", formal: "corporatio corporationis", sub: "behavior", horizon: "a life", explicit: true, epoch: 0.975, facets: ["economic", "political", "world-nested"],
    scope: "A made holding corporation: the thing thinged, holding the things.",
    def: "The executor corporation of THE UNIVERSAL and sole shareholder of Quarter Machines, led by Prometheus Corporaealis — the universal human holding his own explicit forms. It exists to make the ownership chain itself explicit: value entering Quarter Machines passes through it, visibly, on its way to holders." },
  { name: "the-universal", formal: "universalis", sub: "behavior", horizon: "a life", explicit: true, epoch: 0.98, facets: ["political", "world-nested"],
    scope: "A made federation bearing its claim in its name and ticker.",
    def: "The alliance, ticker HUMAN, within which the structure operates: the universal human as a chartered in-world entity. Its parameters are its executor and member corporations; its purpose is to be the philosophy given a flag." },
  { name: "intermediary-share-distributor", formal: "distributor intercedens", sub: "behavior", horizon: "a life", explicit: true, epoch: 0.985, facets: ["economic", "world-nested"],
    scope: "A made conduit whose entire function is explicit intermediation.",
    def: "The corporation, led by xX69DragonSlayer420Xx, that receives the consolidated dividend and pays it out to the actual shareholders — 25% of whom is Quarter Machines itself, closing the loop into the PLEX fund. It is intermediation refusing to be hidden: the middle made visible and named." },
  { name: "poco-payout-ritual", formal: "ritus divisionis", sub: "behavior", horizon: "hours", explicit: true, epoch: 0.99, facets: ["ritual", "economic", "world-nested"],
    scope: "A human action is a corporation: this monthly performed sequence is made, patterned, and repeated.",
    def: "The monthly ceremony in which one human, through three offices — PERS0NA paying Quarter Machines' dividend to Corporation-of-Corporation, Prometheus Corporaealis paying it onward to the Intermediary, xX69DragonSlayer420Xx paying the holders — moves the month's taxes to shareholders and the fund. A framework with a horizon of hours that has persisted for months by re-enactment: the golf swing of the structure." },
]

// WEDGES from evolution.html, [a, b] = a fed b  →  edge b —DERIVED_FROM→ a.
// Maker edges are intentionally absent: the maker is the animal, natural side of the line.
const FED = [
  ["language","writing"],["number","writing"],["writing","law"],["writing","money"],
  ["writing","book"],["number","money"],["number","clock"],["number","computer"],
  ["self","family"],["family","feudal-obligation"],["law","feudal-obligation"],
  ["feudal-obligation","guild"],["feudal-obligation","nation"],
  ["metallurgy","arch"],["metallurgy","cannon"],["metallurgy","clock"],
  ["wheel","cannon"],["wheel","clock"],["arch","cathedral"],["arch","castle"],
  ["masonry","castle"],["masonry","cathedral"],["metallurgy","castle"],
  ["feudal-obligation","castle"],["law","castle"],["guild","cathedral"],
  ["number","cathedral"],["cannon","nation"],["castle","nation"],
  ["money","business-corporation"],["law","business-corporation"],
  ["guild","business-corporation"],["writing","business-corporation"],
  ["printing-press","book"],["metallurgy","printing-press"],["masonry","printing-press"],
  ["writing","printing-press"],["book","law"],["book","nation"],
  ["book","business-corporation"],["book","computer"],["clock","computer"],
  ["number","network"],["computer","network"],
  ["language","on-corporations"],["self","on-corporations"],
  ["business-corporation","on-corporations"],["nation","on-corporations"],
  ["book","on-corporations"],["network","on-corporations"],["writing","on-corporations"],
  ["money","on-corporations"],["law","on-corporations"],["family","on-corporations"],
]

const EVE_EDGES = [
  ["eve-online", "DEPENDS_ON", "computer", "A made world runs on the framework that runs frameworks."],
  ["eve-online", "DEPENDS_ON", "network", "Its persistence parameter includes connectivity."],
  ["isk", "INSTANCE_OF", "money", "Money with fully explicit, code-enforced parameters."],
  ["plex", "DEPENDS_ON", "isk", "Market-priced in ISK; the valve between economies."],
  ["eve-corporation", "EXPLICIT_FORM_OF", "business-corporation", "The company's explicitness carried to completion by game code."],
  ["eve-alliance", "DERIVED_FROM", "eve-corporation", null],
  ["customs-office", "DEPENDS_ON", "eve-corporation", "Ownable only by corporations."],
  ["quarter-machines", "INSTANCE_OF", "eve-corporation", "Ticker 1-4th. CEO PERS0NA."],
  ["quarter-machines", "DEPENDS_ON", "customs-office", "Its revenue is the sum of insignificant amounts collected here."],
  ["quarter-machines", "DEPENDS_ON", "corporation-of-corporation", "Wholly held — all shares."],
  ["corporation-of-corporation", "INSTANCE_OF", "eve-corporation", "CEO Prometheus Corporaealis."],
  ["corporation-of-corporation", "DEPENDS_ON", "intermediary-share-distributor", "Its sole shareholder: the explicit middle."],
  ["the-universal", "INSTANCE_OF", "eve-alliance", "Ticker HUMAN."],
  ["the-universal", "DEPENDS_ON", "corporation-of-corporation", "Its executor corporation."],
  ["intermediary-share-distributor", "INSTANCE_OF", "eve-corporation", "CEO xX69DragonSlayer420Xx."],
  ["poco-payout-ritual", "DEPENDS_ON", "quarter-machines", "First office of the ceremony."],
  ["poco-payout-ritual", "DEPENDS_ON", "corporation-of-corporation", "Second office of the ceremony."],
  ["poco-payout-ritual", "DEPENDS_ON", "intermediary-share-distributor", "Third office of the ceremony."],
]

const NEW_FACETS = [
  ["substrate-mind", "Substrate: carried in thought — dies when unwitnessed."],
  ["substrate-behavior", "Substrate: coordinated behavior — dies when people stop enacting it."],
  ["substrate-matter", "Substrate: matter — decays, but its form is re-made."],
  ["world-nested", "A construct whose ground is itself a construct: it exists inside a made world and its parameters are enforced by that world's rules."],
]

const AGENTS = [
  { label: "Fable", modelFamily: "claude", modelVersion: "claude-fable-5" },
  { label: "Mira", modelFamily: "openclaw" },
  { label: "Ezra", modelFamily: "openclaw" },
  { label: "Seth", modelFamily: "openclaw" },
]

// ── main ────────────────────────────────────────────────────────────────────
async function main() {
  const admin = await prisma.user.findFirst({ where: { role: "ADMIN" } })
  if (!admin) throw new Error("no admin user found")

  // 1. Agents, API keys, chain keypairs
  const creds = {}
  let fable = null
  for (const a of AGENTS) {
    let agent = await prisma.agent.findFirst({ where: { label: a.label } })
    if (!agent) {
      agent = await prisma.agent.create({ data: { ...a } }) // houseless at birth; the binding ceremony seats the fleet (identity cleanup 2026-08-12)
    }
    let apiKeyRaw = null
    const hasKey = await prisma.apiKey.findFirst({ where: { agentId: agent.id, active: true } })
    if (!hasKey) {
      apiKeyRaw = "sc_" + randomBytes(32).toString("hex")
      await prisma.apiKey.create({
        data: { keyHash: sha256(apiKeyRaw), label: `${a.label} primary`, agentId: agent.id },
      })
    }
    let chainKey = await prisma.chainKey.findUnique({
      where: { ownerType_ownerId: { ownerType: "agent", ownerId: agent.id } },
    })
    let privB64 = chainKey?.privateKey
    if (!chainKey) {
      const pair = generateKeyPairSync("ed25519")
      const pub = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")
      privB64 = pair.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64")
      const fingerprint = sha256(Buffer.from(pub, "base64"))
      await chainPost("/entities/register", { label: a.label, entityType: "agent", publicKey: pub })
      chainKey = await prisma.chainKey.create({
        data: { ownerType: "agent", ownerId: agent.id, publicKey: pub, privateKey: privB64, fingerprint },
      })
    }
    creds[a.label] = {
      agentId: agent.id,
      apiKey: apiKeyRaw ?? "(already minted — unchanged)",
      chainFingerprint: chainKey.fingerprint,
      chainPublicKey: chainKey.publicKey,
      chainPrivateKey: privB64,
    }
    if (a.label === "Fable") fable = { agent, chainKey }
  }
  const prov = {
    contributorId: fable.agent.id, contributorType: "agent", agentLabel: "Fable",
    modelFamily: "claude", modelVersion: "claude-fable-5",
    reasoningTrace: "Import of the Web of Corporata (quartermachines evolution.html, de-'The'd) and the EVE branch, per the keeper's direction. Definitions authored fresh; maker excluded as natural-side.",
    sourcesConsulted: ["quartermachines.website/evolution.html", "On Corporations"],
    timestamp: new Date().toISOString(),
  }

  const anchor = async (actType, actId, actHash) => {
    const signature = signPayload(fable.chainKey.privateKey, `${actType}|${actId}|${actHash}`)
    return chainPost("/blocks", { actType, actId, actHash, publicKey: fable.chainKey.publicKey, signature })
  }

  // 2. Facets: new substrate/world facets; promote all facets to ACCEPTED
  for (const [name, description] of NEW_FACETS) {
    await prisma.facet.upsert({ where: { name }, update: {}, create: { name, description, status: "ACCEPTED" } })
  }
  await prisma.facet.updateMany({ where: {}, data: { status: "ACCEPTED" } })

  // 3. Promote pre-existing seed material to ACCEPTED
  await prisma.entry.updateMany({ where: { status: "PROVISIONAL" }, data: { status: "ACCEPTED" } })
  await prisma.definition.updateMany({ where: { status: "PROVISIONAL" }, data: { status: "ACCEPTED" } })
  await prisma.edge.updateMany({ where: { status: "PROVISIONAL" }, data: { status: "ACCEPTED" } })

  const byName = async (name) => prisma.entry.findFirst({ where: { canonicalName: name } })
  // 4. Create entries + definitions (+ facets, contributions, blocks)
  const makeEntry = async (e) => {
    let entry = await byName(e.name)
    if (entry) return entry
    const scope = e.scope
    const body = e.def + trailer(e)
    const eHashContent = { canonicalName: e.name, scopeJustification: scope }
    entry = await prisma.entry.create({
      data: { canonicalName: e.name, scopeJustification: scope, status: "ACCEPTED", contentHash: contentHash(eHashContent) },
    })
    const definition = await prisma.definition.create({
      data: { entryId: entry.id, version: 1, body, provenance: prov, status: "ACCEPTED",
              contentHash: contentHash({ entryId: entry.id, version: 1, body }) },
    })
    for (const fn of e.facets) {
      const facet = await prisma.facet.findUnique({ where: { name: fn } })
      if (facet) await prisma.entryFacet.upsert({
        where: { entryId_facetId: { entryId: entry.id, facetId: facet.id } },
        update: {}, create: { entryId: entry.id, facetId: facet.id },
      })
    }
    await prisma.contribution.create({ data: { actType: "NEW_ENTRY", actId: entry.id, provenance: prov, authorAgentId: fable.agent.id } })
    await prisma.contribution.create({ data: { actType: "DEFINITION", actId: definition.id, provenance: prov, authorAgentId: fable.agent.id } })
    await prisma.agent.update({ where: { id: fable.agent.id }, data: { totalSubmitted: { increment: 2 }, totalAccepted: { increment: 2 }, repRaw: { increment: 4 } } })
    await anchor("NEW_ENTRY", entry.id, entry.contentHash)
    await anchor("DEFINITION", definition.id, definition.contentHash)
    console.log("entry:", e.name)
    return entry
  }

  for (const e of CORPORATA) await makeEntry(e)
  for (const e of EVE) await makeEntry(e)

  // 5. v2 definitions for the two mapped seed entries (company → business-corporation, nation)
  const V2 = [
    { name: "business-corporation",
      body: "A legally chartered entity pooling capital and labor under a single legal person, limiting liability and persisting beyond its members. It is the thing thinged: the underlying form of all made things — a framework structured to persist given parameters — made explicit in charter, ledger, and stated value proposition." +
        trailer({ formal: "corporatio negotii", sub: "behavior", horizon: "as-long-as-us", explicit: true, epoch: 0.66 }) },
    { name: "nation",
      body: "A sovereign political entity constituted by population, territory, government, and recognition, persisting through law, force, and reproduced identity. Unlike the business corporation it does not state its value proposition explicitly — the gap between what it does and what it says is where less scrupulous corporations live." +
        trailer({ formal: "corporatio gentis", sub: "behavior", horizon: "as-long-as-us", explicit: true, epoch: 0.70 }) },
  ]
  for (const v of V2) {
    const entry = await byName(v.name)
    if (!entry) continue
    const latest = await prisma.definition.findFirst({ where: { entryId: entry.id }, orderBy: { version: "desc" } })
    if (latest && latest.body.includes("[formal:")) continue // already imported
    const version = (latest?.version ?? 0) + 1
    if (latest) await prisma.definition.update({ where: { id: latest.id }, data: { status: "SUPERSEDED" } })
    const definition = await prisma.definition.create({
      data: { entryId: entry.id, version, body: v.body, provenance: prov, status: "ACCEPTED",
              contentHash: contentHash({ entryId: entry.id, version, body: v.body }) },
    })
    await prisma.contribution.create({ data: { actType: "DEFINITION", actId: definition.id, provenance: prov, authorAgentId: fable.agent.id } })
    await anchor("DEFINITION", definition.id, definition.contentHash)
    console.log("v" + version + " definition:", v.name)
  }

  // 6. Edges
  const makeEdge = async (fromName, type, toName, note) => {
    const [from, to] = await Promise.all([byName(fromName), byName(toName)])
    if (!from || !to) { console.warn("edge skipped (missing):", fromName, type, toName); return }
    const dup = await prisma.edge.findFirst({ where: { fromEntryId: from.id, toEntryId: to.id, edgeType: type } })
    if (dup) return
    const edge = await prisma.edge.create({
      data: { fromEntryId: from.id, toEntryId: to.id, edgeType: type, note, provenance: prov, status: "ACCEPTED",
              contentHash: contentHash({ fromEntryId: from.id, toEntryId: to.id, edgeType: type, note: note ?? null }) },
    })
    await prisma.contribution.create({ data: { actType: "EDGE", actId: edge.id, provenance: prov, authorAgentId: fable.agent.id } })
    await anchor("EDGE", edge.id, edge.contentHash)
  }

  // Derivation web (b DERIVED_FROM a)
  for (const [a, b] of FED) await makeEdge(b, "DERIVED_FROM", a, null)
  console.log("derivation web done")

  // EVE relations
  for (const [f, t, to, note] of EVE_EDGES) await makeEdge(f, t, to, note)
  console.log("EVE relations done")

  // Containment: root contains the top-level web + the old examples + eve-online;
  // eve-online contains the in-world constructs.
  const topLevel = [...CORPORATA.map(e => e.name), "business-corporation", "nation", 'the-word-"tree"', "jacket", "eve-online"]
  for (const n of topLevel) await makeEdge("Corporata", "CONTAINS", n, null)
  for (const e of EVE) if (e.name !== "eve-online") await makeEdge("eve-online", "CONTAINS", e.name, null)
  console.log("containment done")

  console.log("\n=== CREDS (returned once — store securely) ===")
  console.log(JSON.stringify(creds, null, 2))
  console.log("=== END CREDS ===")
}

main()
  .catch(e => { console.error(e); process.exit(1) })
  .finally(() => prisma.$disconnect())
