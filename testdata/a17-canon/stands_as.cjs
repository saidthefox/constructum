// The correction refusal's tail, "The <part> stands as: «…».", computed by the MCP's standsAs (protocol.js in a
// checkout of systema-mcp at the canon's pinned commit, read-only), the JavaScript reading of whitespace the core uses.
// For canon.json (make_canon.py reads it from stands_as.json). Run with Node 24:
//   node testdata/a17-canon/stands_as.cjs <systema-mcp checkout> > testdata/a17-canon/stands_as.json
const { join, resolve } = require("node:path")
if (process.argv.length !== 3) throw new Error("usage: stands_as.cjs <systema-mcp checkout>")
const { standsAs } = require(join(resolve(process.argv[2]), "protocol.js"))
const cases = [
  ["plain", "scope", "Made to keep records."],
  ["a line break with spaces around it", "scope", "Made to keep\n   records."],
  ["CRLF", "scope", "Made to keep\r\nrecords."],
  ["guillemets inside", "formal", "res «melior»"],
  ["examples", "examples", "e.g.: Levi's 501 jeans; Dickies 874 work pants"],
  ["U+FEFF at both ends (JavaScript whitespace)", "scope", "﻿Made to keep records.﻿"],
  ["U+0085 at both ends (not JavaScript whitespace)", "scope", "\u0085Made to keep records.\u0085"],
  ["U+001C at both ends (not JavaScript whitespace)", "scope", "\u001cMade to keep records.\u001c"],
  ["U+00A0 and U+3000 at the ends", "scope", " Made to keep records.　"],
  ["U+0085 beside a line break", "scope", "Made to keep\u0085\nrecords."],
  ["U+2028 line separator", "scope", "Made to keep records."],
  ["a tab beside a line break", "horizon", "centuries\t\n"],
]
const out = cases.map(([why, part, standing]) => ({ case: why, part, standing, tail: standsAs(part, standing) }))
process.stdout.write(JSON.stringify(out, null, 2) + "\n")
