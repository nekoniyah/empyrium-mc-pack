import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { join, resolve, relative, sep } from "node:path";

export const packFolder = resolve(import.meta.dir, "pack");
export const packFile = join(packFolder, "pack.toml");
export const indexFile = join(packFolder, "index.toml");
export const modsDir = join(packFolder, "mods");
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
        const code =
          (error as { code?: number } | null)?.code ?? (error ? 1 : 0);
        if (code !== 0) {
          const err = new Error(stderr.trim() || error!.message) as Error & {
            stdout?: string;
            stderr?: string;
          };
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

// New utility to get the relative path of a file from the pack folder
export function getRelativePath(filePath: string): string {
  return relative(packFolder, filePath);
}

// New utility to check if a file is in the pack folder
export function isInPackFolder(filePath: string): boolean {
  const resolvedPath = resolve(packFolder, filePath);
  return (
    resolvedPath.startsWith(packFolder + sep) || resolvedPath === packFolder
  );
}

// New utility to scan the entire pack directory recursively
export async function scanPackFiles(): Promise<{ path: string; isDirectory: boolean; size?: number }[]> {
  const files: { path: string; isDirectory: boolean; size?: number }[] = [];

  // Use Bun's recursive glob to scan the pack folder
  const glob = new Bun.Glob("**/*");
  for await (const entry of glob.scan({ cwd: packFolder, onlyFiles: false })) {
    const fullPath = join(packFolder, entry);
    const relPath = getRelativePath(fullPath);
    const stats = await stat(fullPath);
    if (stats.isDirectory()) {
      files.push({ path: relPath, isDirectory: true });
    } else {
      files.push({ path: relPath, isDirectory: false, size: stats.size });
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
