import { execFile } from "node:child_process";
import { join, resolve } from "node:path";

export const packFolder = resolve(import.meta.dir, "pack");
export const packFile = join(packFolder, "pack.toml");
export const indexFile = join(packFolder, "index.toml");
export const modsDir = join(packFolder, "client-data", "mods");
export const packwizBinary = join(import.meta.dir, "bin", "packwiz");

const commonFlags = ["--pack-file", packFile, "--meta-folder-base", packFolder];

export interface PackwizResult {
  stdout: string;
  stderr: string;
}

export interface IndexFile {
  file: string;
  hash?: string;
  metafile?: boolean;
}

export interface Index {
  "hash-format": string;
  files: IndexFile[];
}

export interface Pack {
  name: string;
  author: string;
  version: string;
  index: { file: string; "hash-format": string; hash: string };
  versions: Record<string, string>;
}

export function packwiz(args: string[]): Promise<PackwizResult> {
  return new Promise((res, rej) => {
    execFile(
      packwizBinary,
      [...commonFlags, ...args],
      { cwd: packFolder, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = (error as { code?: number } | null)?.code ?? (error ? 1 : 0);
        if (code !== 0) {
          const err = new Error(stderr.trim() || error!.message) as Error & { stdout?: string; stderr?: string };
          err.stdout = stdout;
          err.stderr = stderr;
          rej(err);
        } else res({ stdout, stderr });
      },
    );
  });
}

function parseToml<T>(path: string): Promise<T> {
  return Bun.file(path)
    .text()
    .then((text) => Bun.TOML.parse(text) as T);
}

export const readPack = () => parseToml<Pack>(packFile);
export const readIndex = () => parseToml<Index>(indexFile);

export async function writeIndex(index: Index, pack: Pack): Promise<void> {
  const text = Bun.TOML.stringify(index as unknown as Record<string, unknown>);
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(text);
  const packOut: Record<string, unknown> = {
    name: pack.name,
    author: pack.author,
    version: pack.version,
    "pack-format": "packwiz:1.1.0",
    index: { ...pack.index, hash: hasher.digest("hex") },
    versions: pack.versions,
  };
  await Promise.all([
    Bun.write(indexFile, text),
    Bun.write(packFile, Bun.TOML.stringify(packOut)),
  ]);
}

export async function sha256File(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(await Bun.file(path).arrayBuffer());
  return hasher.digest("hex");
}
