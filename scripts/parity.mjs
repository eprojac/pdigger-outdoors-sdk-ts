// What a recording says, on one page: the hub compares the four languages with it (SDK-DESIGN.md, 9.6).
//
//   node scripts/parity.mjs describe <recording>
//
// It uses the built package, and builds it first when it is not there or older than the sources.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { page } from "./goldens.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const BUILT = join(ROOT, "dist", "index.js");

/** When the newest file below a folder was written. */
function newest(folder) {
  const times = readdirSync(folder, { withFileTypes: true }).map((entry) => {
    const path = join(folder, entry.name);
    return entry.isDirectory() ? newest(path) : statSync(path).mtimeMs;
  });
  return Math.max(...times);
}

async function main([command, recording, ...more]) {
  if (command !== "describe" || recording === undefined || more.length > 0) {
    console.error("usage: parity.mjs describe <recording>");
    return 2;
  }
  if (!existsSync(BUILT) || statSync(BUILT).mtimeMs < newest(join(ROOT, "src"))) {
    const tsc = join(ROOT, "node_modules", "typescript", "bin", "tsc");
    execFileSync(process.execPath, [tsc, "-p", join(ROOT, "tsconfig.build.json")], { stdio: ["ignore", 2, 2] });
  }
  const sdk = await import("../dist/index.js");
  try {
    process.stdout.write(await page(sdk, await sdk.Replay.open(recording)));
    return 0;
  } catch (e) {
    if (!sdk.isOutdoorsError(e)) throw e;
    process.stdout.write(`error ${e.code}\n`);
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
