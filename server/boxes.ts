// Boxes as Paseo hosts: create or adopt a Zipbox box, install the Paseo
// daemon on it, register it as a host of the local daemon, and pause, wake,
// restart or delete it. Also the idle sweep that pauses boxes nobody uses.
import { randomUUID } from "node:crypto";
import type { PluginSettings } from "@getpaseo/plugin/server";
import type { Sandbox, Zipbox } from "@zipbox/sdk";
import { z } from "zod";
import { boxOsUrl, type Tier } from "../shared/constants";
import type { BoxRow } from "../shared/contracts";
import type { zipperSettings, ZipperSettings } from "../shared/settings";
import { installDaemon, daemonRunning, outsideAgentProcesses } from "./daemon";
import type { Events } from "./events";
import { localPaseoVersion, paseo, paseoJson, type CliAgent } from "./paseo-cli";
import type { Stores } from "./store";
import {
  createClient,
  defaultBoxName,
  describeError,
  ensureRunning,
  findBoxByName,
  getBoxOrNull,
  isZipboxError,
  sleep,
} from "./zipbox";

const recordSchema = z.object({
  boxId: z.string(),
  boxName: z.string(),
  /** The box existed before Zipper attached it; Zipper never deletes it on its own. */
  adopted: z.boolean(),
  registrationId: z.string().nullable(),
  paseoVersion: z.string().nullable(),
  createdAt: z.number(),
});
export type BoxRecord = z.infer<typeof recordSchema>;

/** A host as `paseo host ls --json` reports it. */
interface HostEntry {
  registrationId: string;
  serverId: string | null;
  label: string | null;
  enabled: boolean;
  status: string;
  metadata?: Record<string, string>;
}

const recordKey = (boxId: string) => `box/${boxId}`;
const connKey = (boxId: string) => `conn/${boxId}`;
const activityKey = (boxId: string) => `activity/${boxId}`;
const API_KEY = "apiKey";

export type BoxAction = "pause" | "resume" | "restart" | "wake" | "delete" | "unregister";
type Log = (text: string) => void;

