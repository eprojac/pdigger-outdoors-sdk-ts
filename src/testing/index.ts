/**
 * Tests without a unit: `FakeUnit` answers the unit's API inside your process, from a recording or from what you give.
 *
 * @module
 */
export { FakeExhausted, FakeUnit, type FakeUnitOptions, type Seen } from "./fake.js";
export { makeEvent, makeVisit, type MakeEvent, type MakeVisit } from "./make.js";
export type { Operation } from "./params.js";
export { FakeTime, useFake } from "./time.js";
