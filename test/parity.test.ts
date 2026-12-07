// The program that the hub compares the four languages with (SDK-DESIGN.md, 9.6).
import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT, file, text } from "./helpers/support.js";

/** The golden texts, in the order in which they are printed. */
const ORDER = ["yard", "messages", "versions", "reports", "follow", "events", "now", "counts", "alignment", "summary"];

/** Runs the program; `status` is what it ends with. */
function parity(...args: string[]): Promise<{ status: unknown; stdout: string; stderr: string }> {
  const command = [join(ROOT, "scripts", "parity.mjs"), ...args];
  return new Promise((done) => {
    execFile(process.execPath, command, { maxBuffer: 2 ** 28 }, (error, stdout, stderr) =>
      done({ status: error === null ? 0 : error.code, stdout, stderr }),
    );
  });
}

describe("parity.mjs", () => {
  for (const recording of readdirSync(file("recordings"))) {
    it(recording, async () => {
      const folder = recording.replace(/(\.ndjson)?(\.gz)?$/, "");
      const pages = ORDER.map((name) => `== ${name}.txt\n${text("golden", folder, `${name}.txt`)}`);
      const said = await parity("describe", file("recordings", recording));
      expect(said).toEqual({ status: 0, stdout: pages.join(""), stderr: "" });
      expect(readdirSync(file("golden", folder)).filter((name) => name.endsWith(".txt"))).toHaveLength(ORDER.length);
    });
  }

  it("a file that is no recording", async () => {
    const said = await parity("describe", file("vectors", "flows.json"));
    expect(said).toEqual({ status: 1, stdout: "error decode\n", stderr: "" });
  });

  it("a file that is not there", async () => {
    expect(await parity("describe", file("nothing.ndjson"))).toMatchObject({ status: 1, stdout: "" });
  });

  it("how to use it", async () => {
    for (const args of [[], ["describe"], ["show", "x"], ["describe", "x", "y"]]) {
      expect(await parity(...args)).toEqual({
        status: 2,
        stdout: "",
        stderr: "usage: parity.mjs describe <recording>\n",
      });
    }
  });
});
