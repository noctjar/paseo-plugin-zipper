// Notifications for automation profiles: ntfy, webhooks (generic JSON, Slack,
// Discord) and Paseo app push. Profiles store channel settings without
// secrets; tokens and signing secrets live in Zipper's secret store and are
// never sent back to the app.
import { createHmac } from "node:crypto";
import type { PluginNotifications } from "@getpaseo/plugin/server";
import type { NotifyEvent } from "../shared/constants";
import type { NotifyChannel, Profile } from "../shared/contracts";
import type { Stores } from "./store";

/** The documented payload every channel is built from (webhook format "json" sends it as is). */
export interface NotifyPayload {
  version: 1;
  event: NotifyEvent;
  /** One-line human summary, e.g. "nightly finished on vps-1". */
  title: string;
  /** Longer text: the agent's final reply, the error, or what is missing. */
  message: string;
  occurredAt: string;
  profile: { name: string; description: string | null };
  target: { projectName: string; repo: string; box: string; boxUrl: string | null };
  agent: { id: string; title: string | null } | null;
  run: {
    startedAt: string | null;
    finishedAt: string | null;
    durationSeconds: number | null;
    status: "started" | "succeeded" | "failed" | "skipped" | "paused";
  };
  schedule: { cron: string; timezone: string } | null;
  /** For not_ready: what the user needs to do. */
  needs: { label: string; todo: string; url: string | null }[];
  finalReply: string | null;
  summary: string | null;
  /** Where to open Paseo, from the linkBaseUrl setting. */
  paseoUrl: string | null;
  test?: true;
}

export function buildPayload(
  event: NotifyEvent,
  profile: Pick<Profile, "name" | "description" | "schedule">,
  target: NotifyPayload["target"],
  extra: {
    message: string;
    agent?: NotifyPayload["agent"];
    startedAt?: number | null;
    finishedAt?: number | null;
    needs?: NotifyPayload["needs"];
    finalReply?: string | null;
    summary?: string | null;
    paseoUrl?: string | null;
    test?: true;
  },
): NotifyPayload {
  const verb: Record<NotifyEvent, string> = {
    started: "started",
    finished: "finished",
    failed: "failed",
    not_ready: "skipped: box not ready",
    paused: "done; box paused",
  };
  const status: Record<NotifyEvent, NotifyPayload["run"]["status"]> = {
    started: "started",
    finished: "succeeded",
    failed: "failed",
    not_ready: "skipped",
    paused: "paused",
  };
  const startedAt = extra.startedAt ?? null;
  const finishedAt = extra.finishedAt ?? null;
  return {
    version: 1,
    event,
    title: `${profile.name} ${verb[event]} on ${target.box}${extra.test ? " (test)" : ""}`,
    message: extra.message,
    occurredAt: new Date().toISOString(),
    profile: { name: profile.name, description: profile.description ?? null },
    target,
    agent: extra.agent ?? null,
    run: {
      startedAt: startedAt ? new Date(startedAt).toISOString() : null,
      finishedAt: finishedAt ? new Date(finishedAt).toISOString() : null,
      durationSeconds: startedAt && finishedAt ? Math.max(0, (finishedAt - startedAt) / 1000) : null,
      status: status[event],
    },
    schedule: profile.schedule ? { cron: profile.schedule.cron, timezone: profile.schedule.timezone } : null,
    needs: extra.needs ?? [],
    finalReply: extra.finalReply ?? null,
    summary: extra.summary ?? null,
    paseoUrl: extra.paseoUrl ?? null,
    ...(extra.test ? { test: true as const } : {}),
  };
}

const tokenKey = (profile: string, channelId: string) => `notify-secret/${profile}/${channelId}`;

const ICON: Record<NotifyEvent, string> = { started: "▶️", finished: "✅", failed: "❌", not_ready: "⚠️", paused: "⏸️" };
const NTFY_TAGS: Record<NotifyEvent, string> = {
  started: "arrow_forward",
  finished: "white_check_mark",
  failed: "x",
  not_ready: "warning",
  paused: "pause_button",
};

function textBody(p: NotifyPayload) {
  const lines = [p.message.trim()];
  if (p.needs.length) lines.push(...p.needs.map((need) => `• ${need.label}: ${need.todo}`));
  lines.push(`Box: ${p.target.box} · Project: ${p.target.projectName}`);
  if (p.run.durationSeconds !== null) lines.push(`Took ${Math.round(p.run.durationSeconds)} s`);
  return lines.filter(Boolean).join("\n").slice(0, 3500);
}

