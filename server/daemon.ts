// The Paseo daemon on a box.
//
// Zipper installs @getpaseo/cli on the box (same version as the local
// daemon), runs `paseo daemon run` as the systemd service zipper-paseo, and
// reads the box daemon's relay connection URI with `paseo pair --json`. The
// local daemon then adds that URI as a Paseo host. With the relay, the box
// never needs to reach this machine directly.
//
// systemd services never run Zipbox's login profile: no GitHub credential
// helper, no keys from `zipbox keys`, no PATH entries vendor installers added.
// ExecStartPre dumps the login environment into a root-only file under /run,
// which systemd loads for ExecStart. Each refresh fingerprints that file, so a
// daemon started with an older environment is detectable (stale).
import { createHash } from "node:crypto";
import type { Sandbox } from "@zipbox/sdk";
import { quote, sh, sleep } from "./zipbox";

export const UNIT = "zipper-paseo.service";
const HELPER = "/usr/local/lib/zipper/daemon-env.sh";
const ENV_FILE = "/run/zipper/daemon.env";
const EXTRA_FILE = "/etc/zipper/daemon-extra.env";
const UNIT_FILE = `/etc/systemd/system/${UNIT}`;
/** Zipbox's built-in GitHub credential helper. */
const ZIPBOX_GITCONFIG = "/opt/zipbox/runtime/etc/gitconfig";

/** Variables that describe a shell, not the machine; never forwarded. */
const SKIP = [
  "_", "PWD", "OLDPWD", "SHLVL", "PS1", "PS2", "PS4", "PROMPT_COMMAND", "TERM", "COLUMNS",
  "LINES", "HOSTNAME", "SHELL", "USER", "LOGNAME", "HOME", "MAIL", "INVOCATION_ID",
  "JOURNAL_STREAM", "SYSTEMD_EXEC_PID", "PASEO_HOME",
];

const HELPER_SCRIPT = `#!/bin/bash
# Written by the Zipper Paseo plugin. Dumps a Zipbox login environment for the
# Paseo daemon (systemd EnvironmentFile format). Values never leave this machine.
set -u
umask 077
mkdir -p /run/zipper
tmp="$(mktemp /run/zipper/daemon.env.XXXXXX)"
env -i HOME=/root USER=root LOGNAME=root LANG=C.UTF-8 PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin /bin/bash -lc 'env -0' 2>/dev/null | /usr/local/bin/node -e '
  const skip = new Set(${JSON.stringify(SKIP)});
  let data = "";
  process.stdin.on("data", (c) => (data += c));
  process.stdin.on("end", () => {
    const lines = [];
    for (const entry of data.split("\\0")) {
      const i = entry.indexOf("=");
      if (i <= 0) continue;
      const name = entry.slice(0, i);
      const value = entry.slice(i + 1);
      if (skip.has(name) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
      if (name.startsWith("BASH_FUNC_") || value.includes("\\n")) continue;
      lines.push(name + "=\\"" + value.replace(/\\\\/g, "\\\\\\\\").replace(/"/g, "\\\\\\"") + "\\"");
    }
    process.stdout.write(lines.join("\\n") + "\\n");
  });
' > "$tmp" || { rm -f "$tmp"; exit 0; }
[ -r ${EXTRA_FILE} ] && cat ${EXTRA_FILE} >> "$tmp"
echo "ZIPPER_ENV=\\"$(sha256sum "$tmp" | cut -c1-16)\\"" >> "$tmp"
mv -f "$tmp" ${ENV_FILE}
exit 0
`;

function unitText(paseoBin: string) {
  return `# Written by the Zipper Paseo plugin.
[Unit]
Description=Paseo daemon (Zipper)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
Environment=HOME=/root
Environment=PASEO_HOME=/root/.paseo
ExecStartPre=-${HELPER}
EnvironmentFile=-${ENV_FILE}
ExecStart=${paseoBin} daemon run
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
`;
}

