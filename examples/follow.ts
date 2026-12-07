/**
 * A report of every visit as it ends; the last hour's first.
 *
 *     node examples/follow.ts [place]
 */
import { Yard } from "pdigger-outdoors-sdk";

const [place] = process.argv.slice(2);
const yard = new Yard();
for await (const report of yard.follow({ place, kind: "all", since: "-1h" })) {
  console.log(report.describe());
}
