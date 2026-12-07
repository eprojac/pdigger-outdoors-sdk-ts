import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (p: string): string => fileURLToPath(new URL(`./src/${p}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^pdigger-outdoors-sdk\/viz$/, replacement: src("viz/index.ts") },
      { find: /^pdigger-outdoors-sdk\/testing$/, replacement: src("testing/index.ts") },
      { find: /^pdigger-outdoors-sdk$/, replacement: src("index.ts") },
    ],
  },
  test: {
    include: ["test/**/*.test.ts", "examples/**/*.test.ts"],
    exclude: ["node_modules/**", "dist/**"],
    environment: "node",
    testTimeout: 300_000, // only a hang reaches it, even on a machine that is very busy
    expect: { poll: { timeout: 20_000 } }, // the same
    pool: "forks", // the tests of the documents and the examples change the working folder, which threads cannot
    poolOptions: { forks: { maxForks: 4, minForks: 1 } },
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      reporter: ["text", "json-summary"],
      reportsDirectory: "coverage",
      thresholds: { lines: 100, branches: 100, functions: 100, statements: 100 },
    },
  },
});
