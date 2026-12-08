import { expect, it, vi } from "vitest";
import type { PlanningState } from "@pi-desktop/shared";
import { IdleRuntimes } from "./idle-runtimes.js";

function fixture() {
  let now = 0;
  let foreground: string | undefined;
  const runtimes = new Map<string, FakeRuntime>();
  const idle = new IdleRuntimes(runtimes, (id, runtime) =>
    id === foreground || runtime.holdsExtension, () => now,
  );
  return {
    add(id: string) {
      const runtime = new FakeRuntime();
      runtimes.set(id, runtime);
      return runtime;
    },
    idle,
    setForeground: (id: string) => { foreground = id; },
    advance: (ms: number) => { now += ms; },
  };
}

class FakeRuntime {
  running = false;
  planningState: PlanningState = "inactive";
  holdsExtension = false;
  getStatus() { return { isRunning: this.running, planningState: this.planningState }; }
  dispose = vi.fn(async () => {});
}

it("releases idle sessions after thirty minutes and counts from the last operation", async () => {
  const { idle, advance, add } = fixture();
  const runtime = add("session");
  await idle.release();
  advance(30 * 60_000 - 1);
  expect(await idle.release()).toEqual([]);
  await idle.during("session", async () => {});
  advance(30 * 60_000 - 1);
  expect(await idle.release()).toEqual([]);
  advance(1);
  expect(await idle.release()).toEqual(["session"]);
  expect(runtime.dispose).toHaveBeenCalledOnce();
});

it("keeps running sessions, requests in flight, foreground sessions, plans, and extensions", async () => {
  const { idle, add, setForeground } = fixture();
  add("running").running = true;
  add("plan").planningState = "awaiting_approval";
  add("extensions").holdsExtension = true;
  add("foreground");
  setForeground("foreground");
  add("in-flight");
  add("idle");
  let finish!: () => void;
  const request = idle.during("in-flight", () => new Promise<void>((resolve) => { finish = resolve; }));
  expect(await idle.release(0)).toEqual(["idle"]);
  finish();
  await request;
  expect(await idle.release(0)).toEqual(["in-flight"]);
});

it("waits for the old runtime to dispose before using the same session again", async () => {
  const { idle, add } = fixture();
  const old = add("session");
  let finish!: () => void;
  old.dispose.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
  const release = idle.release(0);
  const reopen = vi.fn(async () => add("session"));
  const request = idle.during("session", reopen);
  await Promise.resolve();
  expect(reopen).not.toHaveBeenCalled();
  finish();
  await expect(release).resolves.toEqual(["session"]);
  await expect(request).resolves.not.toBe(old);
  expect(reopen).toHaveBeenCalledOnce();
});

it("rechecks a candidate when another session's disposal yields", async () => {
  const { idle, add, advance } = fixture();
  const first = add("first");
  const second = add("second");
  let finish!: () => void;
  first.dispose.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
  await idle.release();
  advance(30 * 60_000);
  const release = idle.release();
  await Promise.resolve();
  await idle.during("second", async () => {});
  finish();
  await expect(release).resolves.toEqual(["first"]);
  expect(second.dispose).not.toHaveBeenCalled();
});