export function createNotifier(stores: Stores, push: PluginNotifications) {
  function secretFor(profile: string, channelId: string): string | null {
    const value = stores.secrets.get<string>(tokenKey(profile, channelId));
    return typeof value === "string" && value ? value : null;
  }

  async function setSecret(profile: string, channelId: string, value: string | null) {
    if (value === null || value === "") await stores.secrets.delete(tokenKey(profile, channelId));
    else await stores.secrets.set(tokenKey(profile, channelId), value);
  }

  async function sendOne(profile: string, channel: NotifyChannel, p: NotifyPayload, secretOverride?: string): Promise<void> {
    const link = p.paseoUrl ?? p.target.boxUrl ?? null;
    const linkLabel = p.paseoUrl ? "Open Paseo" : "Open box";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    timer.unref?.();
    const signal = controller.signal;
    if (channel.kind === "paseo") {
      const result = await push.send({
        title: `${ICON[p.event]} ${p.title}`.slice(0, 160),
        body: textBody(p).slice(0, 500),
        key: `${p.profile.name}:${p.event}:${p.target.box}:${p.agent?.id ?? ""}`,
        open: { type: "screen", screenId: "zipper" },
      });
      console.log(`zipper: Paseo push "${p.title}": ${result.status}`);
      if (result.status === "rate_limited") throw new Error("Paseo rate-limited the notification; try again shortly");
      return;
    }
    if (channel.kind === "ntfy") {
      const token = secretOverride ?? secretFor(profile, channel.id);
      const important = p.event === "failed" || p.event === "not_ready";
      const body = {
        topic: channel.topic,
        // No emoji in the title: ntfy already shows the first tag as one.
        title: p.title.slice(0, 250),
        message: textBody(p),
        tags: [NTFY_TAGS[p.event], "zipbox"],
        priority: { min: 1, low: 2, default: 3, high: 4, urgent: 5 }[important ? "high" : channel.priority],
        ...(link ? { click: link, actions: [{ action: "view", label: linkLabel, url: link }] } : {}),
      };
      const response = await fetch(channel.server.replace(/\/+$/, ""), {
        method: "POST",
        signal,
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`ntfy answered ${response.status} ${response.statusText}`);
      return;
    }
    let body: unknown;
    if (channel.format === "slack") {
      body = {
        text: `${ICON[p.event]} ${p.title}`,
        blocks: [
          { type: "section", text: { type: "mrkdwn", text: `*${ICON[p.event]} ${p.title}*\n${textBody(p)}`.slice(0, 2900) } },
          ...(link
            ? [{ type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: linkLabel }, url: link }] }]
            : []),
        ],
      };
    } else if (channel.format === "discord") {
      body = {
        username: "Zipper",
        embeds: [
          {
            title: `${ICON[p.event]} ${p.title}`.slice(0, 250),
            description: textBody(p).slice(0, 3900),
            ...(link ? { url: link } : {}),
            color: { started: 0x3b82f6, finished: 0x22c55e, failed: 0xef4444, not_ready: 0xf59e0b, paused: 0x6b7280 }[p.event],
            timestamp: p.occurredAt,
          },
        ],
      };
    } else {
      body = p;
    }
    const raw = JSON.stringify(body);
    const secret = secretOverride ?? secretFor(profile, channel.id);
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "user-agent": "paseo-plugin-zipper",
      "x-zipper-event": p.event,
    };
    if (secret) headers["x-zipper-signature"] = `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
    const response = await fetch(channel.url, { method: "POST", signal, headers, body: raw });
    if (!response.ok) throw new Error(`webhook answered ${response.status} ${response.statusText}`);
  }

  /** Send to every channel subscribed to the event. Failures are logged, never thrown. */
  async function send(profile: Pick<Profile, "name" | "notify">, payload: NotifyPayload) {
    for (const channel of profile.notify ?? []) {
      if (!channel.events.includes(payload.event)) continue;
      try {
        await sendOne(profile.name, channel, payload);
      } catch (error) {
        console.log(
          `zipper: notification to ${channel.kind} ${channel.label ?? channel.id} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  return { send, sendOne, setSecret, secretFor };
}
export type Notifier = ReturnType<typeof createNotifier>;
