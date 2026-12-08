// Automations: Prepare, runs, run tracking, the after-run pause and the
// scheduler.
//
// Paseo's own schedules live on one daemon and cannot fire on a paused box,
// so Zipper schedules profiles itself, in this plugin process on the local
// daemon host: wake the box, start the agent on the box's daemon, follow it to
// the end, notify, and pause the box again when the profile asks for it.
import { randomUUID } from "node:crypto";
import { CronExpressionParser } from "cron-parser";
import { z } from "zod";
import { boxOsUrl, DEFAULT_SUMMARY_PROMPT } from "../shared/constants";
import type { JobDto, PrepareInput, PreflightReport, Profile, ProfileTarget, RunRow } from "../shared/contracts";
import type { Boxes } from "./boxes";
import type { Events } from "./events";
import { HARNESSES } from "./harness";
import { buildPayload, type Notifier, type NotifyPayload } from "./notify";
import { paseo, paseoJson } from "./paseo-cli";
import { preflight, type PreflightResult } from "./preflight";
import { getProfile, listProfiles, saveProfile } from "./profile";
import type { Stores } from "./store";
import { parseToolSpec } from "./tools";
import { describeError } from "./zipbox";

// ---------------------------------------------------------------------------
// Jobs: long work the app follows (prepare, run, box setup)
// ---------------------------------------------------------------------------

export function createJobs(events: Events) {
  const jobs = new Map<string, JobDto>();
  return {
    get: (jobId: string) => jobs.get(jobId),
    start(kind: JobDto["kind"], title: string, work: (log: (text: string) => void, job: JobDto) => Promise<void>): string {
      const id = randomUUID().slice(0, 8);
      const job: JobDto = { id, kind, title, status: "running", progress: [], reports: [], ready: null, note: "", error: null };
      jobs.set(id, job);
      const log = (text: string) => {
        job.progress.push(text);
        events.emit("job", id);
      };
      void work(log, job)
        .then(() => {
          job.status = "done";
        })
        .catch((error: unknown) => {
          job.status = "failed";
          job.error = describeError(error);
          console.log(`zipper: ${title} failed: ${job.error}`);
        })
        .finally(() => {
          events.emit("job", id);
          setTimeout(() => jobs.delete(id), 30 * 60_000).unref?.();
        });
      return id;
    },
  };
}
export type Jobs = ReturnType<typeof createJobs>;

// ---------------------------------------------------------------------------
// Cron
// ---------------------------------------------------------------------------

export function nextRuns(cron: string, timezone: string, count: number, after = Date.now()): number[] {
  const expression = CronExpressionParser.parse(cron, { currentDate: after, tz: timezone });
  return expression.take(count).map((date) => date.getTime());
}

