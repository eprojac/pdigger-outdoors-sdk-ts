/** How many vehicles came and left in the last two days, hour by hour. */
import { Yard } from "pdigger-outdoors-sdk";

const yard = new Yard();
console.log((await yard.counts({ last: "2d" })).describe());
console.log((await yard.visits({ last: "2d" })).summary().describe());
