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
  const runner = readFileSync(new URL("../../../scripts/e2e-harness-conductor.mjs", import.meta.url), "utf8");
  assert.match(runner, /\.\.\.windowsSystemEnv\(originalEnv\)/);
  assert.doesNotMatch(runner, /originalEnv\.SystemRoot|originalEnv\.WINDIR/);
});