export function createBoxes(stores: Stores, settingsHandle: PluginSettings<typeof zipperSettings.schema>, events: Events) {
  const { state, secrets } = stores;
  let cachedClient: { key: string; client: Zipbox } | null = null;
  const busy = new Map<string, string>();
  const wakes = new Map<string, Promise<void>>();

  async function settings(): Promise<ZipperSettings> {
    const current = await settingsHandle.read();
    if (current.status === "ready") return current.values;
    return zipperSettingsDefaults();
  }

  function apiKey(): string | undefined {
    const value = secrets.get<string>(API_KEY);
    return typeof value === "string" && value ? value : undefined;
  }

  async function setApiKey(value: string | null) {
    if (value === null || value.trim() === "") await secrets.delete(API_KEY);
    else await secrets.set(API_KEY, value.trim());
    cachedClient = null;
    events.emit("boxes");
  }

  async function client(): Promise<Zipbox> {
    const { apiUrl } = await settings();
    const key = `${apiKey() ?? ""}\n${apiUrl}`;
    if (cachedClient?.key !== key) cachedClient = { key, client: createClient(apiKey(), apiUrl || undefined) };
    return cachedClient.client;
  }

  function records(): BoxRecord[] {
    return state
      .list("box/")
      .map((key) => recordSchema.safeParse(state.get(key)))
      .filter((parsed) => parsed.success)
      .map((parsed) => parsed.data!);
  }

  function recordFor(target: string): BoxRecord | null {
    return (
      records().find(
        (record) => record.boxId === target || record.boxName === target || record.registrationId === target,
      ) ?? null
    );
  }

  /** The relay URI of a registered box's daemon (a credential). */
  function connection(boxId: string): string | null {
    const value = secrets.get<string>(connKey(boxId));
    return typeof value === "string" && value ? value : null;
  }

  async function hosts(): Promise<HostEntry[]> {
    try {
      const raw = await paseoJson<unknown>(["host", "ls"], { timeoutMs: 20_000 });
      const list = Array.isArray(raw) ? raw : ((raw as { hosts?: unknown[] })?.hosts ?? []);
      return list as HostEntry[];
    } catch {
      return [];
    }
  }

  async function bumpActivity(boxId: string) {
    await state.set(activityKey(boxId), Date.now());
  }

  // -------------------------------------------------------------------------
  // Listing and lookup
  // -------------------------------------------------------------------------

  /**
   * Keep each host in step with its box, whoever started or stopped the box (Zipper, the
   * Zipbox dashboard, Zipbox itself): a running box gets its host enabled, a paused one
   * disabled so Paseo stops retrying it. Boxes Zipper is waking are left to the wake.
   */
  async function reconcileHosts(
    boxes: { id: string; status: string | null }[],
    hostList: HostEntry[],
  ): Promise<boolean> {
    let changed = false;
    for (const record of records()) {
      if (!record.registrationId || wakes.has(record.boxId) || busy.has(record.boxId)) continue;
      const box = boxes.find((item) => item.id === record.boxId);
      const host = hostList.find((item) => item.registrationId === record.registrationId);
      if (!box || !host) continue;
      const running = box.status === "running";
      const paused = box.status === "paused";
      if (running && !host.enabled) {
        console.log(`zipper: ${record.boxName} is running; enabling its Paseo host`);
        await paseo(["host", "enable", record.registrationId], { timeoutMs: 30_000 }).catch(() => undefined);
        await bumpActivity(record.boxId);
        changed = true;
      } else if (paused && host.enabled) {
        console.log(`zipper: ${record.boxName} is paused; disabling its Paseo host`);
        await paseo(["host", "disable", record.registrationId], { timeoutMs: 30_000 }).catch(() => undefined);
        changed = true;
      }
    }
    return changed;
  }

  async function listBoxes(signal?: AbortSignal): Promise<BoxRow[]> {
    const zb = await client();
    let [boxes, hostList] = await Promise.all([zb.sandboxes.list({ signal }), hosts()]);
    if (await reconcileHosts(boxes, hostList)) hostList = await hosts();
    const byBoxId = new Map(records().map((record) => [record.boxId, record]));
    return boxes
      .filter((box) => box.status !== "destroyed" && box.status !== "deleting")
      .map((box) => {
        const record = byBoxId.get(box.id);
        const host = record?.registrationId ? hostList.find((entry) => entry.registrationId === record.registrationId) : undefined;
        return {
          id: box.id,
          name: box.name ?? null,
          status: box.status,
          phase: box.phase ?? null,
          tier: box.tier ?? null,
          cpuPct: box.cpuPct ?? null,
          memPct: box.memPct ?? null,
          diskPct: box.diskPct ?? null,
          domain: box.domain ?? null,
          url: boxOsUrl(box.id),
          host:
            record && record.registrationId
              ? {
                  registrationId: record.registrationId,
                  serverId: host?.serverId ?? null,
                  label: host?.label ?? `${record.boxName} (Zipbox)`,
                  status: host?.status ?? "missing",
                  enabled: host?.enabled ?? false,
                  adopted: record.adopted,
                }
              : null,
          busy: busy.get(box.id) ?? (box.name ? (busy.get(box.name) ?? null) : null),
        };
      })
      .sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id));
  }

  /** A box by name or id, plus Zipper's record of it when it is a Paseo host. */
  async function resolve(target: string, signal?: AbortSignal) {
    const zb = await client();
    const record = recordFor(target);
    const boxes = await zb.sandboxes.list({ signal });
    const box =
      boxes.find(
        (candidate) =>
          candidate.status !== "destroyed" &&
          candidate.status !== "deleting" &&
          (candidate.id === target || candidate.name === target || candidate.id === record?.boxId),
      ) ?? null;
    if (box === null && record === null) {
      throw new Error(`No Zipbox box matches "${target}". The Zipper screen lists your boxes.`);
    }
    return { box, record };
  }

  // -------------------------------------------------------------------------
  // Attach: create or adopt a box and make it a Paseo host
  // -------------------------------------------------------------------------

  async function withBusy<T>(key: string, label: string, work: () => Promise<T>): Promise<T> {
    busy.set(key, label);
    events.emit("boxes");
    try {
      return await work();
    } finally {
      busy.delete(key);
      events.emit("boxes");
    }
  }

  /**
   * Make a box a Paseo host. Creates it only with `allowCreate`: every box
   * name counts toward the Zipbox account limit, even after a delete.
   */
  async function attach(
    args: { box?: string | undefined; tier?: Tier | undefined; allowCreate: boolean },
    log: Log,
    signal?: AbortSignal,
  ): Promise<BoxRecord> {
    const zb = await client();
    const current = await settings();
    const name = args.box ?? defaultBoxName(current.namePrefix, randomUUID());
    return withBusy(name, "Setting up", async () => {
      const existing = await findBoxByName(zb, name, signal);
      if (existing === null && !args.allowCreate) {
        throw new Error(
          `${name} does not exist on Zipbox. Creating it uses one of your Zipbox box names (they stay used even after a delete); allow creating a box to go ahead.`,
        );
      }
      const tier = args.tier ?? current.defaultTier;
      log(existing ? `Starting existing box ${name}` : `Creating box ${name} (${tier})`);
      // getOrCreate resumes a paused box and waits until it is ready.
      const box = await zb.sandboxes.getOrCreate(name, { tier, signal });
      log(`Box ${name} is ready`);
      const prior = recordFor(box.id);
      const record: BoxRecord = {
        boxId: box.id,
        boxName: name,
        adopted: prior?.adopted ?? existing !== null,
        registrationId: prior?.registrationId ?? null,
        paseoVersion: prior?.paseoVersion ?? null,
        createdAt: prior?.createdAt ?? Date.now(),
      };
      // Record intent before installing, so a failed setup can be found and retried.
      await state.set(recordKey(box.id), record);
      return register(box, record, log, signal);
    });
  }

  /** Install the daemon on a running box and add (or update) its Paseo host. */
  async function register(box: Sandbox, record: BoxRecord, log: Log, signal?: AbortSignal): Promise<BoxRecord> {
    const version = await localPaseoVersion();
    if (!version) throw new Error("Could not read the local Paseo version (is the paseo CLI on this machine's PATH?).");
    const { connectionUri } = await installDaemon(box, version, log, signal);
    await secrets.set(connKey(box.id), connectionUri);
    const label = `${record.boxName} (Zipbox)`;
    const known = record.registrationId ? (await hosts()).find((host) => host.registrationId === record.registrationId) : undefined;
    let registrationId = known?.registrationId ?? null;
    if (registrationId) {
      log("Updating the Paseo host");
      await paseo(["host", "update", registrationId, "--connection", connectionUri, "--replace-identity"], { timeoutMs: 60_000 });
      if (!known!.enabled) await paseo(["host", "enable", registrationId], { timeoutMs: 30_000 });
    } else {
      log("Adding the box as a Paseo host");
      const added = await paseoJson<{ registrationId?: string }>(
        ["host", "add", connectionUri, "--label", label, "--meta", `zipper.boxId=${box.id}`, "--meta", `zipper.box=${record.boxName}`],
        { timeoutMs: 60_000 },
      );
      registrationId = added.registrationId ?? null;
      if (!registrationId) {
        registrationId = (await hosts()).find((host) => host.metadata?.["zipper.boxId"] === box.id)?.registrationId ?? null;
      }
      if (!registrationId) throw new Error("Paseo did not return a registration for the box host.");
    }
    const next = { ...record, registrationId, paseoVersion: version };
    await state.set(recordKey(box.id), next);
    await bumpActivity(box.id);
    await waitOnline(registrationId, signal).catch((error) => log(`The host is registered, but not online yet: ${describeError(error)}`));
    log(`${record.boxName} is a Paseo host`);
    return next;
  }

  async function waitOnline(registrationId: string, signal?: AbortSignal) {
    const deadline = Date.now() + 2 * 60_000;
    let last = "unknown";
    while (Date.now() < deadline) {
      const host = (await hosts()).find((entry) => entry.registrationId === registrationId);
      last = host?.status ?? "missing";
      if (last === "online") return;
      await sleep(3_000, signal);
    }
    throw new Error(`host status is ${last}`);
  }

  // -------------------------------------------------------------------------
  // Wake, pause and the other actions
  // -------------------------------------------------------------------------

  /** Make sure the box runs, its daemon runs and its host is enabled and online. */
  async function wake(target: string, log: Log = () => undefined, signal?: AbortSignal): Promise<BoxRecord> {
    const record = recordFor(target);
    if (record === null) throw new Error(`${target} is not a Paseo host yet. Add it on the Zipper screen first.`);
    const running = wakes.get(record.boxId);
    if (running) {
      await running;
      return recordFor(record.boxId) ?? record;
    }
    const pending = withBusy(record.boxId, "Waking", async () => {
      const zb = await client();
      let box = await getBoxOrNull(zb, record.boxId, signal);
      let current = record;
      if (box === null) {
        const { recreateMissing, defaultTier } = await settings();
        if (!recreateMissing) {
          throw new Error(
            `Box ${record.boxName} no longer exists on Zipbox. Unregister it, or turn on "Recreate a box that was deleted outside Paseo".`,
          );
        }
        const name = `${record.boxName.slice(0, 54)}-${randomUUID().slice(0, 6)}`;
        log(`Box ${record.boxName} is gone; creating ${name}`);
        box = await zb.sandboxes.getOrCreate(name, { tier: defaultTier, signal });
        await state.delete(recordKey(record.boxId));
        await secrets.delete(connKey(record.boxId));
        current = { ...record, boxId: box.id, boxName: name, adopted: false };
        await state.set(recordKey(box.id), current);
        log("This is a fresh box: checkouts from the old box are not on it. Prepare clones them again.");
        await register(box, current, log, signal);
        return;
      }
      if (box.status !== "running") log(`Resuming box ${record.boxName}`);
      box = await ensureRunning(zb, box, signal);
      const version = await localPaseoVersion();
      const conn = connection(box.id);
      if (!conn || !(await daemonRunning(box, signal)) || (version && record.paseoVersion !== version)) {
        await register(box, current, log, signal);
      } else if (current.registrationId) {
        const host = (await hosts()).find((entry) => entry.registrationId === current.registrationId);
        if (host === undefined) {
          await register(box, { ...current, registrationId: null }, log, signal);
        } else {
          if (!host.enabled) await paseo(["host", "enable", current.registrationId], { timeoutMs: 30_000 });
          await waitOnline(current.registrationId, signal).catch((error) => log(`Host not online yet: ${describeError(error)}`));
        }
      }
      await bumpActivity(box.id);
    });
    wakes.set(record.boxId, pending);
    try {
      await pending;
    } finally {
      wakes.delete(record.boxId);
    }
    return recordFor(record.boxId) ?? record;
  }

  /** Pause a box; its host is disabled meanwhile so Paseo does not keep retrying it. */
  async function pause(record: BoxRecord, signal?: AbortSignal) {
    if (record.registrationId) await paseo(["host", "disable", record.registrationId], { timeoutMs: 30_000 }).catch(() => undefined);
    const zb = await client();
    try {
      await zb.sandboxes.pause(record.boxId, { signal });
    } catch (error) {
      if (!isZipboxError(error, "not_found", "conflict")) throw error;
    }
    events.emit("boxes");
  }

  /** Remove the Paseo host and apply the onRemove setting to boxes Zipper created. */
  async function unregister(record: BoxRecord, log: Log, signal?: AbortSignal) {
    if (record.registrationId) await paseo(["host", "rm", record.registrationId], { timeoutMs: 30_000 }).catch(() => undefined);
    await state.delete(recordKey(record.boxId));
    await state.delete(activityKey(record.boxId));
    await secrets.delete(connKey(record.boxId));
    const zb = await client();
    const { onRemove } = await settings();
    if (record.adopted) {
      if (onRemove === "pause") await zb.sandboxes.pause(record.boxId, { signal }).catch(() => undefined);
      log(`Removed the Paseo host. Box ${record.boxName} was adopted, so Zipper ${onRemove === "pause" ? "paused it" : "left it as it is"}.`);
      return;
    }
    if (onRemove === "delete") {
      await zb.sandboxes.delete(record.boxId, { signal }).catch((error) => {
        if (!isZipboxError(error, "not_found")) throw error;
      });
      log(`Removed the Paseo host and deleted box ${record.boxName} (recoverable for 30 days).`);
    } else if (onRemove === "pause") {
      await zb.sandboxes.pause(record.boxId, { signal }).catch(() => undefined);
      log(`Removed the Paseo host and paused box ${record.boxName}.`);
    } else {
      log(`Removed the Paseo host. Box ${record.boxName} keeps running.`);
    }
  }

  /** Quick actions. Long ones (wake, resume, restart) are run as jobs by the caller. */
  async function act(target: string, action: BoxAction, log: Log, signal?: AbortSignal): Promise<string> {
    const { box, record } = await resolve(target, signal);
    const zb = await client();
    const label = box?.name ?? record?.boxName ?? target;
    try {
      if (record !== null) {
        switch (action) {
          case "pause":
            await pause(record, signal);
            return `Paused ${label}.`;
          case "resume":
          case "wake":
            await wake(record.boxId, log, signal);
            return `${label} is running and connected to Paseo.`;
          case "restart": {
            if (box === null) throw new Error(`Box ${label} not found.`);
            log(`Restarting ${label}`);
            await zb.sandboxes.restart(box.id, { signal });
            const ready = await zb.sandboxes.waitReady(box.id, { signal });
            await register(ready, record, log, signal);
            return `Restarted ${label} and reconnected its Paseo daemon.`;
          }
          case "unregister": {
            const lines: string[] = [];
            await unregister(record, (text) => lines.push(text), signal);
            return lines.join(" ");
          }
          case "delete":
            if (record.registrationId) await paseo(["host", "rm", record.registrationId], { timeoutMs: 30_000 }).catch(() => undefined);
            await state.delete(recordKey(record.boxId));
            await state.delete(activityKey(record.boxId));
            await secrets.delete(connKey(record.boxId));
            if (box !== null) {
              await zb.sandboxes.delete(box.id, { signal }).catch((error) => {
                if (!isZipboxError(error, "not_found")) throw error;
              });
            }
            return `Removed the Paseo host and deleted box ${label} (recoverable for 30 days).`;
        }
      }
      if (box === null) throw new Error(`Box ${label} not found.`);
      switch (action) {
        case "pause":
          await zb.sandboxes.pause(box.id, { signal });
          return `Paused ${label}.`;
        case "resume":
          await zb.sandboxes.resume(box.id, { signal });
          return `Resumed ${label}. It is not a Paseo host yet: add it on the Zipper screen to use it.`;
        case "wake":
          await ensureRunning(zb, await zb.sandboxes.get(box.id, { signal }), signal);
          return `${label} is running.`;
        case "restart":
          await zb.sandboxes.restart(box.id, { signal });
          return `Restarting ${label}.`;
        case "unregister":
          return `${label} is not a Paseo host.`;
        case "delete":
          await zb.sandboxes.delete(box.id, { signal });
          return `Deleted ${label} (recoverable for 30 days).`;
      }
    } finally {
      events.emit("boxes");
    }
  }

  // -------------------------------------------------------------------------
  // Agents on a box, outside work, idle sweep
  // -------------------------------------------------------------------------

  /** Agents on a box's daemon (not archived). Null when the daemon cannot be reached. */
  async function agentsOn(boxId: string): Promise<CliAgent[] | null> {
    const conn = connection(boxId);
    if (!conn) return null;
    try {
      return await paseoJson<CliAgent[]>(["ls"], { host: conn, timeoutMs: 45_000 });
    } catch {
      return null;
    }
  }

  async function outsideWork(boxId: string): Promise<string[]> {
    const zb = await client();
    const box = await getBoxOrNull(zb, boxId);
    if (box === null || box.status !== "running") return [];
    return outsideAgentProcesses(box).catch(() => []);
  }

  const BUSY_STATUSES = new Set(["running", "initializing"]);

  async function sweep(isPinned: (boxId: string) => boolean) {
    if (!apiKey()) return;
    const zb = await client();
    try {
      const [boxList, hostList] = await Promise.all([zb.sandboxes.list(), hosts()]);
      if (await reconcileHosts(boxList, hostList)) events.emit("boxes");
    } catch (error) {
      console.log(`zipper: host reconcile skipped: ${describeError(error)}`);
    }
    const { idlePauseMinutes } = await settings();
    if (idlePauseMinutes <= 0) return;
    const now = Date.now();
    for (const record of records()) {
      if (wakes.has(record.boxId) || busy.has(record.boxId) || isPinned(record.boxId)) continue;
      try {
        const box = await getBoxOrNull(zb, record.boxId);
        if (box === null || box.status !== "running") continue;
        const agents = await agentsOn(record.boxId);
        if (agents === null) continue; // daemon unreachable: leave it to a person
        const latest = Math.max(
          0,
          ...agents.map((agent) => Date.parse(agent.updatedAt ?? agent.createdAt ?? "") || 0),
        );
        if (agents.some((agent) => BUSY_STATUSES.has(agent.status))) {
          await bumpActivity(record.boxId);
          continue;
        }
        const last = Math.max(state.get<number>(activityKey(record.boxId)) ?? 0, latest);
        if (last === 0) {
          await bumpActivity(record.boxId);
          continue;
        }
        if (now < last + idlePauseMinutes * 60_000) continue;
        const outside = await outsideWork(record.boxId);
        if (outside.length > 0) {
          await bumpActivity(record.boxId);
          continue;
        }
        console.log(`zipper: pausing idle box ${record.boxName}`);
        await pause(record);
      } catch (error) {
        console.log(`zipper: idle sweep skipped ${record.boxName}: ${describeError(error)}`);
      }
    }
  }

  return {
    settings,
    apiKey,
    setApiKey,
    client,
    records,
    recordFor,
    connection,
    hosts,
    listBoxes,
    resolve,
    attach,
    wake,
    pause,
    act,
    agentsOn,
    outsideWork,
    bumpActivity,
    sweep,
    isBusy: (boxId: string) => busy.has(boxId) || wakes.has(boxId),
  };
}
export type Boxes = ReturnType<typeof createBoxes>;

function zipperSettingsDefaults(): ZipperSettings {
  return {
    apiUrl: "",
    defaultTier: "s",
    namePrefix: "paseo",
    idlePauseMinutes: 30,
    onRemove: "delete",
    recreateMissing: false,
    linkBaseUrl: "",
  };
}