export function cronError(cron: string, timezone: string): string | null {
  try {
    nextRuns(cron, timezone, 1);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

const runSchema = z.object({
  id: z.string(),
  profile: z.string(),
  box: z.string(),
  boxId: z.string().nullable(),
  projectName: z.string(),
  repo: z.string(),
  agentId: z.string().nullable(),
  status: z.enum(["running", "summarizing", "finished", "failed", "skipped"]),
  /** Seen running at least once (an agent can report idle before its first turn starts). */
  seenRunning: z.boolean().default(false),
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
  message: z.string(),
  finalReply: z.string().nullable().default(null),
  /** Pause the box after this run, after a delay. */
  pauseAfter: z.boolean().default(false),
  pauseDelayMs: z.number().default(0),
  /** The pause is done, given up or not wanted. */
  settled: z.boolean().default(true),
});
type Run = z.infer<typeof runSchema>;
const runKey = (id: string) => `run/${id}`;
const schedKey = (name: string) => `sched/${name}`;
const KEEP_RUNS = 200;
const GIVE_UP_MS = 6 * 60 * 60_000;

interface TimelineItem {
  type: string;
  text?: string;
}

export function createAutomations(deps: { stores: Stores; boxes: Boxes; notifier: Notifier; events: Events; jobs: Jobs }) {
  const { stores, boxes, notifier, events, jobs } = deps;
  const { state } = stores;

  function runs(): Run[] {
    return state
      .list("run/")
      .map((key) => runSchema.safeParse(state.get(key)))
      .filter((parsed) => parsed.success)
      .map((parsed) => parsed.data!)
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  async function saveRun(run: Run) {
    await state.set(runKey(run.id), run);
    events.emit("runs");
  }

  async function pruneRuns() {
    for (const run of runs().slice(KEEP_RUNS)) await state.delete(runKey(run.id));
  }

  function toRow(run: Run): RunRow {
    return {
      id: run.id,
      profile: run.profile,
      box: run.box,
      projectName: run.projectName,
      agentId: run.agentId,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      message: run.message,
    };
  }

  async function paseoUrl(): Promise<string | null> {
    const { linkBaseUrl } = await boxes.settings();
    return linkBaseUrl.trim() || null;
  }

  function targetInfo(target: ProfileTarget, boxUrl: string | null): NotifyPayload["target"] {
    return { projectName: target.projectName, repo: target.repo, box: target.box, boxUrl };
  }

  // -------------------------------------------------------------------------
  // Prepare
  // -------------------------------------------------------------------------

  async function prepare(input: PrepareInput, log: (text: string) => void, job: JobDto) {
    const existing = getProfile(stores, input.name);
    const seen = new Set<string>();
    const targets = input.targets.filter((target) => {
      const key = `${target.repo}@${target.box}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const description = (input.description ?? "").trim();
    let profile: Profile = {
      name: input.name,
      ...(description ? { description } : {}),
      ...(input.tier ? { tier: input.tier } : {}),
      targets,
      providerId: input.providerId,
      ...(input.model?.trim() ? { model: input.model.trim() } : {}),
      ...(input.permissions ? { permissions: input.permissions } : {}),
      tools: input.tools.map(parseToolSpec),
      secrets: input.secrets.map((name) => name.trim()).filter(Boolean),
      ...(input.prompt?.trim() ? { prompt: input.prompt } : {}),
      ...((input.notify ?? existing?.notify ?? []).length ? { notify: input.notify ?? existing?.notify ?? [] } : {}),
      ...(input.summary
        ? { summary: { enabled: input.summary.enabled, ...(input.summary.prompt?.trim() ? { prompt: input.summary.prompt.trim() } : {}) } }
        : existing?.summary
          ? { summary: existing.summary }
          : {}),
      ...(existing?.schedule ? { schedule: existing.schedule } : {}),
      ...(existing?.lastRunAt ? { lastRunAt: existing.lastRunAt } : {}),
      updatedAt: Date.now(),
    };
    if (input.cron) {
      const timezone = input.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
      const problem = cronError(input.cron, timezone);
      if (problem) throw new Error(`The schedule "${input.cron}" is not valid: ${problem}`);
      if (!profile.prompt) throw new Error("A schedule needs a prompt for each run.");
    }
    if (!input.checkOnly) {
      // Secrets first, so hasToken/hasSecret flags match what is stored.
      for (const [channelId, value] of Object.entries(input.notifySecrets ?? {})) await notifier.setSecret(input.name, channelId, value);
      profile = await saveProfile(stores, profile);
      events.emit("profiles");
    }

    // Every target gets the full preflight.
    const reports: PreflightReport[] = [];
    for (const [index, target] of targets.entries()) {
      if (targets.length > 1) log(`— Target ${index + 1}/${targets.length}: ${target.projectName} on ${target.box}`);
      const result = await preflight(boxes, {
        target,
        tier: profile.tier,
        providerId: profile.providerId,
        permissions: profile.permissions,
        tools: profile.tools,
        secrets: profile.secrets,
        fix: !input.checkOnly,
        wake: input.checkOnly,
        allowCreate: input.createBox,
        requestSecrets: !input.checkOnly,
        onProgress: log,
      });
      if (input.checkOnly && result.woke) {
        // Verify setup only looked: put the box back the way it found it.
        const record = boxes.recordFor(target.box);
        if (record) {
          log(`Pausing ${target.box} again`);
          await boxes.pause(record).catch((error) => log(`Could not pause ${target.box}: ${describeError(error)}`));
        }
      }
      reports.push(publicReport(result));
      job.reports = [...reports];
    }
    const ready = reports.every((report) => report.ready);
    job.ready = ready;

    if (input.checkOnly) return;
    let note = "";
    if (input.cron === "" && profile.schedule) {
      const { schedule: _removed, ...rest } = profile;
      profile = await saveProfile(stores, rest);
      note = "Schedule removed.";
    } else if (input.cron) {
      const timezone = input.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
      profile = await saveProfile(stores, {
        ...profile,
        schedule: {
          cron: input.cron,
          timezone,
          enabled: ready,
          ...(ready ? {} : { pausedReason: "Prepare lists things to do first" }),
        },
      });
      await state.set(schedKey(profile.name), Date.now());
      note = ready
        ? `Scheduled (${input.cron}, ${timezone}). It is on.`
        : `Scheduled (${input.cron}, ${timezone}), but PAUSED until every target's list above is done. Run Prepare again to turn it on.`;
    } else if (profile.schedule && ready && !profile.schedule.enabled && profile.schedule.pausedReason) {
      profile = await saveProfile(stores, { ...profile, schedule: { cron: profile.schedule.cron, timezone: profile.schedule.timezone, enabled: true } });
      note = "The schedule is on.";
    }
    job.note = note;
    events.emit("profiles");
  }

  // -------------------------------------------------------------------------
  // Run a profile
  // -------------------------------------------------------------------------

  async function runProfile(name: string, log: (text: string) => void, job: JobDto | null) {
    const profile = getProfile(stores, name);
    if (profile === null) throw new Error(`No profile named ${name}.`);
    if (!profile.prompt) throw new Error(`Profile ${name} has no prompt.`);
    await saveProfile(stores, { ...profile, lastRunAt: Date.now() });
    events.emit("profiles");
    const spec = HARNESSES[profile.providerId];
    const mode = profile.permissions === "skip" ? (spec?.unattendedMode ?? null) : null;
    const provider = profile.model ? `${profile.providerId}/${profile.model}` : profile.providerId;
    let started = 0;

    for (const target of profile.targets) {
      log(`— ${target.projectName} on ${target.box}`);
      // For "restore": was the box off when this run found it?
      const before = await boxes.resolve(target.box).catch(() => null);
      const wasOff = before?.box?.status === "paused" || before?.box?.status === "stopping";
      const result = await preflight(boxes, {
        target,
        tier: profile.tier,
        providerId: profile.providerId,
        permissions: profile.permissions,
        tools: profile.tools,
        secrets: profile.secrets,
        fix: true,
        allowCreate: false,
        requestSecrets: false,
        onProgress: log,
      });
      if (job) job.reports = [...job.reports, publicReport(result)];
      const info = targetInfo(target, result.boxUrl);
      const runId = randomUUID().slice(0, 10);
      const startedAt = Date.now();
      if (!result.ready || result.connection === null || result.boxId === null) {
        const needs = result.steps
          .filter((step) => step.status === "needed")
          .map((step) => ({ label: step.label, todo: step.todo ?? step.detail, url: step.url ?? null }));
        const message = `The run did not start on ${target.box}: ${needs.length} thing(s) need you first.`;
        await notifier.send(profile, buildPayload("not_ready", profile, info, { message, needs, paseoUrl: await paseoUrl() }));
        await saveRun({
          ...baseRun(runId, profile.name, target, result.boxId, startedAt),
          status: "skipped",
          finishedAt: Date.now(),
          message,
        });
        log(message);
        continue;
      }
      const title = `${profile.name}${profile.targets.length > 1 ? ` · ${target.box}` : ""} (${new Date().toISOString().slice(0, 16).replace("T", " ")})`;
      const args = [
        "run",
        "--no-wait",
        "--cwd",
        result.checkout,
        "--provider",
        provider,
        "--title",
        title,
        "--label",
        `zipper.profile=${profile.name}`,
        ...(mode ? ["--mode", mode] : []),
      ];
      const created = await paseoJson<Record<string, unknown>>([...args, "--", profile.prompt], {
        host: result.connection,
        timeoutMs: 120_000,
      });
      const agentId = String(created.agentId ?? created.id ?? created.Id ?? (created.agent as { id?: string } | undefined)?.id ?? "");
      if (!agentId) throw new Error("Paseo did not return the new agent's id.");
      const pauseAfter = target.afterRun === "pause" || (target.afterRun === "restore" && wasOff);
      await saveRun({
        ...baseRun(runId, profile.name, target, result.boxId, startedAt),
        agentId,
        message: profile.prompt.slice(0, 500),
        pauseAfter,
        pauseDelayMs: (target.pauseDelayMinutes ?? 0) * 60_000,
        settled: !pauseAfter,
      });
      await notifier.send(
        profile,
        buildPayload("started", profile, info, {
          message: profile.prompt.slice(0, 500),
          agent: { id: agentId, title },
          startedAt,
          paseoUrl: await paseoUrl(),
        }),
      );
      started += 1;
      log(
        `Started agent ${agentId.slice(0, 8)} on ${target.box}.${pauseAfter ? ` The box pauses ${target.pauseDelayMinutes ? `${target.pauseDelayMinutes} min after` : "when"} the agent finishes.` : target.afterRun === "restore" ? " The box was already on, so it stays on." : ""}`,
      );
    }
    await pruneRuns();
    const summary = `${started} of ${profile.targets.length} target(s) started.`;
    log(summary);
    if (job) {
      job.note = summary;
      job.ready = started === profile.targets.length;
    }
  }

  function baseRun(id: string, profile: string, target: ProfileTarget, boxId: string | null, startedAt: number): Run {
    return {
      id,
      profile,
      box: target.box,
      boxId,
      projectName: target.projectName,
      repo: target.repo,
      agentId: null,
      status: "running",
      seenRunning: false,
      startedAt,
      finishedAt: null,
      message: "",
      finalReply: null,
      pauseAfter: false,
      pauseDelayMs: 0,
      settled: true,
    };
  }

  // -------------------------------------------------------------------------
  // Tracking: follow running agents to the end, notify, pause afterwards
  // -------------------------------------------------------------------------

  async function lastReply(connection: string, agentId: string): Promise<string> {
    const timeline = await paseoJson<{ items?: TimelineItem[] }>(["logs", agentId, "--tail", "40"], {
      host: connection,
      timeoutMs: 60_000,
    });
    const items = timeline.items ?? [];
    // The final reply: the assistant messages after the last non-assistant item.
    const tail: string[] = [];
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!;
      if (item.type === "assistant_message") tail.unshift(item.text ?? "");
      else if (item.type !== "reasoning" && tail.length > 0) break;
    }
    return tail.join("").trim().slice(0, 3000);
  }

  async function finishRun(run: Run, event: "finished" | "failed", texts: { finalReply: string; summary: string | null; error?: string }) {
    const done: Run = {
      ...run,
      status: event,
      finishedAt: run.finishedAt ?? Date.now(),
      finalReply: texts.finalReply || null,
      message:
        event === "failed"
          ? texts.error || "The run failed."
          : texts.summary || texts.finalReply || "The agent finished without a final message.",
    };
    await saveRun(done);
    const profile = getProfile(stores, run.profile);
    if (profile === null) return;
    await notifier.send(
      profile,
      buildPayload(event, profile, { projectName: run.projectName, repo: run.repo, box: run.box, boxUrl: run.boxId ? boxOsUrl(run.boxId) : null }, {
        message: done.message,
        finalReply: texts.finalReply || null,
        summary: texts.summary,
        agent: run.agentId ? { id: run.agentId, title: null } : null,
        startedAt: run.startedAt,
        finishedAt: done.finishedAt,
        paseoUrl: await paseoUrl(),
      }),
    );
  }

  async function track(run: Run) {
    if (run.agentId === null || run.boxId === null) return;
    const connection = boxes.connection(run.boxId);
    if (connection === null) {
      await finishRun(run, "failed", { finalReply: "", summary: null, error: "The box is no longer a Paseo host." });
      return;
    }
    let status: string;
    try {
      const agent = await paseoJson<{ Status?: string; status?: string }>(["inspect", run.agentId], { host: connection, timeoutMs: 45_000 });
      status = String(agent.Status ?? agent.status ?? "unknown");
    } catch (error) {
      // The box may be busy restarting; give up only after a long silence.
      if (Date.now() - run.startedAt > 12 * 60 * 60_000) {
        await finishRun(run, "failed", { finalReply: "", summary: null, error: `Lost track of the agent: ${describeError(error)}` });
      }
      return;
    }
    if (status === "running" || status === "initializing") {
      if (!run.seenRunning) await saveRun({ ...run, seenRunning: true });
      return;
    }
    if (status === "error" || status === "closed") {
      if (run.status === "summarizing") {
        // The run itself finished; only the summary failed.
        await finishRun(run, "finished", { finalReply: run.finalReply ?? "", summary: null });
      } else {
        await finishRun(run, "failed", { finalReply: "", summary: null, error: `The agent ended with status ${status}.` });
      }
      return;
    }
    if (status !== "idle") return;
    // An agent can report idle for a moment before its first turn starts.
    if (!run.seenRunning && Date.now() - run.startedAt < 60_000) return;
    const text = await lastReply(connection, run.agentId).catch(() => "");
    if (run.status === "summarizing") {
      await finishRun(run, "finished", { finalReply: run.finalReply ?? "", summary: text || null });
      return;
    }
    const profile = getProfile(stores, run.profile);
    const wantsSummary =
      profile?.summary?.enabled === true &&
      (profile.notify ?? []).some((channel) => channel.events.includes("finished"));
    if (wantsSummary) {
      try {
        // Ask the same agent, which has the whole run in context, for a catch-up.
        await paseo(["send", run.agentId, "--no-wait", "--behavior", "queue", "--prompt", profile?.summary?.prompt?.trim() || DEFAULT_SUMMARY_PROMPT], {
          host: connection,
          timeoutMs: 60_000,
        });
        await saveRun({ ...run, status: "summarizing", seenRunning: false, finalReply: text, finishedAt: Date.now(), startedAt: run.startedAt });
        return;
      } catch (error) {
        console.log(`zipper: could not ask ${run.agentId} for a summary: ${describeError(error)}`);
      }
    }
    await finishRun(run, "finished", { finalReply: text, summary: null });
  }

  /** Pause a box after its runs, once nothing else uses it. */
  async function settle(run: Run) {
    if (run.settled || run.boxId === null || run.finishedAt === null) return;
    if (Date.now() < run.finishedAt + run.pauseDelayMs) return;
    const markSettled = () => saveRun({ ...run, settled: true });
    // Another run on the same box still running or summarizing keeps it on.
    if (runs().some((other) => other.boxId === run.boxId && (other.status === "running" || other.status === "summarizing"))) return;
    const record = boxes.recordFor(run.boxId);
    if (record === null) return markSettled();
    const zb = await boxes.client();
    const box = await zb.sandboxes.get(run.boxId).catch(() => null);
    if (box === null || box.status !== "running") return markSettled();
    const overdue = Date.now() - run.finishedAt - run.pauseDelayMs > GIVE_UP_MS;
    const agents = await boxes.agentsOn(run.boxId);
    if (agents === null || agents.some((agent) => agent.status === "running" || agent.status === "initializing")) {
      if (overdue) {
        console.log(`zipper: after-run pause of ${run.box} given up: the box stayed busy`);
        await markSettled();
      }
      return;
    }
    const outside = await boxes.outsideWork(run.boxId);
    if (outside.length > 0) {
      if (overdue) {
        console.log(`zipper: after-run pause of ${run.box} given up: agents outside Paseo kept running (${outside.join(", ")})`);
        await markSettled();
      }
      return;
    }
    await boxes.pause(record);
    console.log(`zipper: paused ${run.box} after profile ${run.profile} finished`);
    // Every finished run on this box that waited for a pause is now settled.
    for (const other of runs()) {
      if (other.boxId === run.boxId && !other.settled && other.finishedAt !== null) await saveRun({ ...other, settled: true });
    }
    const profile = getProfile(stores, run.profile);
    if (profile) {
      await notifier.send(
        profile,
        buildPayload("paused", profile, { projectName: run.projectName, repo: run.repo, box: run.box, boxUrl: boxOsUrl(run.boxId) }, {
          message: `${run.box} was paused after the run. Zipper wakes it for the next run; wake it on the Zipper screen to use it before then.`,
          paseoUrl: await paseoUrl(),
        }),
      );
    }
  }

  let tracking = false;
  async function trackSweep() {
    if (tracking) return;
    tracking = true;
    try {
      for (const run of runs()) {
        try {
          if (run.status === "running" || run.status === "summarizing") await track(run);
          else if (!run.settled) await settle(run);
        } catch (error) {
          console.log(`zipper: tracking run ${run.id} failed: ${describeError(error)}`);
        }
      }
    } finally {
      tracking = false;
    }
  }

  // -------------------------------------------------------------------------
  // Scheduler
  // -------------------------------------------------------------------------

  async function schedulerTick() {
    const now = Date.now();
    for (const profile of listProfiles(stores)) {
      const schedule = profile.schedule;
      if (!schedule?.enabled) continue;
      const last = state.get<number>(schedKey(profile.name));
      if (last === undefined) {
        await state.set(schedKey(profile.name), now);
        continue;
      }
      let due: number | undefined;
      try {
        due = nextRuns(schedule.cron, schedule.timezone, 1, last)[0];
      } catch (error) {
        console.log(`zipper: schedule of ${profile.name} is invalid: ${describeError(error)}`);
        continue;
      }
      if (due === undefined || due > now) continue;
      // Fire once, even when several runs were missed (daemon down, sleep).
      await state.set(schedKey(profile.name), now);
      console.log(`zipper: scheduled run of ${profile.name}`);
      jobs.start("run", `Scheduled run of ${profile.name}`, (log, job) => runProfile(profile.name, log, job));
    }
  }

  async function setScheduleEnabled(name: string, enabled: boolean): Promise<string> {
    const profile = getProfile(stores, name);
    if (profile === null) throw new Error(`No profile named ${name}.`);
    if (!profile.schedule) throw new Error(`${name} has no schedule. Add one in the profile editor.`);
    await saveProfile(stores, { ...profile, schedule: { cron: profile.schedule.cron, timezone: profile.schedule.timezone, enabled } });
    if (enabled) await state.set(schedKey(name), Date.now());
    events.emit("profiles");
    return enabled ? `The schedule of ${name} is on.` : `The schedule of ${name} is paused.`;
  }

  /** Boxes with a run in progress: the idle sweep leaves them alone. */
  function pinned(boxId: string): boolean {
    return runs().some((run) => run.boxId === boxId && (run.status === "running" || run.status === "summarizing"));
  }

  return {
    prepare,
    runProfile,
    trackSweep,
    schedulerTick,
    setScheduleEnabled,
    pinned,
    listRuns: (profile?: string) => runs().filter((run) => !profile || run.profile === profile).slice(0, 100).map(toRow),
  };
}
export type Automations = ReturnType<typeof createAutomations>;

/** The report the app sees: no connection URI. */
function publicReport(result: PreflightResult): PreflightReport {
  return { ready: result.ready, box: result.box, boxId: result.boxId, boxUrl: result.boxUrl, steps: result.steps };
}
