/**
 * What is at a place, as it changes.
 *
 *     node examples/watch.ts weighbridge
 */
import { Yard } from "pdigger-outdoors-sdk";

const [place] = process.argv.slice(2);
const yard = new Yard();
let shown = "";
for await (const now of yard.watch({ place })) {
  const objects = now.describe().split("\n").slice(1).join("\n");
  if (objects !== shown) {
    shown = objects;
    console.log(now.describe());
  }
}
