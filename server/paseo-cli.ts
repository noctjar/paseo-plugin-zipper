// The `paseo` CLI on the daemon host. Zipper's timers (scheduler, idle sweep,
// run tracking) run with no app connected, and the plugin SDK only hands a
// Paseo client to RPC handlers and hooks, so background work talks to the
// local daemon and to each box's daemon through the CLI. Box daemons are
// reached with `--host <relay connection URI>`.
import { execCommand } from "@getpaseo/plugin/server";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

let resolved: string | null = null;

/** The paseo executable: PATH first, then next to the running Node (Homebrew/npm global layouts). */
function paseoBin(): string {
  if (resolved) return resolved;
  const override = process.env.ZIPPER_PASEO_BIN?.trim();
  if (override) return (resolved = override);
  const candidates = [
    join(dirname(process.execPath), "paseo"),
    "/home/linuxbrew/.linuxbrew/bin/paseo",
    "/usr/local/bin/paseo",
    "/opt/homebrew/bin/paseo",
  ];
  resolved = candidates.find((candidate) => existsSync(candidate)) ?? "paseo";
  return resolved;
}

export class PaseoCliError extends Error {}

export async function paseo(
  args: string[],
  options: { host?: string | null; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<string> {
  const argv = [...(options.host ? ["--host", options.host] : []), ...args];
  try {
    const { stdout } = await execCommand(paseoBin(), argv, {
      timeout: options.timeoutMs ?? 60_000,
      maxBuffer: 16 * 1024 * 1024,
      ...(options.signal ? { signal: options.signal } : {}),
      env: { ...process.env, NO_COLOR: "1" },
    });
    return stdout;
  } catch (error) {
    const detail = error as { stderr?: string; stdout?: string; message?: string };
    const text = (detail.stderr || detail.stdout || detail.message || String(error)).trim();
    // Never echo a connection URI (it is a credential for the box daemon).
    throw new PaseoCliError(`paseo ${args[0] ?? ""} failed: ${redact(text).slice(-600)}`);
  }
}

export async function paseoJson<T = unknown>(
  args: string[],
  options: { host?: string | null; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  // `--json` must come before a `--` that ends the options.
  const end = args.indexOf("--");
  const withJson = end === -1 ? [...args, "--json"] : [...args.slice(0, end), "--json", ...args.slice(end)];
  const out = await paseo(withJson, options);
  try {
    return JSON.parse(out) as T;
  } catch {
    throw new PaseoCliError(`paseo ${args[0] ?? ""} returned non-JSON output`);
  }
}

export function redact(text: string): string {
  return text.replace(/\b(relay|wss?|tcp):\/\/\S+/g, "$1://…").replace(/https:\/\/app\.paseo\.sh\/\S*#\S+/g, "https://app.paseo.sh/…");
}

export async function localPaseoVersion(): Promise<string | null> {
  try {
    return (await paseo(["--version"], { timeoutMs: 15_000 })).trim() || null;
  } catch {
    return null;
  }
}

/** One agent as `paseo ls --json` / `paseo inspect --json` report it. */
export interface CliAgent {
  id: string;
  status: string;
  title?: string | null;
  name?: string | null;
  cwd?: string;
  createdAt?: string;
  updatedAt?: string;
  lastUserMessageAt?: string | null;
  labels?: Record<string, string>;
  archivedAt?: string | null;
}
