/** How to test your own program without a unit: `npx vitest run my-program.test.ts`. */
import { expect, test } from "vitest";
import { Yard } from "pdigger-outdoors-sdk";
import { FakeUnit, makeVisit } from "pdigger-outdoors-sdk/testing";

/** The program to test. */
async function trucksThatLeftLoaded(yard: Yard): Promise<string[]> {
  const trucks = await yard.visits({ last: "2h", type: "semi_trailer" });
  return trucks.filter((r) => r.loadLeft !== null && r.loadLeft !== "empty").map((r) => r.id);
}

test("trucks that left loaded", async () => {
  const fake = new FakeUnit();
  const left = (load: object): object => ({ time: "2026-12-03T05:34:02.000Z", seen: true, load });
  fake.closeVisit(makeVisit("weighbridge-V000001", { left: left({ state: "loaded", band: [75, 100] }) }));
  fake.closeVisit(makeVisit("weighbridge-V000002", { left: left({ state: "empty" }) }));
  fake.closeVisit(makeVisit("weighbridge-V000003")); // nobody saw its load
  fake.fail("listVisits", { status: 503, code: "not_ready", retryMs: 500 }); // it is starting: the SDK tries again
  const yard = new Yard("http://fake", { fetch: fake.fetch, sleep: fake.time.sleep });
  expect(await trucksThatLeftLoaded(yard)).toEqual(["weighbridge-V000001"]);
  expect(fake.time.slept).toHaveLength(1); // it waited once (and the test did not have to)
});
