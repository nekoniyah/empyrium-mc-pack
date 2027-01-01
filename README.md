# empyrium-mc

Modpack sources for the Empyrium Minecraft client (packwiz). See `pack/pack.toml`.

## Dev server

```bash
bun run index.ts          # packwiz serve (legacy): serves pack.toml/index/mods at $PORT
bun run index.ts --serve  # force packwiz serve even if DASHBOARD_SECRET is set
```

## Dashboard

A web UI wrapping the packwiz binary, to manage the modpack without touching the CLI.

```bash
bun run index.ts          # when DASHBOARD_SECRET is set, starts the dashboard instead
```

Env (`.env`):

```sh
PORT=10016
DASHBOARD_SECRET=your-long-random-secret
```

Every request must send the secret as the `x-secret` header (the UI does this after you paste it
in the top bar). Open `http://localhost:$PORT/` and paste the secret to connect. A successful
connection saves the secret in browser `localStorage`; **Forget** removes it.

### Features

- **Pack** — current name/version/loaders at a glance
- **Modpack version** — set the pack version (`[versions]` stays editable via migrate)
- **Loader migration** — `packwiz migrate minecraft|loader <version>` (e.g. neoforge update)
- **Add mod** — by Modrinth project ID (optionally pinned to a version id / filename),
  CurseForge addon ID (optionally file ID), or any direct download URL
- **Upload** — drop one or more `.jar` files, or a `.zip` containing jars; jars are copied into
  `pack/client-data/mods` and hashed into the index (then `packwiz refresh` runs). Uploads up to
  4 GB are accepted.
- **Remove mod** — metadata files are removed via `packwiz remove`; plain jars are deleted from
  disk and the index
- **Export** — build a `.mrpack` (Modrinth) of the current pack
- **Pack directory** — list files and folders, create folders, and delete entries. `pack.toml`
  and `index.toml` are protected from deletion.
- **Pack serving** — everything under `pack/` is served at `/pack/...` without authentication
  (launchers can't send custom headers); the dashboard and its API remain secret-protected

API routes (all under the same secret header): `GET /api/state`,
`GET /api/pack/files`, `POST /api/pack/mkdir`, `POST /api/pack/delete`,
`POST /api/version`, `POST /api/loader`, `POST /api/mods/add`, `POST /api/mods/upload`,
`POST /api/mods/remove`, `POST /api/export`, `POST /api/refresh`.
