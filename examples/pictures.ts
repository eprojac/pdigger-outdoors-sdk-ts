/**
 * A picture of every vehicle of the last hour, as it came.
 *
 *     node examples/pictures.ts [folder]
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Yard, isOutdoorsError } from "pdigger-outdoors-sdk";

const [folder = "pictures"] = process.argv.slice(2);
mkdirSync(folder, { recursive: true });
const yard = new Yard();
for (const report of await yard.visits({ last: "1h" })) {
  try {
    const picture = await yard.picture({ visit: report.id, when: "arrived" });
    await picture.save(join(folder, `${report.id}.jpg`));
    console.log(picture.describe());
  } catch (error) {
    if (!isOutdoorsError(error)) throw error;
    console.log(report.id, error.code);
  }
}
