/**
 * What a saved file tells.
 *
 *     node examples/replay.ts yard.ndjson.gz
 */
import { Replay } from "pdigger-outdoors-sdk";

const [path = "yard.ndjson"] = process.argv.slice(2);
const replay = await Replay.open(path);
console.log(replay.describe());
console.log((await replay.summary()).describe());
for (const place of await replay.places()) {
  console.log((await replay.now(place.id)).describe());
}
