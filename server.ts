import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { basename, extname, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import {
  modsDir,
  indexFile,
  isInPackFolder,
  packFile,
  packFolder,
  packwiz,
  readIndex,
  readPack,
  scanPackFiles,
  sha256File,
  writeIndex,
  type Index,
  type IndexFile,
} from "./packwiz.ts";

if (!process.env.DASHBOARD_SECRET)
  throw new Error("DASHBOARD_SECRET must be set");
const SECRET = process.env.DASHBOARD_SECRET;
const PORT = Number(process.env.PORT ?? 10016);

interface Job {
  label: string;
  state: "busy" | "ok" | "error";
  error?: string;
}

let job: Job | null = null;

async function run<T>(label: string, fn: () => Promise<T>): Promise<T> {
  if (job?.state === "busy")
    throw new Error("Another operation is running, try again shortly");
  const active: Job = { label, state: "busy" };
  job = active;
  try {
    const value = await fn();
    active.state = "ok";
    return value;
  } catch (e) {
    active.state = "error";
    active.error = (e as Error).message;
    throw e;
  }
}

const indexRel = (name: string) => join("client-data", "mods", name);

function findIndexEntry(index: Index, name: string): IndexFile | undefined {
  return index.files.find((f) => f.file === indexRel(name));
}

async function refreshIndex(): Promise<void> {
  await packwiz(["refresh"]);
}

interface ModView {
  name: string;
  tracked: boolean;
  size: number;
}

async function listMods(): Promise<ModView[]> {
  const [index, names] = await Promise.all([
    readIndex(),
    Array.fromAsync(new Bun.Glob("*.jar").scan({ cwd: modsDir }), (n) => n),
  ]);
  const stats = await Promise.all(
    names.map(async (name) => {
      const f = Bun.file(join(modsDir, name));
      return { name, size: f.size };
    }),
  );
  return stats
    .map((s) => ({
      name: s.name,
      tracked: !!findIndexEntry(index, s.name),
      size: s.size,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function rehashUntracked(): Promise<number> {
  const [index, pack] = await Promise.all([readIndex(), readPack()]);
  const known = new Set(index.files.map((f) => f.file));
  const names = (
    await Array.fromAsync(new Bun.Glob("*.jar").scan({ cwd: modsDir }))
  ).sort();
  let added = 0;
  for (const name of names) {
    const rel = indexRel(name);
    if (known.has(rel)) continue;
    index.files.push({
      file: rel,
      hash: await sha256File(join(modsDir, name)),
    });
    added++;
  }
  if (added) {
    index.files.sort((a, b) => a.file.localeCompare(b.file));
    await writeIndex(index, pack);
    await refreshIndex();
  }
  return added;
}

async function removeMod(name: string): Promise<string> {
  const index = await readIndex();
  const entry = findIndexEntry(index, name);
  if (!entry) throw new Error(`Unknown mod: ${name}`);
  if (entry.metafile) {
    const slug = basename(entry.file, ".pw.toml");
    await packwiz(["remove", slug]);
    return `Removed ${entry.file} (packwiz)`;
  }
  await rm(join(modsDir, name));
  await refreshIndex();
  return `Removed ${entry.file}`;
}

interface AddOptions {
  source: "modrinth" | "curseforge" | "url";
  query?: string;
  projectId?: string;
  versionId?: string;
  versionFilename?: string;
  addonId?: string;
  fileId?: string;
}

function buildAddArgs(o: AddOptions): string[] {
  const args: string[] = [];
  if (o.source === "modrinth") {
    args.push(...(o.projectId ? ["--project-id", o.projectId] : [o.query!]));
    if (o.versionId) args.push("--version-id", o.versionId);
    if (o.versionFilename) args.push("--version-filename", o.versionFilename);
  } else if (o.source === "curseforge") {
    args.push(...(o.addonId ? ["--addon-id", o.addonId] : [o.query!]));
    if (o.fileId) args.push("--file-id", o.fileId);
  } else {
    args.push(
      o.projectId ? o.projectId : basename(new URL(o.query!).pathname),
      o.query!,
    );
  }
  return args;
}

async function addManaged(o: AddOptions): Promise<string> {
  const res = await packwiz([
    o.source,
    "add",
    ...buildAddArgs(o),
    "-y",
    "--meta-folder",
    join("client-data", "mods"),
  ]);
  return (res.stdout.trim() || res.stderr.trim()).replace(
    /\x1b\[[\d;]*[A-Za-z]/g,
    "",
  );
}

async function extractZip(zipPath: string, destDir: string): Promise<string[]> {
  const proc = Bun.spawnSync([
    "unzip",
    "-j",
    "-o",
    zipPath,
    "-d",
    destDir,
    "*.jar",
  ]);
  if (proc.exitCode !== 0)
    throw new Error(
      `Failed to extract ${basename(zipPath)}: ${proc.stderr.toString().trim()}`,
    );
  return Array.fromAsync(new Bun.Glob("*.jar").scan({ cwd: destDir }), (n) =>
    join(destDir, n),
  );
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const authorized = (req: Request) => req.headers.get("x-secret") === SECRET;

function packPath(value: unknown): string | null {
  if (typeof value !== "string" || !value || value.includes("\0")) return null;
  const file = resolve(packFolder, value);
  if (file === packFolder || !isInPackFolder(file)) return null;
  return file;
}

async function serveDashboard(): Promise<Response> {
  const html = await Bun.file(join(import.meta.dir, "dashboard.html")).text();
  return new Response(html, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

async function servePackFiles(pathname: string): Promise<Response | null> {
  const rel = pathname.startsWith("/pack/")
    ? pathname.slice("/pack/".length)
    : null;
  if (!rel?.length) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    return json({ error: "Invalid path" }, 400);
  }
  const file = resolve(packFolder, decoded);
  if (file !== packFolder && !file.startsWith(packFolder + sep))
    return json({ error: "Forbidden" }, 403);
  const f = Bun.file(file);
  if (!(await f.exists())) return json({ error: "Not found" }, 404);
  return new Response(f, {
    headers: { "content-type": f.type || "application/octet-stream" },
  });
}

const server = Bun.serve({
  port: PORT,
  maxRequestBodySize: 4 * 1024 * 1024 * 1024,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/") return serveDashboard();
    const packFileResponse = await servePackFiles(url.pathname);
    if (packFileResponse) return packFileResponse;
    if (!authorized(req)) return json({ error: "Unauthorized" }, 401);
    try {
      if (url.pathname === "/api/pack/files" && req.method === "GET") {
        return json({ files: await scanPackFiles() });
      }
      if (url.pathname === "/api/pack/mkdir" && req.method === "POST") {
        const { path } = (await req.json()) as { path?: string };
        const dir = packPath(path);
        if (!dir) return json({ error: "Invalid pack path" }, 400);
        await run(`mkdir ${path}`, async () => {
          await mkdir(dir, { recursive: true });
        });
        return json({ ok: true });
      }
      if (url.pathname === "/api/pack/delete" && req.method === "POST") {
        const { path } = (await req.json()) as { path?: string };
        const file = packPath(path);
        if (!file) return json({ error: "Invalid pack path" }, 400);
        if (file === packFile || file === indexFile)
          return json({ error: "Pack metadata cannot be deleted" }, 400);
        await run(`delete ${path}`, async () => {
          await rm(file, { recursive: true });
          await refreshIndex();
        });
        return json({ ok: true });
      }
      if (url.pathname === "/api/state" && req.method === "GET") {
        const [pack, mods] = await Promise.all([readPack(), listMods()]);
        return json({
          pack: {
            name: pack.name,
            author: pack.author,
            version: pack.version,
            versions: pack.versions,
          },
          mods,
          job,
        });
      }
      if (url.pathname === "/api/version" && req.method === "POST") {
        const { version } = (await req.json()) as { version?: string };
        if (!version || !/^[\w.+-]{1,32}$/.test(version))
          return json({ error: "Invalid version" }, 400);
        await run(`set version ${version}`, async () => {
          const pack = await readPack();
          pack.version = version;
          await Bun.write(
            packFile,
            Bun.TOML.stringify(pack as unknown as Record<string, unknown>),
          );
        });
        return json({ ok: true, version });
      }
      if (url.pathname === "/api/loader" && req.method === "POST") {
        const { loader, version } = (await req.json()) as {
          loader?: string;
          version?: string;
        };
        if (!loader || !version || !/^[\w.+-]{1,64}$/.test(version))
          return json({ error: "Invalid input" }, 400);
        const out = await run(`migrate ${loader} ${version}`, async () =>
          (await packwiz(["migrate", loader, version])).stdout.trim(),
        );
        return json({ ok: true, out });
      }
      if (url.pathname === "/api/mods/add" && req.method === "POST") {
        const body = (await req.json()) as AddOptions;
        if (!["modrinth", "curseforge", "url"].includes(body.source))
          return json({ error: "Invalid source" }, 400);
        if (body.source === "url" && !body.query)
          return json({ error: "Missing URL" }, 400);
        if (
          body.source !== "url" &&
          !body.projectId &&
          !body.addonId &&
          !body.query
        )
          return json({ error: "Missing mod id" }, 400);
        const out = await run(
          `add ${body.source} ${body.projectId ?? body.addonId ?? body.query ?? ""}`.trimEnd(),
          () => addManaged(body),
        );
        await run("refresh", refreshIndex);
        return json({ ok: true, out });
      }
      if (url.pathname === "/api/mods/upload" && req.method === "POST") {
        const form = await req.formData();
        const files = form
          .getAll("files")
          .filter(
            (f): f is import("node:buffer").File =>
              f instanceof File && f.size > 0,
          );
        if (!files.length) return json({ error: "No files uploaded" }, 400);
        const tmp = await mkdtemp(join(tmpdir(), "packwiz-upload-"));
        try {
          const jars: string[] = [];
          for (const f of files) {
            const dest = join(tmp, basename(f.name));
            await Bun.write(dest, f);
            if (extname(dest).toLowerCase() === ".zip")
              jars.push(...(await extractZip(dest, tmp)));
            else if (extname(dest).toLowerCase() === ".jar") jars.push(dest);
          }
          if (!jars.length)
            return json({ error: "No .jar files found in upload" }, 400);
          const registered = await run(
            `import ${basename(files[0]!.name)}`,
            async () => {
              for (const jar of jars)
                await Bun.write(join(modsDir, basename(jar)), Bun.file(jar));
              return rehashUntracked();
            },
          );
          return json({ ok: true, registered, total: jars.length });
        } finally {
          await rm(tmp, { recursive: true, force: true });
        }
      }
      if (url.pathname === "/api/mods/remove" && req.method === "POST") {
        const { name } = (await req.json()) as { name?: string };
        if (!name) return json({ error: "Missing mod name" }, 400);
        const out = await run(`remove ${name}`, () => removeMod(name));
        return json({ ok: true, out });
      }
      if (url.pathname === "/api/export" && req.method === "POST") {
        const { format } = (await req.json()) as { format?: string };
        const source = format === "curseforge" ? "curseforge" : "modrinth";
        const out = await run(`export ${source}`, async () =>
          (await packwiz([source, "export", "-y"])).stdout
            .trim()
            .replace(/\x1b\[[\d;]*[A-Za-z]/g, ""),
        );
        const pack = await readPack();
        return json({
          ok: true,
          out,
          file: `${pack.name}-${pack.version}.mrpack`,
        });
      }
      if (url.pathname === "/api/refresh" && req.method === "POST") {
        await run("refresh", refreshIndex);
        return json({ ok: true });
      }
      return json({ error: "Not found" }, 404);
    } catch (e) {
      return json({ error: (e as Error).message }, 500);
    }
  },
});

console.log(`Dashboard listening on :${PORT}`);

export { server };
