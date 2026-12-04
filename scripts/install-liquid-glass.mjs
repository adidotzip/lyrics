import { spawnSync } from "node:child_process";

const registry = "https://liquidglass.onemorethink.dev/r/liquid-glass.json";

const result = spawnSync("npx", ["shadcn@latest", "add", registry, "--yes", "--overwrite"], {
  stdio: "inherit",
  shell: process.platform === "win32"
});

if (result.status !== 0) process.exit(result.status ?? 1);
