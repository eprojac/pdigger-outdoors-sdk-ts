/**
 * The visits of a day as a table.
 *
 *     node examples/history-to-csv.ts 2026-11-06 visits.csv
 */
import { writeFileSync } from "node:fs";
import { Yard, type JsonValue } from "pdigger-outdoors-sdk";

const COLUMNS = [
  "id",
  "place",
  "noun",
  "start",
  "end",
  "duration_s",
  "load_came",
  "load_left",
  "load_change",
  "complete",
];

/** A value as a cell: text that has a comma, a quote or a line end in it goes in quotes. */
function cell(value: JsonValue | undefined): string {
  const text = typeof value === "string" ? value : value === null || value === undefined ? "" : JSON.stringify(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const [day, path = "visits.csv"] = process.argv.slice(2);
const visits = await new Yard().visits({ day });
const rows = visits.map((report) => report.toDict()).map((row) => COLUMNS.map((name) => cell(row[name])));
writeFileSync(path, [COLUMNS, ...rows].map((cells) => `${cells.join(",")}\r\n`).join(""));
console.log(`${visits.length} visits in ${path}`);