function digest(text: string) {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/**
 * Make Zipbox's GitHub credential helper visible to every process, including
 * the daemon, by including Zipbox's git config from ~/.gitconfig. Copies no
 * token. Returns true when the include was added now.
 */
export async function linkZipboxGitCredentials(box: Sandbox, signal?: AbortSignal) {
  const { code, out } = await sh(
    box,
    [
      `[ -r ${ZIPBOX_GITCONFIG} ] || { echo absent; exit 0; }`,
      `if git config --global --get-all include.path | grep -qxF ${ZIPBOX_GITCONFIG}; then echo present; exit 0; fi`,
      `git config --global --add include.path ${ZIPBOX_GITCONFIG} && echo added`,
    ].join("\n"),
    { signal, login: false },
  );
  return code === 0 && out.endsWith("added");
}

export interface InstallResult {
  /** Relay connection URI of the box daemon (a credential: never log it). */
  connectionUri: string;
  version: string;
  installed: boolean;
}

/**
 * Install (or update) Paseo on the box, run it under systemd with the Zipbox
 * environment, and return its relay connection URI.
 */
export async function installDaemon(
  box: Sandbox,
  version: string,
  log: (text: string) => void,
  signal?: AbortSignal,
): Promise<InstallResult> {
  await linkZipboxGitCredentials(box, signal)
    .then((added) => added && log("Linked Zipbox's GitHub credentials into ~/.gitconfig"))
    .catch(() => undefined);

  log(`Installing Paseo ${version} on the box`);
  const install = await sh(
    box,
    `set -e
have="$(paseo --version 2>/dev/null || true)"
if [ "$have" != ${quote(version)} ]; then
  npm install -g --no-audit --no-fund ${quote(`@getpaseo/cli@${version}`)} >/tmp/zipper-npm.log 2>&1 || { tail -20 /tmp/zipper-npm.log; exit 3; }
  echo "installed:1"
fi
echo "bin:$(command -v paseo)"`,
    { signal, timeoutMs: 15 * 60_000 },
  );
  if (install.code !== 0) throw new Error(`Installing Paseo on the box failed: ${install.out.slice(-600)}`);
  const bin = install.out.match(/^bin:(.+)$/m)?.[1]?.trim();
  if (!bin) throw new Error("Paseo installed, but the paseo command is not on the box's PATH.");

  log("Starting the Paseo daemon (systemd unit zipper-paseo)");
  const unit = unitText(bin);
  const configScript = `
const fs = require("fs");
const p = "/root/.paseo/config.json";
fs.mkdirSync("/root/.paseo", { recursive: true, mode: 0o700 });
let c = {};
try { c = JSON.parse(fs.readFileSync(p, "utf8")); } catch {}
c.version = c.version || 1;
c.daemon = c.daemon || {};
c.daemon.listen = c.daemon.listen || "127.0.0.1:6767";
c.daemon.relay = Object.assign({}, c.daemon.relay, { enabled: true });
fs.writeFileSync(p, JSON.stringify(c, null, 2));
`;
  const start = await sh(
    box,
    `set -e
mkdir -p "$(dirname ${HELPER})" /etc/zipper
changed=0
if [ "$(sha256sum ${HELPER} 2>/dev/null | cut -c1-16)" != "${digest(HELPER_SCRIPT)}" ]; then
  echo ${Buffer.from(HELPER_SCRIPT).toString("base64")} | base64 -d > ${HELPER}; chmod 700 ${HELPER}; changed=1
fi
if [ "$(sha256sum ${UNIT_FILE} 2>/dev/null | cut -c1-16)" != "${digest(unit)}" ]; then
  echo ${Buffer.from(unit).toString("base64")} | base64 -d > ${UNIT_FILE}; changed=1
fi
echo ${Buffer.from(configScript).toString("base64")} | base64 -d | node -
systemctl daemon-reload
systemctl enable ${UNIT} >/dev/null 2>&1
if [ "$changed" = 1 ] || [ -n "${install.out.includes("installed:1") ? "1" : ""}" ]; then systemctl restart ${UNIT}; else systemctl start ${UNIT}; fi
echo ok`,
    { signal, timeoutMs: 120_000, login: false },
  );
  if (start.code !== 0) throw new Error(`Starting the Paseo daemon on the box failed: ${start.out.slice(-600)}`);

  const connectionUri = await waitForPairing(box, signal);
  return { connectionUri, version, installed: install.out.includes("installed:1") };
}

/** Wait for the box daemon to come up and return its relay connection URI. */
export async function waitForPairing(box: Sandbox, signal?: AbortSignal): Promise<string> {
  const deadline = Date.now() + 3 * 60_000;
  let last = "";
  while (Date.now() < deadline) {
    const { code, out } = await sh(box, "HOME=/root PASEO_HOME=/root/.paseo paseo pair --json 2>&1", {
      signal,
      timeoutMs: 60_000,
    });
    if (code === 0) {
      try {
        const parsed = JSON.parse(out.slice(out.indexOf("{"))) as { connectionUri?: string; relayEnabled?: boolean };
        if (parsed.connectionUri) return parsed.connectionUri;
        last = parsed.relayEnabled === false ? "relay is disabled" : "no connection URI yet";
      } catch {
        last = "unreadable pair output";
      }
    } else {
      last = out.split("\n").slice(-2).join(" ").slice(0, 200);
    }
    await sleep(3_000, signal);
  }
  throw new Error(`The Paseo daemon on the box did not come up within 3 minutes (${last}). Check \`journalctl -u ${UNIT}\` on the box.`);
}

/** Whether the daemon unit runs on the box. */
export async function daemonRunning(box: Sandbox, signal?: AbortSignal): Promise<boolean> {
  const { out } = await sh(box, `systemctl is-active ${UNIT} 2>/dev/null || true`, { signal, login: false });
  return out.trim() === "active";
}

export interface DaemonEnvResult {
  /** The daemon was restarted to pick up a new environment. */
  restarted: boolean;
  /** The running daemon does not have the current environment (before any restart). */
  stale: boolean;
}

/**
 * Refresh the environment file and, when it differs from what the running
 * daemon has, restart the daemon (only with `restart: true`: a restart
 * interrupts running agents).
 */
export async function refreshDaemonEnv(box: Sandbox, options: { restart: boolean; signal?: AbortSignal }): Promise<DaemonEnvResult> {
  const { code, out } = await sh(
    box,
    `set -eu
[ -x ${HELPER} ] || { echo "stale:0"; echo "restarted:0"; exit 0; }
${HELPER}
want="$(grep '^ZIPPER_ENV=' ${ENV_FILE} 2>/dev/null | tr -d '"' | cut -d= -f2)"
pid="$(systemctl show -p MainPID --value ${UNIT} 2>/dev/null)"
have=""
[ -n "$pid" ] && [ "$pid" != 0 ] && have="$(tr '\\0' '\\n' < /proc/$pid/environ 2>/dev/null | grep '^ZIPPER_ENV=' | tr -d '"' | cut -d= -f2)"
stale=0; [ "$have" = "$want" ] || stale=1
restarted=0
if [ "${options.restart ? 1 : 0}" = 1 ] && [ "$stale" = 1 ]; then systemctl restart ${UNIT}; restarted=1; fi
echo "stale:$stale"
echo "restarted:$restarted"`,
    { signal: options.signal, timeoutMs: 120_000, login: false },
  );
  if (code !== 0) throw new Error(`Could not refresh the Paseo daemon environment: ${out.slice(-400)}`);
  return { stale: /^stale:1$/m.test(out), restarted: /^restarted:1$/m.test(out) };
}

/**
 * Set or clear Zipper-managed variables for the daemon (applied at the next
 * refresh). Returns true when the file changed.
 */
export async function setDaemonExtraEnv(box: Sandbox, vars: Record<string, string | null>, signal?: AbortSignal): Promise<boolean> {
  const ops = Object.entries(vars)
    .map(([name, value]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`Invalid variable name ${name}`);
      const drop = `grep -v '^${name}=' "$f" > "$f.tmp" || true; mv -f "$f.tmp" "$f"`;
      return value === null ? drop : `${drop}; printf '%s="%s"\\n' ${name} '${value.replace(/'/g, "")}' >> "$f"`;
    })
    .join("\n");
  const { code, out } = await sh(
    box,
    `set -e
mkdir -p /etc/zipper; f=${EXTRA_FILE}; touch "$f"; chmod 600 "$f"
before="$(sha256sum "$f" | cut -c1-64)"
${ops}
after="$(sha256sum "$f" | cut -c1-64)"
[ "$before" = "$after" ] && echo same || echo changed`,
    { signal, login: false },
  );
  if (code !== 0) throw new Error(`Could not update the daemon environment: ${out.slice(-300)}`);
  return out.endsWith("changed");
}

