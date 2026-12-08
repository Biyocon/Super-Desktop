/** The readable-stream surface needed by the stdio transport (no Node imports). */
interface NdjsonInput {
  setEncoding(encoding: "utf8"): unknown;
  on(event: "data", listener: (chunk: string) => void): unknown;
  on(event: "end" | "close", listener: () => void): unknown;
  off(event: "data", listener: (chunk: string) => void): unknown;
  off(event: "end" | "close", listener: () => void): unknown;
}

export type NdjsonLineReader = { close: () => void };

export type NdjsonFrameError = {
  kind: "limit" | "assembly";
  /** Small prefix for request correlation. May contain private data. */
  prefix: string;
  observedCodeUnits: number;
  limitCodeUnits: number;
  error: RangeError;
};

type NdjsonOptions = {
  /** Maximum JavaScript string length, excluding CR/LF delimiters. */
  maxLineCodeUnits: number;
  onFrameError: (failure: NdjsonFrameError) => void;
};

const BLOCK_CODE_UNITS = 4096;
const PREFIX_CODE_UNITS = 128;

function framePrefix(parts: Iterable<string>): string {
  let prefix = "";
  for (const part of parts) {
    prefix += part.slice(0, PREFIX_CODE_UNITS - prefix.length);
    if (prefix.length === PREFIX_CODE_UNITS) break;
  }
  // Detach the preview from any large string retained by a slice.
  return Array.from(prefix).join("");
}

/**
 * Read LF-delimited JSON text, accepting CRLF and a final unterminated frame.
 * Unlike readline, Unicode line/paragraph separators are ordinary payload.
 * The input owns UTF-8 decoding, including characters split across byte chunks.
 * With a read limit, discard an oversized frame through LF and resume.
 */
export function readNdjsonLines(
  input: NdjsonInput,
  onLine: (line: string) => void,
  options?: NdjsonOptions,
): NdjsonLineReader {
  const limitCodeUnits = options?.maxLineCodeUnits ?? Infinity;
  if (options && (!Number.isSafeInteger(limitCodeUnits) || limitCodeUnits < 1)) {
    throw new RangeError("NDJSON line limit must be a positive safe integer");
  }

  let closed = false;
  let discarding = false;
  let blocks: string[] = [];
  let fragments: string[] = [];
  let fragmentUnits = 0;
  let bufferedUnits = 0;
  let trailingCr = false;

  const reset = () => {
    blocks = [];
    fragments = [];
    fragmentUnits = 0;
    bufferedUnits = 0;
    trailingCr = false;
  };
  const close = () => {
    if (closed) return;
    closed = true;
    reset();
    input.off("data", onData);
    input.off("end", onEnd);
    input.off("close", close);
  };
  const reportFailure = (
    kind: NdjsonFrameError["kind"],
    parts: string[],
    observedCodeUnits: number,
    error: RangeError,
  ) => {
    if (!options) throw error;
    options.onFrameError({
      kind, prefix: framePrefix(parts), observedCodeUnits, limitCodeUnits, error,
    });
  };
  const accept = (part: string, complete: boolean) => {
    const units = bufferedUnits + part.length;
    const endsWithCr = part ? part.endsWith("\r") : trailingCr;
    const observedCodeUnits = units - Number(endsWithCr);
    if (observedCodeUnits > limitCodeUnits) {
      const parts = [...blocks, ...fragments, part];
      reset();
      discarding = !complete;
      reportFailure("limit", parts, observedCodeUnits, new RangeError(
        "NDJSON line exceeds the JavaScript string length limit",
      ));
      return;
    }
    if (!complete) {
      // Coalesce small chunks so a fragmented input cannot retain one
      // fragment reference per character for the lifetime of a large line.
      if (fragmentUnits + part.length >= BLOCK_CODE_UNITS) {
        if (fragments.length) blocks.push(fragments.join(""));
        fragments = [];
        fragmentUnits = 0;
      }
      if (part.length >= BLOCK_CODE_UNITS) {
        blocks.push(part);
      } else {
        fragments.push(part);
        fragmentUnits += part.length;
      }
      bufferedUnits = units;
      trailingCr = endsWithCr;
      return;
    }

    const parts = [...blocks, ...fragments];
    if (part) parts.push(part);
    reset();
    if (endsWithCr) parts[parts.length - 1] = parts[parts.length - 1].slice(0, -1);
    let line: string;
    try {
      line = parts.join("");
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      reportFailure("assembly", parts, observedCodeUnits, error);
      return;
    }
    onLine(line);
  };
  const onData = (chunk: string) => {
    let start = 0;
    while (!closed && start < chunk.length) {
      const end = chunk.indexOf("\n", start);
      if (discarding) {
        if (end === -1) return;
        discarding = false;
      } else if (end === -1) {
        accept(chunk.slice(start), false);
        return;
      } else {
        accept(chunk.slice(start, end), true);
      }
      start = end + 1;
    }
  };
  const onEnd = () => {
    try {
      if (!closed && !discarding && bufferedUnits > 0) accept("", true);
    } finally {
      close();
    }
  };
  input.setEncoding("utf8");
  input.on("data", onData);
  input.on("end", onEnd);
  input.on("close", close);
  return { close };
}
