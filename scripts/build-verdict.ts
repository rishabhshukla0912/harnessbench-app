/**
 * Builds packages/verdict: the verdict engine and its JSON CLI as plain JavaScript with type
 * declarations, so other projects (harnesskit, CI jobs) can install it instead of vendoring a copy.
 * `npm run build:verdict`, then `npm pack ./packages/verdict` to check, `npm publish ./packages/verdict` to release.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const pkg = `${root}packages/verdict/`;
rmSync(`${pkg}dist`, { recursive: true, force: true });
execFileSync(process.execPath, [`${root}node_modules/typescript/bin/tsc`, "-p", `${root}tsconfig.verdict.json`], { stdio: "inherit" });

for (const name of ["verdict", "power"]) {
  const cli = `${pkg}dist/cli/${name}.js`;
  const body = readFileSync(cli, "utf8").replace(/^#!.*\n/, "");
  writeFileSync(cli, `#!/usr/bin/env node\n${body}`, { mode: 0o755 });
}

const { ENGINE_VERSION } = await import("../src/lib/verdict/verdict.ts");
const manifest = JSON.parse(readFileSync(`${pkg}package.json`, "utf8"));
if (manifest.version !== ENGINE_VERSION) {
  throw new Error(`packages/verdict/package.json is ${manifest.version} but ENGINE_VERSION is ${ENGINE_VERSION}`);
}
copyFileSync(`${root}LICENSE`, `${pkg}LICENSE`);
copyFileSync(`${root}docs/verdict-engine.md`, `${pkg}README.md`);
process.stdout.write(`built ${pkg}dist (engine ${ENGINE_VERSION})\n`);