/**
 * Agent harness processes on the box that the Paseo daemon did not start
 * (someone using an agent in a Zipbox terminal or over SSH). "name:pid,…".
 */
const OUTSIDE_AGENTS_SCRIPT = `
const fs = require("fs");
const procs = {};
for (const d of fs.readdirSync("/proc")) {
  if (!/^\\d+$/.test(d)) continue;
  try {
    const stat = fs.readFileSync("/proc/" + d + "/stat", "utf8");
    const m = /^\\d+ \\((.*)\\) \\S (\\d+)/.exec(stat);
    const cmd = fs.readFileSync("/proc/" + d + "/cmdline", "utf8").split("\\0").join(" ").trim();
    if (m) procs[d] = { comm: m[1], ppid: m[2], cmd };
  } catch {}
}
const agents = /^(claude|codex|pi|cursor-agent|opencode|amp|gemini|aider|goose|cline|hermes|grok|muse)$/;
const fromPaseo = (p) => /paseo daemon|@getpaseo\\/|zipbox-exec/.test(p.cmd);
const out = [];
for (const [pid, p] of Object.entries(procs)) {
  const parts = p.cmd.split(" ");
  const base = (parts[0] || "").split("/").pop();
  const script = (parts[1] || "").split("/").pop();
  if (!(agents.test(p.comm) || agents.test(base) || (base === "node" && agents.test(script)))) continue;
  let cur = procs[p.ppid], managed = false, guard = 0;
  while (cur && guard++ < 64) { if (fromPaseo(cur)) { managed = true; break; } cur = procs[cur.ppid]; }
  if (!managed) out.push((agents.test(base) ? base : agents.test(script) ? script : p.comm) + ":" + pid);
}
process.stdout.write(out.join(","));
`;

export async function outsideAgentProcesses(box: Sandbox): Promise<string[]> {
  const result = await box.exec(["node", "-e", OUTSIDE_AGENTS_SCRIPT], { timeoutMs: 30_000 });
  return result.stdout.trim().split(",").map((item) => item.trim()).filter(Boolean);
}
