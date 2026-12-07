// Every code block of the README and the tutorials has the right types, runs against a fake unit, and prints what the page
// says.
//
//   UPDATE_DOCS=1 npx vitest run test/docs.test.ts    writes what the blocks print into the pages
import assert from "node:assert/strict";
import { copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { format } from "node:util";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as sdk from "pdigger-outdoors-sdk";
import * as testing from "pdigger-outdoors-sdk/testing";
import { setDefaults } from "../src/internal/defaults.js";
import { ROOT, YARD, frames, inFolder, yardUnit } from "./helpers/support.js";

const TUTORIALS = join(ROOT, "docs", "tutorials");
const PAGES = [
  join(ROOT, "README.md"),
  ...readdirSync(TUTORIALS)
    .sort()
    .map((name) => join(TUTORIALS, name)),
];
const DOCUMENTS = [
  ...PAGES,
  ...["CHANGELOG.md", "CONTRIBUTING.md", "TESTING.md", "spec/SDK-DESIGN.md", "docs/viz.md"].map((name) =>
    join(ROOT, name),
  ),
];
const COMMANDS = [
  "npm install https://github.com/eprojac/pdigger-outdoors-sdk-ts/releases/download/v0.1.0/pdigger-outdoors-sdk-0.1.0.tgz",
  "export PDIGGER_OUTDOORS_URL=http://outdoors-orin.local:8130",
];
const BLOCK = /(?:<!-- ([^>]*) -->\n)?```(\w+)\n([^]*?)```\n(?:\n```text\n([^]*?)```\n)?/g;
const UPDATE = process.env.UPDATE_DOCS !== undefined;
/** What the blocks import. */
const MODULES: Record<string, object> = {
  "pdigger-outdoors-sdk": sdk,
  "pdigger-outdoors-sdk/testing": testing,
  "node:assert/strict": { default: assert },
};

interface Block {
  whole: string;
  kind: string;
  code: string;
  said: string | undefined;
  stored: number | null;
}

function blocksOf(page: string): Block[] {
  return [...readFileSync(page, "utf8").matchAll(BLOCK)].map(([whole, marks = "", kind, code, said]) => {
    const stored = /stored=(\d+)/.exec(marks);
    return { whole, kind: kind!, code: code!, said, stored: stored === null ? null : Number(stored[1]) };
  });
}

// ---- types ----------------------------------------------------------------------------------------------------------
/** The statements of a block, its imports apart. */
function parsed(code: string): { imports: ts.ImportDeclaration[]; rest: ts.Statement[]; file: ts.SourceFile } {
  const file = ts.createSourceFile("block.ts", code, ts.ScriptTarget.ES2022, true);
  const [imports, rest]: [ts.ImportDeclaration[], ts.Statement[]] = [[], []];
  for (const s of file.statements)
    if (ts.isImportDeclaration(s)) imports.push(s);
    else rest.push(s);
  return { imports, rest, file };
}

/** The whole page as one program: each block is inside the one before, so it knows its names and can hide them. */
function programOf(blocks: readonly Block[]): string {
  const imports = new Set(blocks.flatMap(({ code }) => parsed(code).imports.flatMap(single)));
  const bodies = blocks.map(
    ({ code }) =>
      `{\n${parsed(code)
        .rest.map((s) => s.getFullText())
        .join("")}\n`,
  );
  return [...imports, ...bodies, "}".repeat(blocks.length), "export {};", ""].join("\n");
}

/** The names of an import, one import each. */
function single(statement: ts.ImportDeclaration): string[] {
  const { name, namedBindings } = statement.importClause!;
  const from = statement.moduleSpecifier.getText();
  const named = namedBindings === undefined ? [] : (namedBindings as ts.NamedImports).elements;
  return [
    ...(name === undefined ? [] : [`import ${name.text} from ${from};`]),
    ...named.map((e) => `import { ${e.getText()} } from ${from};`),
  ];
}

/** What TypeScript has to say about these programs. */
async function complaints(programs: Record<string, string>): Promise<string[]> {
  const config = ts.getParsedCommandLineOfConfigFile(
    join(ROOT, "tsconfig.json"),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) => assert.fail(ts.flattenDiagnosticMessageText(d.messageText, "\n")),
    },
  )!;
  const host = ts.createCompilerHost(config.options);
  const real = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...more) =>
    programs[name] === undefined
      ? real(name, ...more)
      : ts.createSourceFile(name, programs[name], ts.ScriptTarget.ES2022, true);
  const program = ts.createProgram(Object.keys(programs), config.options, host);
  const found = [...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()];
  for (const name of Object.keys(programs)) {
    await setImmediate(); // checking takes long: let vitest hear of this test in between
    const page = program.getSourceFile(name);
    found.push(...program.getSyntacticDiagnostics(page), ...program.getSemanticDiagnostics(page));
  }
  return found.map((d) => {
    const said = ts.flattenDiagnosticMessageText(d.messageText, "\n");
    const line = d.file?.text.slice(0, d.start).split("\n").length ?? 0;
    return `${basename(d.file?.fileName ?? "")}: ${d.file?.text.split("\n")[line - 1]?.trim()}: ${said}`;
  });
}

