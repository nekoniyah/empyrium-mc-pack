import { execFile } from "node:child_process";
import "dotenv/config";
import { packwizBinary, packFolder, packFile } from "./packwiz.ts";

if (process.env.DASHBOARD_SECRET && !process.argv.includes("--serve")) {
  await import("./server.ts");
} else {
  const res = execFile(
    packwizBinary,
    ["serve", "--port", (process.env.PORT ?? "8080").toString(), "--pack-file", packFile, "--meta-folder-base", packFolder],
    { cwd: packFolder },
    (error) => {
      if (error) throw error;
    },
  );

  res.stdout?.on("data", console.log);
  res.stderr?.on("data", console.error);
  res.on("exit", process.exit);
  res.on("close", process.exit);
  res.on("spawn", () => {
    console.log(`packwiz serve listening on :${process.env.PORT ?? 8080}`);
  });
}
