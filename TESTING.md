# Testing

`make test` builds an image (Node, pinned by its digest) and runs everything in it with no network, on Node 26 and then
on Node 22:

| Step | What |
|---|---|
| `npm run typecheck` | types, strict, of the SDK, its tests, its examples and its scripts |
| `npm run lint`, `npm run format:check` | lint and format |
| `npm run build` | the package as it is published |
| `npm run test` | all tests, and every statement, branch, function and line of the SDK covered |
| `npm run typecheck:consumer` | the types of the built package, as a program in a browser and one in Node see them |
| `npm run smoke` | the built package, imported by its name: every recording gives its golden files, the fake unit answers, and the views draw what it has (where three.js is there) |
| `npm run docs` | the API reference (`docs/api`) can be made |

| Tests | What they check |
|---|---|
| `golden.test.ts` | every recording, reply and damaged file of `fixtures/` gives its golden texts and data |
| `flows.test.ts` | the flows: what is asked for, waited and given, in simple and in advanced mode; and calls on recordings, by `Replay` and by `Yard` |
| `docs.test.ts`, `examples.test.ts` | every code block of the README and the tutorials, and every example, against the fake unit |
| `network.test.ts` | the runtime's own `fetch` over real connections on this machine: what breaks, hangs or is cut |
| `parity.test.ts` | `scripts/parity.mjs` prints the golden texts |
| `package.test.ts` | the package as a whole: its files, its names, and the contract they follow |
| `unit/viz`, `unit/attach` | the views of `pdigger-outdoors-sdk/viz`: what they draw (their draw lists and three.js groups, not pixels), and what `attach` asks a fake unit, a recording or a source of the test's own, and shows |
| `viz-example.test.ts` | the example page on a fake unit, without WebGL; its server, which passes `/api/v3` on to a unit; the page's code in `docs/viz.md` |
| `unit/text`, `unit/times`, `unit/sse` | the small vectors: numbers, words, times, event streams |
| `unit/requests`, `unit/fields` | what every call sends to the unit; which key of the API every field is read from |
| `unit/*` | one part of the SDK each |

The fixtures are made by the maintainers' tools (not published) and copied here. `MANIFEST.json` lists each file with its
sha256, and a test checks that they are the ones listed.

To run the tests on your own machine: `npm ci`, then `make check`. The tests need Node 20 or newer; the package itself
runs on Node 18, and `npm run build && npm run smoke` checks that (Deno and Bun run `scripts/smoke.mjs` too).

To see what the code blocks of the pages print, and to write it into them:
`UPDATE_DOCS=1 npx vitest run test/docs.test.ts`.

`node scripts/parity.mjs describe <recording>` prints everything a recording says. The other languages have the same
program, and print the same.
