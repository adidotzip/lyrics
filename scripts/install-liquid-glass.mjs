import { spawnSync } from "node:child_process";

const registries = [
  "https://liquidglass.onemorethink.dev/r/liquid-glass.json",
  "https://liquidglass.onemorethink.dev/r/search.json"
];

for (const registry of registries) {
  const result = spawnSync("npx", ["shadcn@latest", "add", registry, "--yes", "--overwrite"], {
    stdio: "inherit",
    shell: process.platform === "win32"
  });

  if (result.status !== 0) process.exit(result.status ?? 1);
}
