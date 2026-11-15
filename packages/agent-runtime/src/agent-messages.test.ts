import { describe, expect, it } from "vitest";
import { usageFromPi, usageToPi } from "./agent-messages.js";

describe("Pi usage conversion", () => {
  it.each([[0, 0], [0, 4], [9, 0]])(
    "retains explicit cache read/write %i/%i through replay",
    (cacheRead, cacheWrite) => {
      const source = {
        ...usageToPi({ inputTokens: 10, outputTokens: 5, totalTokens: 15 + cacheRead + cacheWrite }),
        cacheRead,
        cacheWrite,
      };
      const converted = usageFromPi(source);
      expect(converted).toMatchObject({
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        totalTokens: 15 + cacheRead + cacheWrite,
      });
      expect(usageFromPi(usageToPi(converted))).toMatchObject({
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
      });
    },
  );

  it.each([undefined, NaN, -1])("leaves unavailable cache usage absent: %s", (value) => {
    const source = usageToPi({ inputTokens: 10, outputTokens: 5, totalTokens: 15 });
    for (const key of ["cacheRead", "cacheWrite"] as const) {
      if (value === undefined) Reflect.deleteProperty(source, key);
      else source[key] = value;
    }
    const converted = usageFromPi(source);
    expect(converted?.cacheReadTokens).toBeUndefined();
    expect(converted?.cacheWriteTokens).toBeUndefined();
  });
});
