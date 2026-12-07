/** Writing files, where there are any. */
import { platform, type OpenFile } from "./platform.js";

/** Writes one whole file. */
export async function writeFile(path: string | URL, data: Uint8Array): Promise<void> {
  const file = await (await platform.files()).open(path, "w");
  try {
    await writeAll(file, data);
  } finally {
    await file.close();
  }
}

/** Writes all the bytes: one call may write only some of them, but not none. */
export async function writeAll(file: OpenFile, data: Uint8Array): Promise<void> {
  for (let done = 0; done < data.length;) {
    const { bytesWritten } = await file.write(data.subarray(done));
    if (!(bytesWritten > 0)) throw new Error(`the file took none of ${data.length - done} bytes`);
    done += bytesWritten;
  }
}
