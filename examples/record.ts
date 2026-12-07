/**
 * Record the live messages for some seconds (advanced mode).
 *
 *     node examples/record.ts live.ndjson.gz 60
 */
import { OutdoorsClient } from "pdigger-outdoors-sdk";

const [path = "live.ndjson.gz", seconds = "60"] = process.argv.slice(2);
const unit = new OutdoorsClient();
const saved = await unit.record(path, { seconds: Number(seconds) });
console.log(saved.describe());
unit.close();
