/** Do the cameras of every place agree, and how much of each visit did each of them see? */
import { Yard } from "pdigger-outdoors-sdk";

const yard = new Yard();
for (const place of await yard.places()) {
  console.log((await yard.alignment(place.id)).describe());
}
for (const report of await yard.visits({ last: "1h" })) {
  const shares = report.visit.cameras.flatMap(({ stream, share }) =>
    share === null ? [] : [`${stream} ${Math.round(100 * share)} %`],
  );
  console.log(report.id, shares.join(", "));
}
