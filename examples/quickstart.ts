/** What is in the yard now, and what came in the last two hours. */
import { Yard } from "pdigger-outdoors-sdk";

const yard = new Yard();
for (const place of await yard.places()) {
  console.log((await yard.now(place.id)).describe());
}
console.log((await yard.visits({ last: "2h" })).describe());
