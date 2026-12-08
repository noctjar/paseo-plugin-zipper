// Zipper (paseo-plugin-zipper): run Paseo agents and scheduled automations on
// Zipbox VMs.
//
// - Boxes become Paseo hosts: Zipper installs the Paseo daemon on a box and
//   adds the box's relay connection to this daemon's hosts.
// - Idle boxes pause after a time you set; their hosts are disabled meanwhile.
// - Automation profiles run on a schedule Zipper keeps itself, wake their
//   boxes, follow the agents to the end, notify, and pause the boxes again.
// - Agents on this daemon get zipper_* tools to list, wake and pause boxes
//   and to run profiles.
import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { execCommand } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  boxActionRpc,
  boxCreateRpc,
  boxesListRpc,
  cronPreviewRpc,
  eventsSubscription,
  jobRpc,
  modelsListRpc,
  notifyTestRpc,
  prepareStartRpc,
  profileDeleteRpc,
  profileDuplicateRpc,
  profileRunRpc,
  profileScheduleRpc,
  profilesListRpc,
  projectsListRpc,
  runsListRpc,
  setApiKeyRpc,
  statusRpc,
} from "./shared/contracts";
import { zipperSettings } from "./shared/settings";
import { createAutomations, createJobs, cronError, nextRuns } from "./server/automations";
import { createBoxes } from "./server/boxes";
import { createEvents } from "./server/events";
import { buildPayload, createNotifier } from "./server/notify";
import { localPaseoVersion, paseoJson } from "./server/paseo-cli";
import { deleteProfile, duplicateProfile, getProfile, listProfiles } from "./server/profile";
import { openStores } from "./server/store";
import { describeError } from "./server/zipbox";

