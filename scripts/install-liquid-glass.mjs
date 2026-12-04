import { spawnSync } from "node:child_process";

const registry = "https://liquidglass.onemorethink.dev/r/liquid-glass.json";

const commands = [
  ["shadcn@latest", "add", registry, "--yes", "--overwrite"],
  ["shadcn@latest", "add", "https://liquidglass.onemorethink.dev/r/search.json", "--yes", "--overwrite"]
];

for (const args of commands) {
  const result = spawnSync("npx", args, {
    stdio: "inherit",
    shell: process.platform === "win32"
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
