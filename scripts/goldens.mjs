// The golden files of a recording (SDK-DESIGN.md, section 9.1): what the tests compare with fixtures/golden, and what
// parity.mjs prints.

/** At how many moments, evenly spread over the recording, now.txt looks. */
const MOMENTS = 11;
const KINDS = ["vehicle", "person", "all"];

/**
 * The golden files of a recording, by name, in the order of SDK-DESIGN.md: texts, and data of the .json ones.
 *
 * @param {typeof import("pdigger-outdoors-sdk")} sdk - The SDK that reads it.
 * @param {import("pdigger-outdoors-sdk").Replay} replay - The recording.
 * @returns {Promise<Record<string, unknown>>}
 */
export async function goldens(sdk, replay) {
  const reports = await replay.visits({ kind: "all" });
  const counts = await countsOf(replay);
  const summaries = [];
  for (const kind of KINDS) summaries.push([kind, (await replay.visits({ kind })).summary()]);
  return {
    "yard.txt": lines([
      replay.describe(),
      (await replay.places()).describe(),
      (await replay.streams()).describe(),
      `skipped lines: ${replay.skipped}`,
    ]),
    "messages.txt": lines(replay.messages.map((m) => m.describe())),
    "versions.txt": lines(versionsOf(sdk, replay)),
    "reports.txt": lines([reports.describe()]),
    "reports.json": reports.toDict(),
    "follow.txt": lines(await followed(replay), "no visits"),
    "events.txt": lines([(await replay.events()).describe()]),
    "now.txt": lines(await nowOf(sdk, replay), "no places"),
    "counts.txt": lines(counts.map(({ text }) => text)),
    "counts.json": counts.map(({ data }) => data),
    "alignment.txt": lines(await alignmentOf(sdk, replay), "no places"),
    "summary.txt": lines(summaries.map(([kind, s]) => `${kind}\n${s.describe()}`)),
    "summary.json": Object.fromEntries(summaries.map(([kind, s]) => [kind, s.toDict()])),
  };
}

/**
 * The golden texts of a recording, one after the other, each below a line with its name.
 *
 * @param {typeof import("pdigger-outdoors-sdk")} sdk - The SDK that reads it.
 * @param {import("pdigger-outdoors-sdk").Replay} replay - The recording.
 */
export async function page(sdk, replay) {
  const texts = Object.entries(await goldens(sdk, replay)).filter(([name]) => name.endsWith(".txt"));
  return texts.map(([name, text]) => `== ${name}\n${text}`).join("");
}

function lines(items, none) {
  const all = items.length || none === undefined ? items : [none];
  return all.map((line) => `${line}\n`).join("");
}

/** The report of every version of every visit: open and merged ones too. */
function versionsOf(sdk, replay) {
  const visits = replay.messages.filter((m) => m instanceof sdk.VisitMessage);
  return visits.map((m) => new sdk.VisitReport(m.visit, replay.header?.names).describe());
}

async function followed(replay) {
  const out = [];
  for await (const report of replay.follow({ kind: "all" })) out.push(report.describe());
  return out;
}

/** What was at every place at moments spread over the recording, and every recorded `now` message. */
async function nowOf(sdk, replay) {
  const out = [];
  for (const { id } of await replay.places()) {
    let stretch = null;
    await tried(
      async () => (stretch = replay.history.bounds(id)),
      (code) => out.push(`${id}: ${code}`),
    );
    if (stretch === null) continue;
    const { start, end } = stretch;
    for (let i = 0; i < MOMENTS; i++) {
      const t = start + Math.floor(((end - start) * i) / (MOMENTS - 1));
      out.push((await replay.at(new Date(t), id)).describe());
    }
  }
  for (const m of replay.messages) if (m instanceof sdk.NowMessage) out.push(m.now.describe());
  return out;
}

async function countsOf(replay) {
  const out = [];
  for (const place of [null, ...(await replay.places()).map((p) => p.id)]) {
    for (const kind of KINDS) {
      for (const bucket of ["hour", "day"]) {
        await tried(
          async () => {
            const counts = await replay.counts({ place, kind, bucket });
            out.push({ text: counts.describe(), data: withoutEmpty(counts.toDict()) });
          },
          (error) => out.push({ text: `${place || "all places"}, ${kind}, ${bucket}: ${error}`, data: { error } }),
        );
      }
    }
  }
  return out;
}

/** Counts with only the buckets in which something came or left, and how many buckets there are in all. */
function withoutEmpty(counts) {
  const buckets = counts.buckets.filter((b) => b.arrived || b.left);
  return { ...counts, bucket_count: counts.buckets.length, buckets };
}

async function alignmentOf(sdk, replay) {
  const out = [];
  for (const { id } of await replay.places()) {
    await tried(
      async () => out.push((await replay.alignment(id)).describe()),
      (code) => out.push(`${id}: ${code}`),
    );
  }
  for (const m of replay.messages) if (m instanceof sdk.AlignmentMessage) out.push(m.alignment.describe());
  return out;
}

/** Does something; what has a code is an error of the SDK's. */
async function tried(work, failed) {
  try {
    await work();
  } catch (e) {
    if (typeof e.code !== "string" || e.name !== "OutdoorsError") throw e;
    failed(e.code);
  }
}
