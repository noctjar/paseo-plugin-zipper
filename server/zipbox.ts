// Thin helpers over @zipbox/sdk: client construction, box lookup, shell
// commands on a box, and errors.
import { createHash } from "node:crypto";
import { Zipbox, ZipboxError, type Sandbox, type SandboxInfo } from "@zipbox/sdk";

export class NotConfiguredError extends Error {
  constructor() {
    super("Zipbox is not configured. Add your Zipbox API key (zb_…) in Settings → Zipper.");
    this.name = "NotConfiguredError";
  }
}

export function createClient(apiKey: string | undefined, apiUrl: string | undefined): Zipbox {
  if (apiKey === undefined || apiKey.trim() === "") throw new NotConfiguredError();
  return new Zipbox({ apiKey: apiKey.trim(), ...(apiUrl?.trim() ? { baseUrl: apiUrl.trim() } : {}) });
}

export function isZipboxError(error: unknown, ...codes: string[]): error is ZipboxError {
  return error instanceof ZipboxError && (codes.length === 0 || codes.includes(error.code));
}

/** Secret-free, user-facing text for any error. */
export function describeError(error: unknown): string {
  if (error instanceof ZipboxError) {
    const hint =
      error.code === "insufficient_credits"
        ? " Top up your Zipbox credits and retry."
        : error.code === "unauthorized"
          ? " Check the Zipbox API key in Settings → Zipper."
          : error.code === "machine_limit_reached"
            ? " Reuse an existing box name instead of creating a new one."
            : "";
    return `Zipbox ${error.code}: ${error.message}.${hint}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Deterministic default box name, so a retried create reuses the same box. */
export function defaultBoxName(prefix: string, key: string): string {
  const safePrefix =
    prefix
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "paseo";
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 8);
  return `${safePrefix}-${digest}`;
}

const gone = (box: { status: SandboxInfo["status"] | null }) => box.status === "destroyed" || box.status === "deleting";

export async function findBoxByName(zb: Zipbox, name: string, signal?: AbortSignal): Promise<SandboxInfo | null> {
  const boxes = await zb.sandboxes.list({ signal });
  return boxes.find((box) => box.name === name && !gone(box)) ?? null;
}

/** Read a box, or null when Zipbox no longer has it. */
export async function getBoxOrNull(zb: Zipbox, boxId: string, signal?: AbortSignal): Promise<Sandbox | null> {
  try {
    const box = await zb.sandboxes.get(boxId, { signal });
    return gone(box) ? null : box;
  } catch (error) {
    if (isZipboxError(error, "not_found")) return null;
    throw error;
  }
}

/** Bring a box to ready: resume it when paused (or still pausing), otherwise wait for it. */
export async function ensureRunning(zb: Zipbox, box: Sandbox, signal?: AbortSignal): Promise<Sandbox> {
  if (box.status === "paused" || box.status === "stopping") return zb.sandboxes.resume(box.id, { signal });
  await box.waitReady({ signal });
  return box;
}

export interface ShResult {
  code: number;
  out: string;
}

/**
 * Run a bash script on the box. `login: true` uses a login shell, so it sees
 * what a Zipbox terminal sees (PATH additions, zipbox keys).
 */
export async function sh(
  box: Sandbox,
  script: string,
  options: { signal?: AbortSignal | undefined; timeoutMs?: number; login?: boolean } = {},
): Promise<ShResult> {
  const result = await box.exec(["bash", options.login === false ? "-c" : "-lc", script], {
    timeoutMs: options.timeoutMs ?? 60_000,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return { code: result.exitCode ?? 1, out: `${result.stdout}${result.stderr}`.trim() };
}

export function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
