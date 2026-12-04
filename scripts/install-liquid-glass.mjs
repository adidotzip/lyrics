import { spawnSync } from "node:child_process";

const components = [
  "https://liquidglass.onemorethink.dev/r/card.json",
  "https://liquidglass.onemorethink.dev/r/button.json",
  "https://liquidglass.onemorethink.dev/r/tabs.json"
];

for (const component of components) {
  const result = spawnSync("npx", ["shadcn@latest", "add", component, "--yes", "--overwrite"], {
    stdio: "inherit",
    shell: process.platform === "win32"
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}