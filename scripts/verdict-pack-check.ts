/**
 * Checks packages/verdict the way a user would get it: packs it, installs the tarball into an
 * empty project with no network, runs both commands, imports the engine, and type-checks a
 * consumer against the shipped declarations. CI runs it after `npm run build:verdict`, and
 * `npm publish ./packages/verdict` runs it first (prepublishOnly), so a broken build can't ship.
 *
 *   npm run build:verdict && npm run check:verdict-pack
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const pkgDir = join(root, "packages/verdict");
const manifest = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
const { ENGINE_VERSION } = await import("../src/lib/verdict/verdict.ts");

function check(ok: unknown, message: string): void {
  if (!ok) {
    process.stderr.write(`verdict-pack-check: ${message}\n`);
    process.exit(1);
  }
}

check(existsSync(join(pkgDir, "dist/lib/verdict/index.js")), "no build. Run npm run build:verdict first.");
check(manifest.version === ENGINE_VERSION, `package.json is ${manifest.version} but ENGINE_VERSION is ${ENGINE_VERSION}.`);
const changelog = readFileSync(join(pkgDir, "CHANGELOG.md"), "utf8");
check(changelog.includes(`## ${manifest.version}`), `CHANGELOG.md has no "## ${manifest.version}" entry.`);
check(!manifest.dependencies || !Object.keys(manifest.dependencies).length, "the package must have no runtime dependencies.");

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
// Under `npm publish` (prepublishOnly) npm passes its own flags down as npm_config_* variables,
// such as dry_run, which would stop the nested pack from writing a tarball. Run clean.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_(config|lifecycle|package)_/i.test(key)));
const work = mkdtempSync(join(tmpdir(), "verdict-pack-"));
try {
  const packed = JSON.parse(execFileSync(npm, ["pack", "--json", "--pack-destination", work], { cwd: pkgDir, encoding: "utf8", env }));
  const files: string[] = packed[0].files.map((file: { path: string }) => file.path);
  for (const required of ["README.md", "LICENSE", "CHANGELOG.md", "dist/lib/verdict/index.js", "dist/lib/verdict/index.d.ts", "dist/cli/verdict.js", "dist/cli/power.js"]) {
    check(files.includes(required), `the tarball is missing ${required}.`);
  }
  check(!files.some((file) => file.endsWith(".ts") && !file.endsWith(".d.ts")), "the tarball ships TypeScript sources.");

  const app = join(work, "app");
  mkdirSync(app);
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }));
  execFileSync(npm, ["install", "--offline", "--no-audit", "--no-fund", join(work, packed[0].filename)], { cwd: app, stdio: "pipe", env });

  const input = join(root, "examples/verdict-input.json");
  const bin = (name: string) => join(app, "node_modules/.bin", name);
  const out = JSON.parse(execFileSync(bin("harnessbench-verdict"), [input], { encoding: "utf8" }));
  check(out.kind === "harnessbench-verdict" && out.engine === ENGINE_VERSION, "harnessbench-verdict did not print a verdict.");
  const power = execFileSync(bin("harnessbench-power"), ["--tasks", "10", "--samples", "2", "--gain", "0.5", "--draws", "20"], { encoding: "utf8" });
  check(power.length > 0, "harnessbench-power printed nothing.");

  writeFileSync(
    join(app, "use.ts"),
    `import { verdict, passAtK, ENGINE_VERSION, type Verdict } from "harnessbench-verdict";
const v: Verdict = verdict({ kind: "harnessbench-verdict-input", version: 1, results: [
  { task: "a", harness: "x", passed: true }, { task: "a", harness: "y", passed: false } ] });
console.log(JSON.stringify({ engine: ENGINE_VERSION, comparisons: v.comparisons.length, p: passAtK(5, 2, 1) }));
`,
  );
  writeFileSync(
    join(app, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", target: "ES2022", strict: true, noEmit: true, types: [] }, files: ["use.ts"] }),
  );
  execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", app], { stdio: "inherit" });
  writeFileSync(
    join(app, "use.mjs"),
    `import { verdict, passAtK, ENGINE_VERSION } from "harnessbench-verdict";
import pkg from "harnessbench-verdict/package.json" with { type: "json" };
const v = verdict({ kind: "harnessbench-verdict-input", version: 1, results: [
  { task: "a", harness: "x", passed: true }, { task: "a", harness: "y", passed: false } ] });
console.log(JSON.stringify({ engine: ENGINE_VERSION, version: pkg.version, comparisons: v.comparisons.length, p: passAtK(5, 2, 1) }));
`,
  );
  const used = JSON.parse(execFileSync(process.execPath, ["use.mjs"], { cwd: app, encoding: "utf8" }));
  check(used.engine === ENGINE_VERSION && used.version === ENGINE_VERSION && used.comparisons === 1 && Math.abs(used.p - 0.4) < 1e-12, "importing the package gave the wrong result.");
  process.stdout.write(`verdict-pack-check: ${packed[0].filename} (${files.length} files) installs, runs and type-checks\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
