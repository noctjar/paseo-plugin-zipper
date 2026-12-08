// Preflight: make a box ready for an automation. Everything that needs
// nothing from the user is done here; everything else comes back as a precise
// list, with a link to the box when the user finishes a step in Zipbox.
import { boxOsUrl, type Permissions, type Tier } from "../shared/constants";
import type { PreflightReport, PreflightStep, ProfileTarget } from "../shared/contracts";
import type { Boxes } from "./boxes";
import { linkZipboxGitCredentials, refreshDaemonEnv, setDaemonExtraEnv } from "./daemon";
import { HARNESSES, approveClaudeKey, harnessAuth, harnessInstalled, installHarness } from "./harness";
import { paseoJson, type CliAgent } from "./paseo-cli";
import { checkoutPath } from "./profile";
import { installTool, missingTools, recipeFor, type ToolRequirement } from "./tools";
import { describeError, quote, sh, sleep } from "./zipbox";

export interface PreflightRequest {
  target: ProfileTarget;
  tier?: Tier | undefined;
  providerId?: string | undefined;
  permissions?: Permissions | undefined;
  tools?: ToolRequirement[] | undefined;
  secrets?: string[] | undefined;
  /** Apply fixes that need nothing from the user. */
  fix: boolean;
  /** May create a box that does not exist (box names count toward the Zipbox limit). */
  allowCreate?: boolean | undefined;
  /** Wake a paused box that is already a Paseo host so a check can look at it (Verify setup). */
  wake?: boolean | undefined;
  /** Open Zipbox's key form for missing secrets (prepare: yes; scheduled runs: no). */
  requestSecrets: boolean;
  signal?: AbortSignal | undefined;
  onProgress?: ((text: string) => void) | undefined;
}

export interface PreflightResult extends PreflightReport {
  /** Relay URI of the box daemon when the box is a Paseo host (never shown to the app). */
  connection: string | null;
  checkout: string;
  /** This check woke the box (the caller may pause it again). */
  woke: boolean;
}

