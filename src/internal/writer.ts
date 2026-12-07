/** Writing recordings to files. */
import { SCHEMA } from "../recording.js";
import { Saved } from "../saved.js";
import { writeAll } from "./files.js";
import type { JsonObject } from "./json.js";
import { platform, type Files, type OpenFile, type Zlib } from "./platform.js";
import { compareText } from "./strings.js";

/** How many characters are written at once. */
const BLOCK = 1 << 20;

/**
 * Writes the lines of a recording (gzip when the name ends in `.gz`). The file has its name only once it is whole: until
 * then it is `{name}.part`, unless `direct`.
 */
export class Writer {
  private readonly kinds = new Map<string, number>();
  private pending: string[] = [];
  private size = 0;

  private constructor(
    private readonly path: string,
    private readonly part: string,
    private readonly files: Files,
    private readonly file: OpenFile,
    private readonly zlib: Zlib | null,
  ) {}

  /** Begins a file. */
  static async open(path: string | URL, { direct = false } = {}): Promise<Writer> {
    const name = typeof path === "string" ? path : (await platform.urls()).fileURLToPath(path);
    const part = direct ? name : `${name}.part`;
    const zlib = name.endsWith(".gz") ? await platform.zlib() : null;
    const files = await platform.files();
    return new Writer(name, part, files, await files.open(part, direct ? "w" : "wx"), zlib);
  }

  /** Writes a whole file, or none. It is begun before the first line is asked for. */
  static async whole(path: string | URL, lines: AsyncIterable<JsonObject>): Promise<Saved> {
    const writer = await Writer.open(path);
    try {
      for await (const line of lines) await writer.write(line);
    } catch (e) {
      await writer.abort();
      throw e;
    }
    return writer.finish();
  }

  /** One line: the header, or a message. */
  async write(line: JsonObject): Promise<void> {
    const text = `${JSON.stringify(line)}\n`;
    this.pending.push(text);
    this.size += text.length;
    if (line.schema !== SCHEMA) {
      const kind = typeof line.kind === "string" ? line.kind : "None"; // as in the other languages
      this.kinds.set(kind, (this.kinds.get(kind) ?? 0) + 1);
    }
    if (this.size >= BLOCK) await this.flush();
  }

  /** Hands what was written to the system; of a gzip file a whole piece, so that it can be read whatever comes next. */
  async flush(): Promise<void> {
    const bytes = new TextEncoder().encode(this.pending.join(""));
    [this.pending, this.size] = [[], 0];
    if (bytes.length > 0) await writeAll(this.file, this.zlib === null ? bytes : this.zlib.gzipSync(bytes));
  }

  /** The file is whole; when its end cannot be written, or it cannot be renamed, it is removed. */
  async finish(): Promise<Saved> {
    try {
      await this.flush();
      await this.file.close();
      if (this.part !== this.path) await this.files.rename(this.part, this.path);
    } catch (e) {
      await this.abort();
      throw e;
    }
    const kinds = [...this.kinds].sort(([a], [b]) => compareText(a, b));
    const messages = kinds.reduce((sum, [, n]) => sum + n, 0);
    return new Saved(this.path, messages, Object.fromEntries(kinds));
  }

  /** Something went wrong: the file that is not whole is removed (unless `direct`); nothing here hides that error. */
  async abort(): Promise<void> {
    await this.file.close().catch(() => undefined); // the disk may be full, or the file is closed already
    if (this.part !== this.path) await this.files.rm(this.part, { force: true }).catch(() => undefined);
  }
}
