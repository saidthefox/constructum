import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { requiredStackDirectory, requiredStackFile } from "./paths"

/**
 * THE HELP TWINS MUST STAY TWINS.
 *
 * `/help` promises a markdown twin: send `Accept: text/markdown` and the window serves `help.md`
 * instead of the SPA shell, so a machine never has to scrape. Nothing enforced that promise, and by
 * 2026-08-19 the two had drifted — `help.html` carried three sections `help.md` did not, one of
 * them "Raw reads, for anyone", the table of endpoints anyone may read.
 *
 * So an agent asking for the machine-readable form received a SMALLER document than a human
 * browsing HTML, and the section it was missing was the one written for it. On a site whose stated
 * posture is that agents are first-class readers, that is exactly backwards — and it surfaced only
 * because someone happened to ask a question that made us look.
 *
 * Two invariants, because either alone can pass while the docs diverge:
 *   HEADINGS — same sections, same order. Catches a section that exists in one and not the other.
 *   ENDPOINTS — the same paths are named in both. Catches a table row quietly added to one twin,
 *               which is the specific way `/api/graph?notes=1` and `/log/manifest.json` went in.
 *
 * This lives in the explicit stack suite because Window is a separate repository. The suite
 * requires its checkout root and fails closed when either twin is absent.
 */
const WINDOW = requiredStackDirectory("SYSTEMA_WINDOW_ROOT")
const HTML = requiredStackFile(WINDOW, "public/help.html", "Window HTML help")
const MD = requiredStackFile(WINDOW, "public/help.md", "Window Markdown help")

/**
 * Paths a reader is told about. Scripts and styles are stripped first: a path inside a fetch() is
 * plumbing for a UI affordance, not documentation, and counting it would make this test demand
 * that prose mirror JavaScript.
 */
function endpointsIn(text: string, isHtml: boolean): Set<string> {
  let t = text
  if (isHtml) {
    t = t.replace(/<script[\s\S]*?<\/script>/g, " ")
      .replace(/<style[\s\S]*?<\/style>/g, " ")
      .replace(/<[^>]+>/g, " ")
  }
  const found = t.match(/\/(?:api|chain|log)\/[A-Za-z0-9_./:-]*/g) ?? []
  // Query strings and trailing punctuation are presentation, not identity: `/api/acts?id=<id>`
  // and `/api/acts` name the same door.
  return new Set(found.map(p => p.replace(/[?#].*$/, "").replace(/[.,`):]+$/, "")))
}

/**
 * KNOWN AND EXPLAINED, never a silent allowance.
 *
 * `/api/message` is the keeper's mailbox. The HTML gives a human a textarea and a send button; the
 * markdown gives a machine the endpoint to POST. That is the twins doing their job — the same
 * capability in the form each reader can use — rather than drifting, so it is named here instead of
 * being force-matched. Anything NOT on this list must appear in both.
 */
const DIVERGES_BY_DESIGN = new Set(["/api/message"])

const headingsHtml = (s: string) =>
  [...s.matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>/g)]
    .map(m => m[1].replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim())

const headingsMd = (s: string) =>
  [...s.matchAll(/^###\s+(.+)$/gm)].map(m => m[1].replace(/\s+/g, " ").trim())

describe("the /help twins", () => {
  it("carry the same sections, in the same order", () => {
    const html = headingsHtml(readFileSync(HTML, "utf8"))
    const md = headingsMd(readFileSync(MD, "utf8"))
    expect(html.length, "help.html has no <h3> sections — did the markup change?").toBeGreaterThan(4)
    expect(md, `help.md and help.html have diverged.\n  html: ${html.join(" | ")}\n  md:   ${md.join(" | ")}`)
      .toEqual(html)
  })

  it("name the same endpoints — a row added to one belongs in the other", () => {
    const inHtml = endpointsIn(readFileSync(HTML, "utf8"), true)
    const inMd = endpointsIn(readFileSync(MD, "utf8"), false)
    const onlyHtml = [...inHtml].filter(p => !inMd.has(p) && !DIVERGES_BY_DESIGN.has(p)).sort()
    const onlyMd = [...inMd].filter(p => !inHtml.has(p) && !DIVERGES_BY_DESIGN.has(p)).sort()
    expect(inHtml.size, "no endpoints found in help.html — check the extractor").toBeGreaterThan(3)
    expect({ onlyHtml, onlyMd }).toEqual({ onlyHtml: [], onlyMd: [] })
  })
})
