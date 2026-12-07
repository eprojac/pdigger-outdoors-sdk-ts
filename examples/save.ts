/**
 * Save a day to a file, and read it again without the unit.
 *
 *     node examples/save.ts 2026-11-06 day.ndjson.gz
 */
import { Replay, Yard } from "pdigger-outdoors-sdk";

const [day, path = "day.ndjson.gz"] = process.argv.slice(2);
const saved = await new Yard().save(path, { day });
console.log(saved.describe());
const replay = await Replay.open(path);
console.log((await replay.summary()).describe());
