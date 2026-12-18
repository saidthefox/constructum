// The door's own words, read from this checkout's core, for canon.json (make_canon.py reads them from core_texts.json).
// Run from the app's root with its Node 24 (the verify image):
//   npx tsx testdata/a17-canon/core_texts.mts > testdata/a17-canon/core_texts.json
import { tongueError, TONGUE_MISSING } from "../../src/core/tongue"
import {
  EXAMPLES_SHAPE, NEAR_MISS_AFTER_SEMICOLON, TRAILER_EPOCH_DROPPED, TRAILER_SHAPE_A17, TRAILER_SHAPE_A16,
  trailerError, examplesError,
} from "../../src/core/definitions"
import { LAW_EDGE_TYPES, RETIRED_EDGE_TYPES, retiredEdgeTypeError } from "../../src/core/types"
import { ATTESTED_REPLACE_REFUSED, REPLACE_ONLY_CORRECTS } from "../../src/core/ladder"
import { ONE_FILING_NEEDS_DEFINITION } from "../../src/core/reducer"
import { ONE_FILING_NOT_OPEN } from "../../src/lib/oneFiling"

// The reducer and the labels route add " (Amendment 17)" to a tongue refusal (reducer.ts, labels/route.ts).
const tongueInputs: Array<[string, unknown]> = [
  ["missing", undefined], ["empty", ""],
  ["region", "pt-BR"], ["script", "zh-Hant"], ["region, underscore", "en_US"],
  ["extended language subtag", "zh-yue"], ["deprecated code", "iw"], ["grandfathered tag", "i-klingon"],
  ["no linguistic content", "zxx"], ["several languages", "mul"], ["undetermined", "und"], ["uncoded", "mis"],
  ["private use", "qaa"], ["private use, upper bound", "qtz"], ["not listed", "xx"], ["not a code", "english"],
  ["accepted", "en"], ["accepted, case folded", "EN"], ["accepted, three letters", "haw"], ["accepted, Latin", "la"],
]
const tongue = tongueInputs.map(([why, input]) => {
  const said = tongueError(input)
  return { case: why, input: input === undefined ? null : input, refused: said !== null, door: said === null ? null : `${said} (Amendment 17)` }
})

// The door's trailer and clause words on a few bodies (four-field mode, Amendment 17), as the reducer wraps them.
const clause = "e.g.: Levi's 501 jeans; Dickies 874 work pants | not: the Scottish kilt"
const four = "[formal: bracae | substrate: matter | horizon: generations | explicit: yes]"
const five = "[formal: bracae | substrate: matter | horizon: generations | explicit: yes | epoch: 0.01]"
const bodies: Array<[string, string]> = [
  ["four fields with the clause", `… taught as a basic category of dress.\n${clause}\n${four}`],
  ["an epoch still carried", `… taught as a basic category of dress.\n${clause}\n${five}`],
  ["no clause", `… taught as a basic category of dress. ${four}`],
  ["a near-miss after ;", `… dress.\ne.g.: Levi's 501 jeans; Dickies 874 work pants; not: the Scottish kilt\n${four}`],
]
const door = bodies.map(([why, body]) => {
  const said = trailerError(body, 4) ?? examplesError(body, 4)
  return { case: why, body, door: said === null ? null : `${said} (Amendment 17)` }
})

const out = {
  from: "app core (src/core) and lib/oneFiling.ts, read in the Node 24 verify image",
  shapes: { EXAMPLES_SHAPE, TRAILER_SHAPE_A17, TRAILER_SHAPE_A16 },
  words: {
    TRAILER_EPOCH_DROPPED, NEAR_MISS_AFTER_SEMICOLON, ATTESTED_REPLACE_REFUSED, REPLACE_ONLY_CORRECTS,
    ONE_FILING_NEEDS_DEFINITION, ONE_FILING_NOT_OPEN, TONGUE_MISSING,
  },
  lawEdgeTypes: [...LAW_EDGE_TYPES],
  retiredEdgeTypes: [...RETIRED_EDGE_TYPES].map(t => ({ edgeType: t, door: `${retiredEdgeTypeError(t)} (Amendment 17)` })),
  tongue,
  door,
}
process.stdout.write(JSON.stringify(out, null, 2) + "\n")