export async function preflight(boxes: Boxes, request: PreflightRequest): Promise<PreflightResult> {
  const { signal, target } = request;
  const progress = request.onProgress ?? (() => undefined);
  const steps: PreflightStep[] = [];
  const add = (step: PreflightStep) => {
    steps.push(step);
    progress(`${step.status.padEnd(7)} ${step.label}: ${step.detail}`);
  };
  let boxId: string | null = null;
  let boxUrl: string | null = null;
  const checkout = checkoutPath(target.repo);
  let woke = false;
  const finish = (): PreflightResult => ({
    ready: steps.every((step) => step.status !== "needed"),
    box: target.box,
    boxId,
    boxUrl,
    steps,
    connection: boxId ? boxes.connection(boxId) : null,
    checkout,
    woke,
  });
  const inUi = (todo: string) => (boxUrl ? { todo: `${todo} (open the box: ${boxUrl})`, url: boxUrl } : { todo });

  // 1. The box exists, is a Paseo host, and runs with its daemon online.
  const zb = await boxes.client();
  const resolved = await boxes.resolve(target.box, signal).catch(() => null);
  let record = resolved?.record ?? null;
  if (resolved?.box) {
    boxId = resolved.box.id;
    boxUrl = boxOsUrl(boxId);
  }
  if (record === null) {
    if (!resolved?.box && !(request.fix && request.allowCreate)) {
      add({
        id: "box",
        label: "Box",
        status: "needed",
        detail: `${target.box} does not exist on Zipbox`,
        todo: `Creating it uses one of your Zipbox box names (they stay used even after a delete). Allow creating the box, or pick an existing box`,
      });
      return finish();
    }
    if (!request.fix) {
      add({
        id: "box",
        label: "Box",
        status: "needed",
        detail: resolved?.box ? "Exists, but is not a Paseo host yet" : "Does not exist yet",
        todo: "Save & prepare adds it as a Paseo host",
      });
      return finish();
    }
    progress(resolved?.box ? `Adopting ${target.box}…` : `Creating ${target.box}…`);
    record = await boxes.attach({ box: target.box, tier: request.tier, allowCreate: request.allowCreate === true }, progress, signal);
    add({ id: "box", label: "Box", status: "done", detail: resolved?.box ? "Adopted as a Paseo host" : "Created and added to Paseo" });
  } else {
    const host = (await boxes.hosts()).find((entry) => entry.registrationId === record!.registrationId);
    const box = await zb.sandboxes.get(record.boxId, signal ? { signal } : {}).catch(() => null);
    if (host?.status === "online" && box?.status === "running") {
      add({ id: "box", label: "Box", status: "ok", detail: "Paseo host, running and online" });
    } else if (request.fix || request.wake) {
      progress(`Waking ${target.box}…`);
      record = await boxes.wake(record.boxId, progress, signal);
      woke = box?.status !== "running";
      add({ id: "box", label: "Box", status: "done", detail: request.fix ? "Woken and reconnected" : "Woken to check it" });
    } else {
      add({
        id: "box",
        label: "Box",
        status: "needed",
        detail: `Box ${box?.status ?? "missing"}, host ${host?.status ?? "missing"}`,
        todo: `Wake ${target.box} on the Zipper screen, or use Save & prepare`,
      });
      return finish();
    }
  }
  boxId = record.boxId;
  boxUrl = boxOsUrl(boxId);
  const box = await zb.sandboxes.get(record.boxId, signal ? { signal } : {});
  const connection = boxes.connection(record.boxId);

  // 2. The daemon runs with the box's Zipbox environment (git, keys, PATH).
  try {
    const env = await refreshDaemonEnv(box, { restart: false, ...(signal ? { signal } : {}) });
    add({
      id: "daemon-env",
      label: "Daemon environment",
      status: env.stale ? "warn" : "ok",
      detail: env.stale
        ? "The Paseo daemon runs with an older Zipbox environment; Save & prepare refreshes it when no agent is running"
        : "The Paseo daemon gets the box's Zipbox environment (git credentials, keys, PATH)",
    });
  } catch (error) {
    add({ id: "daemon-env", label: "Daemon environment", status: "warn", detail: describeError(error) });
  }

  // 3. Project: git access and a checkout on the box.
  const label = `Project ${target.projectName}`;
  const present = await sh(box, `[ -d ${quote(checkout)}/.git ] && echo yes || echo no`, { signal, login: false });
  if (present.out.endsWith("yes")) {
    add({ id: "project", label, status: "ok", detail: `Checked out at ${checkout}` });
  } else {
    const reach = async () =>
      (await sh(box, `GIT_TERMINAL_PROMPT=0 timeout 30 git ls-remote --heads ${quote(target.repo)} >/dev/null 2>&1`, { signal })).code === 0;
    let ok = await reach();
    if (!ok && request.fix && (await linkZipboxGitCredentials(box, signal))) ok = await reach();
    if (!ok) {
      add({
        id: "project",
        label,
        status: "needed",
        detail: `The box cannot read ${target.repo}`,
        ...(/github\.com/i.test(target.repo)
          ? inUi("Connect GitHub to this box in Zipbox (it gives the box a token for your repos)")
          : { todo: `Give the box credentials for ${target.repo}` }),
      });
    } else if (request.fix) {
      progress(`Cloning ${target.projectName} onto the box…`);
      const clone = await sh(
        box,
        `mkdir -p "$(dirname ${quote(checkout)})" && GIT_TERMINAL_PROMPT=0 git clone ${quote(target.repo)} ${quote(checkout)} 2>&1 | tail -5`,
        { signal, timeoutMs: 15 * 60_000 },
      );
      const cloned = (await sh(box, `[ -d ${quote(checkout)}/.git ] && echo yes || echo no`, { signal, login: false })).out.endsWith("yes");
      add({
        id: "project",
        label,
        status: cloned ? "done" : "needed",
        detail: cloned ? `Cloned to ${checkout}` : `Clone failed: ${clone.out.slice(-300)}`,
        ...(cloned ? {} : { todo: "Fix the repo URL or the box's git access, then Verify setup again" }),
      });
    } else {
      add({ id: "project", label, status: "needed", detail: "Not checked out on the box yet (git access works)", todo: "Save & prepare does this" });
    }
  }

  // 4. Harness: installed, known to the box's Paseo daemon, signed in.
  if (request.providerId) {
    const spec = HARNESSES[request.providerId];
    if (spec === undefined) {
      add({ id: "harness", label: request.providerId, status: "warn", detail: "Harness Zipper does not know: not checked" });
    } else {
      let installed = await harnessInstalled(box, spec, signal);
      if (!installed && request.fix) {
        progress(`Installing ${spec.label}…`);
        const result = await installHarness(box, spec, signal);
        installed = result.ok && (await harnessInstalled(box, spec, signal));
        add({
          id: "harness",
          label: spec.label,
          status: installed ? "done" : "needed",
          detail: installed ? "Installed" : `Install failed: ${result.output.slice(-300)}`,
          ...(installed ? {} : inUi(`Install ${spec.label} on the box from Zipbox (harness picker), then Verify setup again`)),
        });
      } else {
        add({
          id: "harness",
          label: spec.label,
          status: installed ? "ok" : "needed",
          detail: installed ? "Installed" : "Not installed",
          ...(installed ? {} : { todo: "Save & prepare does this" }),
        });
      }
      if (installed) {
        const auth = await harnessAuth(box, spec, signal);
        if (auth.status === "key" && spec.providerId === "claude" && request.fix) await approveClaudeKey(box, signal);
        add({
          id: "harness-auth",
          label: `${spec.label} sign-in`,
          status: auth.status === "none" ? "needed" : "ok",
          detail: auth.detail,
          ...(auth.status === "none" ? inUi(`${spec.loginHint}, then Verify setup again`) : {}),
        });
        await checkPermissions(spec.providerId, spec.label);
      }
    }
  }

  async function checkPermissions(providerId: string, harnessLabel: string) {
    if (request.permissions === undefined) {
      add({
        id: "permissions",
        label: `${harnessLabel} permissions`,
        status: "needed",
        detail: "Not chosen. An unattended run stops when the agent hits a permission prompt",
        todo:
          "Choose Skip permissions (the harness's unattended mode: full access, nothing stops a run) or Harness settings (only what the agent's settings allow; add allow rules for everything the job does)",
      });
      return;
    }
    const spec = HARNESSES[providerId];
    if (providerId !== "claude") {
      add({
        id: "permissions",
        label: `${harnessLabel} permissions`,
        status: request.permissions === "skip" && spec?.unattendedMode === null ? "warn" : "ok",
        detail:
          request.permissions === "skip"
            ? spec?.unattendedMode
              ? `Runs in mode ${spec.unattendedMode} (full access)`
              : `${harnessLabel} has no permission modes in Paseo; it runs as configured on the box`
            : "Runs in the provider's default mode",
      });
      return;
    }
    if (request.permissions === "skip") {
      // Claude Code refuses to skip permissions as root unless IS_SANDBOX=1.
      if (request.fix) await setDaemonExtraEnv(box, { IS_SANDBOX: "1" }, signal);
      const { out } = await sh(
        box,
        `node -e 'try{const s=require("/root/.claude/settings.json");process.stdout.write(String(s.skipDangerousModePermissionPrompt===true))}catch{process.stdout.write("false")}'`,
        { signal },
      );
      const accepted = out.trim().endsWith("true");
      add({
        id: "permissions",
        label: "Claude Code permissions",
        status: accepted ? "ok" : "needed",
        detail: accepted
          ? "Skip permissions: accepted on this box; the daemon runs Claude Code with IS_SANDBOX=1"
          : "Skip permissions chosen, but nobody has accepted Claude Code's one-time warning on this box",
        ...(accepted
          ? {}
          : inUi(
              "A person must accept it once: run `IS_SANDBOX=1 claude --dangerously-skip-permissions` in a terminal on the box and accept, then Verify setup again",
            )),
      });
      return;
    }
    if (request.fix) await setDaemonExtraEnv(box, { IS_SANDBOX: null }, signal);
    const files = ["/root/.claude/settings.json", `${checkout}/.claude/settings.json`, `${checkout}/.claude/settings.local.json`];
    const { out } = await sh(
      box,
      `node -e '
        let allow = 0, mode = null;
        for (const f of ${JSON.stringify(files)}) {
          try { const p = require(f).permissions || {}; allow += (p.allow || []).length; if (p.defaultMode) mode = p.defaultMode; } catch {}
        }
        process.stdout.write(JSON.stringify({ allow, mode }));'`,
      { signal },
    );
    let summary = { allow: 0, mode: null as string | null };
    try {
      summary = JSON.parse(out.split("\n").pop() ?? "{}");
    } catch {
      // keep defaults
    }
    const open = summary.mode === "bypassPermissions" || summary.mode === "auto" || summary.allow > 0;
    add({
      id: "permissions",
      label: "Claude Code permissions",
      status: open ? "ok" : "warn",
      detail: `From settings: ${summary.allow} allow rule(s)${summary.mode ? `, defaultMode ${summary.mode}` : ""}`,
      ...(open
        ? {}
        : {
            todo: "No allow rules: a run stops at the first tool that needs approval. Add permissions.allow rules to the project's .claude/settings.json (or ~/.claude/settings.json on the box), or choose Skip permissions",
          }),
    });
  }

  // 5. CLI tools the job uses.
  const tools = request.tools ?? [];
  if (tools.length > 0) {
    const missing = await missingTools(box, tools, signal);
    for (const tool of tools) {
      const id = `tool:${tool.name}`;
      if (!missing.some((candidate) => candidate.name === tool.name)) {
        add({ id, label: `Tool ${tool.name}`, status: "ok", detail: "On PATH" });
        continue;
      }
      if (!request.fix || recipeFor(tool) === null) {
        add({
          id,
          label: `Tool ${tool.name}`,
          status: "needed",
          detail: recipeFor(tool) === null ? "Missing, and no known way to install it" : "Missing",
          todo: recipeFor(tool) === null ? `Give an install command: ${tool.name}=<install command>` : "Save & prepare does this",
        });
        continue;
      }
      progress(`Installing ${tool.name}…`);
      const result = await installTool(box, tool, signal);
      add({
        id,
        label: `Tool ${tool.name}`,
        status: result.ok ? "done" : "needed",
        detail: result.ok ? `Installed (${recipeFor(tool)})` : `Install failed: ${result.output.slice(-300)}`,
        ...(result.ok ? {} : { todo: `Fix the install command: ${tool.name}=<install command>` }),
      });
    }
  }

  // 6. Keys the job reads, from Zipbox keys (values never pass through Zipper).
  const secrets = request.secrets ?? [];
  if (secrets.length > 0) {
    const { out } = await sh(box, secrets.map((name) => `[ -n "\${${name}:-}" ] || echo ${name}`).join("\n") + "\ntrue", { signal });
    const missing = out.split("\n").map((line) => line.trim()).filter((line) => secrets.includes(line));
    for (const name of secrets.filter((secret) => !missing.includes(secret))) {
      add({ id: `secret:${name}`, label: `Key ${name}`, status: "ok", detail: "Available on the box (Zipbox keys)" });
    }
    if (missing.length > 0) {
      let opened = false;
      if (request.requestSecrets) {
        const keysJson = JSON.stringify({ keys: missing.map((name) => ({ name, kind: "kv", rows: [{ left: name }] })) });
        const result = await sh(
          box,
          `f=$(mktemp); printf %s ${quote(keysJson)} > "$f"; zipbox keys request --from "$f"; rc=$?; rm -f "$f"; exit $rc`,
          { signal },
        );
        opened = result.code === 0;
        progress(opened ? "Opened a form for the missing keys in your Zipbox dashboard" : `Could not open the key form: ${result.out}`);
      }
      for (const name of missing) {
        add({
          id: `secret:${name}`,
          label: `Key ${name}`,
          status: "needed",
          detail: "Not set on the box",
          ...inUi(
            opened
              ? "Fill it in the key form that just opened in Zipbox, then Verify setup again"
              : `Add it in Zipbox (API keys), or run \`zipbox keys put ${name}\` on the box`,
          ),
        });
      }
    }
  }

  // 7. Refresh the daemon so new keys, tools and PATH reach agents.
  if (request.fix && connection) {
    try {
      // A restart interrupts running agents: only do it when none run.
      const agents = await paseoJson<CliAgent[]>(["ls"], { host: connection, timeoutMs: 45_000 }).catch(() => null);
      const running = agents?.filter((agent) => agent.status === "running" || agent.status === "initializing") ?? null;
      const canRestart = running !== null && running.length === 0;
      const env = await refreshDaemonEnv(box, { restart: canRestart, ...(signal ? { signal } : {}) });
      if (env.restarted) {
        progress("Restarted the Paseo daemon with the current environment; waiting for it to come back…");
        await waitForDaemon(connection, signal);
        add({ id: "daemon-refresh", label: "Daemon refresh", status: "done", detail: "Restarted the Paseo daemon so agents get the current keys, tools and PATH" });
      } else if (env.stale) {
        add({
          id: "daemon-refresh",
          label: "Daemon refresh",
          status: "warn",
          detail: `Deferred: ${running?.length ?? "some"} agent(s) running on this box. Agents get the new environment after the next restart`,
        });
      }
    } catch (error) {
      add({ id: "daemon-refresh", label: "Daemon refresh", status: "warn", detail: describeError(error) });
    }
  }

  // 8. The box daemon sees the harness as an available provider.
  if (request.providerId && connection && HARNESSES[request.providerId]) {
    try {
      type ProviderRow = { provider: string; status: string; enabled: string };
      let entry: ProviderRow | undefined;
      // Right after a daemon (re)start providers report "loading" for a while.
      for (let attempt = 0; attempt < 10; attempt++) {
        const providers = await paseoJson<ProviderRow[]>(["provider", "ls"], { host: connection, timeoutMs: 60_000 });
        entry = providers.find((provider) => provider.provider === request.providerId);
        if (entry?.status !== "loading") break;
        await sleep(3_000, signal);
      }
      const available = entry?.status === "available";
      add({
        id: "provider",
        label: "Paseo provider",
        status: available ? "ok" : "warn",
        detail: available
          ? `${request.providerId} is available on the box's Paseo daemon`
          : `${request.providerId} is ${entry ? `${entry.status} (${entry.enabled})` : "unknown"} on the box's Paseo daemon`,
      });
    } catch (error) {
      add({ id: "provider", label: "Paseo provider", status: "warn", detail: `Could not check: ${describeError(error)}` });
    }
  }

  return finish();
}

async function waitForDaemon(connection: string, signal?: AbortSignal) {
  await sleep(3_000, signal);
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      await paseoJson(["ls"], { host: connection, timeoutMs: 20_000 });
      return;
    } catch {
      await sleep(3_000, signal);
    }
  }
  throw new Error("The Paseo daemon did not come back within 2 minutes of its restart");
}
