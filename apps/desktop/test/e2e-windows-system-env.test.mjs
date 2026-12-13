import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { windowsSystemEnv } from "../../../scripts/e2e/windows-system-env.mjs";

const windows = "C:\\Windows";

test("keeps canonically spelled Windows system variables only", () => {
  assert.deepEqual(windowsSystemEnv({ SystemRoot: windows, WINDIR: windows, PATH: "x", HTTPS_PROXY: "y" }),
    { SystemRoot: windows, WINDIR: windows });
});

test("finds SYSTEMROOT and windir in a plain copy of process.env", () => {
  assert.deepEqual(windowsSystemEnv({ SYSTEMROOT: windows, windir: windows }), { SystemRoot: windows, WINDIR: windows });
});

test("prefers the canonical spelling when several spellings exist", () => {
  assert.deepEqual(windowsSystemEnv({ SYSTEMROOT: "D:\\Other", SystemRoot: windows }), { SystemRoot: windows });
});

test("skips empty or missing values", () => {
  assert.deepEqual(windowsSystemEnv({ SYSTEMROOT: "", WINDIR: undefined }), {});
  assert.deepEqual(windowsSystemEnv({}), {});
});

test("owned Harness Conductor E2E builds its child environment with the helper", () => {
  // The runner is a top-level script with side effects, so it cannot be imported.
  // Check the env literal itself, without comments, rather than the whole file.
  const runner = readFileSync(new URL("../../../scripts/e2e-harness-conductor.mjs", import.meta.url), "utf8");
  const literals = [...runner.matchAll(/const env = \{ HOME: home,[\s\S]*?\};/g)].map(match => match[0]);
  assert.equal(literals.length, 1, "exactly one owned child env literal");
  const code = literals[0].replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(code, /^\s*\.\.\.windowsSystemEnv\(originalEnv\),\s*$/m);
  assert.doesNotMatch(runner, /originalEnv\.SystemRoot|originalEnv\.WINDIR/);
  assert.match(runner, /new HostProcess\(\{[^}]*\benv\b/, "the host receives that env");
  assert.match(runner, /await launch\(env\)/, "Electron receives that env");
});