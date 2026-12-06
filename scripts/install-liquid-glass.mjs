import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";

const registries = [
  "https://liquidglass.onemorethink.dev/r/liquid-glass.json",
  "https://liquidglass.onemorethink.dev/r/search.json",
  "https://liquidglass.onemorethink.dev/r/dialog.json",
  "https://liquidglass.onemorethink.dev/r/sweep.json"
];

for (const registry of registries) {
  const result = spawnSync("npx", ["shadcn@latest", "add", registry, "--yes", "--overwrite"], {
    stdio: "inherit",
    shell: process.platform === "win32"
  });

  if (result.status !== 0) process.exit(result.status ?? 1);
}

const searchComponent = new URL("../src/components/liquid-glass/glass-search.tsx", import.meta.url);
const searchSource = await readFile(searchComponent, "utf8");
const invalidLensViewBox = "viewBox: '0 24'";
const correctedLensViewBox = "viewBox: '0 0 24 24'";
const lensUsage = "            <Lens />";
if (!searchSource.includes(lensUsage)) {
  throw new Error("The GlassSearch lens usage changed; update the local lens removal.");
}

if (searchSource.includes(invalidLensViewBox)) {
  await writeFile(searchComponent, searchSource.replace(invalidLensViewBox, correctedLensViewBox).replace(lensUsage, ""));
} else if (!searchSource.includes(correctedLensViewBox)) {
  throw new Error("The GlassSearch lens SVG changed; update the local viewBox correction.");
} else {
  await writeFile(searchComponent, searchSource.replace(lensUsage, ""));
}