export default function contribute(server: PluginServerContext) {
  const stores = openStores();
  const events = createEvents();
  const settings = server.registerSettings(zipperSettings);
  const boxes = createBoxes(stores, settings, events);
  const notifier = createNotifier(stores, server.notifications);
  const jobs = createJobs(events);
  const automations = createAutomations({ stores, boxes, notifier, events, jobs });

  let statusCache: { key: string; at: number; error: string | null } | null = null;
  async function checkKey(): Promise<string | null> {
    const key = boxes.apiKey() ?? "";
    if (statusCache && statusCache.key === key && Date.now() - statusCache.at < 5 * 60_000) return statusCache.error;
    let error: string | null = null;
    try {
      await (await boxes.client()).account.whoami();
    } catch (caught) {
      error = describeError(caught);
    }
    statusCache = { key, at: Date.now(), error };
    return error;
  }

  // -------------------------------------------------------------------------
  // RPC
  // -------------------------------------------------------------------------

  server.handle(statusRpc, async () => {
    const configured = boxes.apiKey() !== undefined;
    return { configured, error: configured ? await checkKey() : null, paseoVersion: await localPaseoVersion() };
  });

  server.handle(setApiKeyRpc, async ({ apiKey }) => {
    await boxes.setApiKey(apiKey);
    statusCache = null;
    const configured = boxes.apiKey() !== undefined;
    return { configured, error: configured ? await checkKey() : null };
  });

  server.handle(boxesListRpc, async () => ({ boxes: await boxes.listBoxes() }));

  server.handle(boxActionRpc, async ({ target, action }) => {
    if (action === "wake" || action === "resume" || action === "restart") {
      const jobId = jobs.start("box", `${action[0]!.toUpperCase()}${action.slice(1)} ${target}`, async (log, job) => {
        job.note = await boxes.act(target, action, log);
      });
      return { message: `${action === "restart" ? "Restarting" : "Waking"} ${target}…`, jobId };
    }
    try {
      return { message: await boxes.act(target, action, () => undefined), jobId: null };
    } catch (error) {
      throw new Error(describeError(error));
    }
  });

  server.handle(boxCreateRpc, async ({ box, tier, allowCreate }) => {
    const jobId = jobs.start("box", box ? `Add ${box}` : "Create a box", async (log, job) => {
      const record = await boxes.attach({ box, tier, allowCreate }, log);
      job.note = `${record.boxName} is a Paseo host.`;
      job.ready = true;
    });
    return { jobId };
  });

  server.handle(jobRpc, async ({ jobId }) => {
    const job = jobs.get(jobId);
    if (job === undefined) throw new Error("This job is no longer available.");
    return job;
  });

  server.handle(projectsListRpc, async (_input, { paseo }) => {
    const { projects: list } = await paseo.projects.list();
    const projects = await Promise.all(
      list
        .filter((project) => project.projectKind === "git")
        .map(async (project) => {
          const rootPath = project.projectRootPath;
          const remote = await execCommand("git", ["-C", rootPath, "remote", "get-url", "origin"], { timeout: 10_000 })
            .then(({ stdout }) => stdout.trim() || null)
            .catch(() => null);
          return { name: project.projectCustomName || project.projectDisplayName, rootPath, remote };
        }),
    );
    return { projects: projects.sort((a, b) => a.name.localeCompare(b.name)) };
  });

  server.handle(profilesListRpc, async () => ({
    profiles: listProfiles(stores).map((profile) => {
      let next: number[] = [];
      if (profile.schedule?.enabled) {
        try {
          next = nextRuns(profile.schedule.cron, profile.schedule.timezone, 3);
        } catch {
          next = [];
        }
      }
      return { ...profile, notify: withSecretFlags(profile.name, profile.notify), nextRuns: next };
    }),
  }));

  /** hasToken / hasSecret reflect what is stored, whatever the profile says. */
  function withSecretFlags(profile: string, channels: ReturnType<typeof listProfiles>[number]["notify"]) {
    return channels?.map((channel) =>
      channel.kind === "ntfy"
        ? { ...channel, hasToken: notifier.secretFor(profile, channel.id) !== null }
        : channel.kind === "webhook"
          ? { ...channel, hasSecret: notifier.secretFor(profile, channel.id) !== null }
          : channel,
    );
  }

  server.handle(profileDuplicateRpc, async ({ name, newName }) => {
    const source = getProfile(stores, name);
    if (source === null) throw new Error(`No profile named ${name}.`);
    const profile = await duplicateProfile(stores, source, newName);
    events.emit("profiles");
    return { profile };
  });

  server.handle(profileDeleteRpc, async ({ name }) => {
    if (getProfile(stores, name) === null) return { deleted: false };
    await deleteProfile(stores, name);
    events.emit("profiles");
    return { deleted: true };
  });

  server.handle(profileScheduleRpc, async ({ name, enabled }) => ({ message: await automations.setScheduleEnabled(name, enabled) }));

  server.handle(profileRunRpc, async ({ name }) => {
    if (getProfile(stores, name) === null) throw new Error(`No profile named ${name}.`);
    return { jobId: jobs.start("run", `Run ${name}`, (log, job) => automations.runProfile(name, log, job)) };
  });

  server.handle(runsListRpc, async ({ profile }) => ({ runs: automations.listRuns(profile) }));

  server.handle(prepareStartRpc, async (input) => ({
    jobId: jobs.start("prepare", `${input.checkOnly ? "Verify setup of" : "Save & prepare"} ${input.name}`, (log, job) =>
      automations.prepare(input, log, job),
    ),
  }));

  server.handle(modelsListRpc, async ({ providerId, box }) => {
    const record = box ? boxes.recordFor(box) : null;
    const host = record ? boxes.connection(record.boxId) : null;
    try {
      const models = await paseoJson<{ id?: string; model?: string; label?: string; name?: string; isDefault?: boolean; default?: boolean }[]>(
        ["provider", "models", providerId],
        { host, timeoutMs: 60_000 },
      );
      const list = (Array.isArray(models) ? models : [])
        .map((model) => ({
          id: String(model.id ?? model.model ?? ""),
          label: String(model.label ?? model.name ?? model.id ?? model.model ?? ""),
          isDefault: model.isDefault === true || model.default === true,
        }))
        .filter((model) => model.id);
      return {
        models: list,
        note:
          list.length === 0 ? "This harness does not list its models; type one in, or leave it empty for its default." : null,
      };
    } catch (error) {
      return { models: [], note: `Could not list models (${describeError(error)}); type one in.` };
    }
  });

  server.handle(notifyTestRpc, async ({ profile: profileName, channel, secret }) => {
    const saved = getProfile(stores, profileName);
    const profile = saved ?? { name: profileName, description: undefined, schedule: undefined };
    const first = saved?.targets[0];
    const payload = buildPayload(
      "finished",
      profile,
      { projectName: first?.projectName ?? "example", repo: first?.repo ?? "", box: first?.box ?? "example-box", boxUrl: null },
      {
        message: "This is a test notification from Zipper in Paseo. Real ones carry the agent's final reply.",
        agent: { id: "example", title: "Test" },
        startedAt: Date.now() - 42_000,
        finishedAt: Date.now(),
        test: true,
      },
    );
    try {
      await notifier.sendOne(profileName, channel, payload, secret || undefined);
      return { ok: true, message: "Sent. Check that it arrived." };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  });

  server.handle(cronPreviewRpc, async ({ cron, timezone }) => {
    const error = cronError(cron, timezone);
    return { next: error ? [] : nextRuns(cron, timezone, 5), error };
  });

  server.handle(eventsSubscription, async (_input, { push, signal }) => {
    const off = events.on((event) => void push(event).catch(() => undefined));
    signal.addEventListener("abort", () => off(), { once: true });
  });

  // -------------------------------------------------------------------------
  // Agent tools for agents on this daemon
  // -------------------------------------------------------------------------

  const tools = [
    defineAgentTool({
      name: "zipper_boxes",
      title: "List Zipbox boxes",
      description: "List the user's Zipbox boxes with status, tier and whether each is a Paseo host (and its host status).",
      input: z.object({}),
      async execute() {
        const rows = await boxes.listBoxes();
        return { text: JSON.stringify(rows, null, 2), structuredContent: { boxes: rows } };
      },
    }),
    defineAgentTool({
      name: "zipper_box_action",
      title: "Wake, pause or restart a Zipbox box",
      description:
        "Wake (resume and reconnect), pause or restart a Zipbox box that is a Paseo host. Waking can take a few minutes. Deleting is not available to agents.",
      input: z.object({ box: z.string().min(1), action: z.enum(["wake", "pause", "restart"]) }),
      async execute({ box, action }) {
        try {
          return { text: await boxes.act(box, action, () => undefined) };
        } catch (error) {
          return { text: describeError(error), isError: true };
        }
      },
    }),
    defineAgentTool({
      name: "zipper_add_box",
      title: "Add an existing Zipbox box to Paseo",
      description:
        "Adopt an EXISTING Zipbox box as a Paseo host: resume it, install the Paseo daemon on it and add it to this daemon's hosts. Never creates a box (creating one uses a Zipbox box name permanently; the user does that on the Zipper screen). Takes a few minutes.",
      input: z.object({ box: z.string().min(1) }),
      async execute({ box }) {
        const lines: string[] = [];
        try {
          const record = await boxes.attach({ box, allowCreate: false }, (text) => lines.push(text));
          return { text: `${lines.join("\n")}\n${record.boxName} is a Paseo host.`.trim() };
        } catch (error) {
          return { text: `${lines.join("\n")}\n${describeError(error)}`.trim(), isError: true };
        }
      },
    }),
    defineAgentTool({
      name: "zipper_profiles",
      title: "List Zipper automation profiles",
      description: "List Zipper automation profiles: targets, harness, schedule, last run, and recent runs.",
      input: z.object({}),
      async execute() {
        const profiles = listProfiles(stores).map((profile) => ({
          name: profile.name,
          description: profile.description ?? null,
          targets: profile.targets.map((target) => `${target.projectName} on ${target.box}`),
          harness: profile.model ? `${profile.providerId}/${profile.model}` : profile.providerId,
          schedule: profile.schedule ?? null,
          lastRunAt: profile.lastRunAt ? new Date(profile.lastRunAt).toISOString() : null,
        }));
        return { text: JSON.stringify({ profiles, runs: automations.listRuns().slice(0, 20) }, null, 2) };
      },
    }),
    defineAgentTool({
      name: "zipper_run_profile",
      title: "Run a Zipper automation profile now",
      description:
        "Start a Zipper automation profile now on all its targets: wakes the boxes, checks them, and starts the profile's agent on each. Returns when the agents have started, not when they finish.",
      input: z.object({ profile: z.string().min(1) }),
      async execute({ profile }) {
        const lines: string[] = [];
        try {
          await automations.runProfile(profile, (text) => lines.push(text), null);
          return { text: lines.join("\n") };
        } catch (error) {
          return { text: `${lines.join("\n")}\n${describeError(error)}`.trim(), isError: true };
        }
      },
    }),
  ];

  const removeHook = server.addHook("agent.open.before", async ({ request }) => {
    if (request.background) return;
    return { ...request, tools: [...request.tools, ...tools] };
  });

  // -------------------------------------------------------------------------
  // Timers
  // -------------------------------------------------------------------------

  const timers: NodeJS.Timeout[] = [];
  const every = (ms: number, name: string, work: () => Promise<void>) => {
    let running = false;
    timers.push(
      setInterval(() => {
        if (running) return;
        running = true;
        void work()
          .catch((error) => console.log(`zipper: ${name} failed: ${describeError(error)}`))
          .finally(() => {
            running = false;
          });
      }, ms),
    );
  };
  every(30_000, "scheduler", () => automations.schedulerTick());
  every(30_000, "run tracking", () => automations.trackSweep());
  every(60_000, "idle sweep", () => boxes.sweep((boxId) => automations.pinned(boxId)));

  if (boxes.apiKey() === undefined) {
    console.log("zipper: add your Zipbox API key in Settings → Zipper");
  }
  console.log(`zipper: started (${randomUUID().slice(0, 6)})`);

  return () => {
    for (const timer of timers) clearInterval(timer);
    removeHook();
  };
}