// ---- running --------------------------------------------------------------------------------------------------------
const AsyncFunction = (async () => {}).constructor as new (...args: string[]) => (scope: object) => Promise<void>;

/** The names a statement makes. */
function made(statement: ts.Statement): string[] {
  const names = (name: ts.BindingName): string[] =>
    ts.isIdentifier(name)
      ? [name.text]
      : name.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : names(e.name)));
  if (ts.isVariableStatement(statement)) return statement.declarationList.declarations.flatMap((d) => names(d.name));
  if (ts.isFunctionDeclaration(statement)) return [statement.name!.text];
  return [];
}

/** Runs a block; it knows the names that the blocks before it made, and adds its own. */
async function run(code: string, scope: Record<string, unknown>): Promise<void> {
  const { imports, rest } = parsed(code);
  for (const { importClause, moduleSpecifier } of imports) {
    const module = MODULES[(moduleSpecifier as ts.StringLiteral).text] as Record<string, unknown>;
    if (importClause!.name !== undefined) scope[importClause!.name.text] = module.default;
    const named = importClause!.namedBindings as ts.NamedImports | undefined;
    for (const { name } of named?.elements ?? []) scope[name.text] = module[name.text];
  }
  const known = Object.keys(scope).join(", ");
  const statements = rest.map((s) => `${s.getFullText()}\nObject.assign(__scope, { ${made(s).join(", ")} });\n`);
  const typed = `async function block(__scope: any) { const { ${known} } = __scope; {\n${statements.join("")}\n} }`;
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext };
  const { outputText } = ts.transpileModule(typed, { compilerOptions });
  await new AsyncFunction("scope", `${outputText}\nawait block(scope);`)(scope);
}

afterEach(() => void vi.restoreAllMocks());

describe("code blocks", () => {
  it("have the right types", async () => {
    const programs = PAGES.map((page) => {
      const blocks = blocksOf(page).filter(({ kind }) => kind === "ts");
      return [join(ROOT, "test", basename(page).replace(".md", ".ts")), programOf(blocks)];
    });
    expect(await complaints(Object.fromEntries(programs) as Record<string, string>)).toEqual([]);
  });

  for (const page of PAGES) {
    it(basename(page), () =>
      inFolder(async (folder) => {
        copyFileSync(YARD, join(folder, "yard.ndjson"));
        const said: string[] = [];
        const warned: unknown[] = [];
        let printed = "";
        vi.spyOn(console, "log").mockImplementation((...words: unknown[]) => void (printed += `${format(...words)}\n`));
        vi.spyOn(console, "warn").mockImplementation((...words: unknown[]) => void warned.push(words));
        const before = process.cwd();
        process.chdir(folder);
        const scope: Record<string, unknown> = {};
        const blocks = blocksOf(page);
        try {
          for (const { kind, code, stored } of blocks) {
            if (kind === "ts") {
              printed = "";
              await onFake(stored, () => run(code, scope));
              said.push(printed);
            } else if (kind === "sh") {
              expect(COMMANDS).toEqual(expect.arrayContaining(code.trimEnd().split("\n")));
            } else {
              expect(kind).toBe("text");
            }
          }
        } finally {
          process.chdir(before);
        }
        expect(warned).toEqual([]);
        const programs = blocks.filter(({ kind }) => kind === "ts");
        if (UPDATE) writeFileSync(page, updated(readFileSync(page, "utf8"), said));
        else expect(said).toEqual(programs.map((block) => block.said ?? ""));
      }),
    );
  }
});

/** What a page's clients talk to: the fake unit of the block that is running. */
async function onFake(stored: number | null, work: () => Promise<void>): Promise<void> {
  current = yardUnit({ stored, frames: { "cam-a": frames() }, storedFrames: stored === null ? 25 : 20 });
  const before = setDefaults({ fetch: (...ask) => current.fetch(...ask), sleep: () => {}, seed: 0 });
  try {
    await work();
  } catch (e) {
    if (!(e instanceof testing.FakeExhausted)) throw e;
  } finally {
    setDefaults(before);
  }
}

let current: testing.FakeUnit;

/** A page with what its blocks print. */
function updated(page: string, said: readonly string[]): string {
  let n = 0;
  return page.replace(BLOCK, (...[whole, , kind, , text]: string[]) => {
    if (kind !== "ts") return whole!;
    const printed = said[n++]!;
    const head = text === undefined ? whole! : whole!.slice(0, whole!.lastIndexOf("\n```text\n"));
    return printed ? `${head}\n\`\`\`text\n${printed}\`\`\`\n` : head;
  });
}

describe("documents", () => {
  for (const page of DOCUMENTS) {
    it(`${basename(page)}: every link to a file leads to one`, () => {
      for (const [, target] of readFileSync(page, "utf8").matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
        if (!/^https?:\/\//.test(target!)) expect(existsSync(join(dirname(page), target!)), target).toBe(true);
      }
    });

    it(`${basename(page)}: no line is too long`, () => {
      let within = false;
      const long = readFileSync(page, "utf8")
        .split("\n")
        .filter((line) => {
          if (line.startsWith("```")) within = !within;
          return !within && !/^[|`#]/.test(line) && !line.includes("http") && line.length > 128;
        });
      expect(long).toEqual([]);
    });
  }
});
