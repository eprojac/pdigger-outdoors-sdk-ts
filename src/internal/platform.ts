/**
 * What only some runtimes have, in one place. The SDK has no static Node imports: Node's modules are loaded with dynamic
 * imports that bundlers are told to leave alone, and only where files are read or written.
 */

/** A file that is being written, as far as the SDK uses it. */
export interface OpenFile {
  write(data: Uint8Array): Promise<{ readonly bytesWritten: number }>;
  close(): Promise<void>;
}

/** Node's `fs/promises`, as far as the SDK uses it. */
export interface Files {
  readFile(path: string | URL, options?: { signal?: AbortSignal }): Promise<Uint8Array>;
  open(path: string | URL, flags: string): Promise<OpenFile>;
  rename(from: string | URL, to: string | URL): Promise<void>;
  rm(path: string | URL, options: { force: boolean }): Promise<void>;
}

/** Node's `zlib`, as far as the SDK uses it. */
export interface Zlib {
  gzipSync(data: Uint8Array): Uint8Array;
}

/** Node's `url`, as far as the SDK uses it. */
export interface Urls {
  fileURLToPath(url: URL): string;
}

/** One of Node's modules; a clear error where there is none. */
export async function load<T>(specifier: string): Promise<T> {
  try {
    return (await import(/* @vite-ignore */ /* webpackIgnore: true */ specifier)) as T;
  } catch (cause) {
    throw new TypeError(`files are read and written in Node only (${specifier} cannot be loaded)`, { cause });
  }
}

export const platform = {
  /** Node's files; an error where there are none (in a browser). */
  files: (): Promise<Files> => load<Files>("node:fs/promises"),
  /** Node's gzip. */
  zlib: (): Promise<Zlib> => load<Zlib>("node:zlib"),
  /** Node's file addresses. */
  urls: (): Promise<Urls> => load<Urls>("node:url"),
  /** An environment variable; undefined where there are none. */
  env: (name: string): string | undefined =>
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name],
};
