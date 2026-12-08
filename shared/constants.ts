// Values shared by the server and the app: name rules, tiers, notification
// events, harnesses and the default summary prompt.

export const TIERS = ["xs", "s", "m", "l", "xl", "xxl"] as const;
export type Tier = (typeof TIERS)[number];

/** A box name is its permanent subdomain (<name>.zbox.sh). */
export const BOX_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
export const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const AFTER_RUN = ["keep", "pause", "restore"] as const;
export type AfterRun = (typeof AFTER_RUN)[number];

export const PERMISSIONS = ["skip", "settings"] as const;
export type Permissions = (typeof PERMISSIONS)[number];

export const NOTIFY_EVENTS = ["started", "finished", "failed", "not_ready", "paused"] as const;
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];

export const EVENT_LABELS: Record<NotifyEvent, string> = {
  started: "Run started",
  finished: "Run finished",
  failed: "Run failed",
  not_ready: "Box not ready (run skipped)",
  paused: "Box paused after the run",
};

/** Harnesses Zipper knows how to install and check on a box, by Paseo provider id. */
export const HARNESS_CHOICES = [
  { providerId: "claude", label: "Claude Code" },
  { providerId: "codex", label: "Codex" },
  { providerId: "pi", label: "Pi" },
  { providerId: "opencode", label: "OpenCode" },
] as const;

export const ZIPBOX_URL = "https://zipbox.ai";
export const NOT_AFFILIATED = "Zipper is an independent community plugin. It is not affiliated with, endorsed by, or supported by Zipbox (zipbox.ai) or Paseo.";

export function boxOsUrl(boxId: string): string {
  return `${ZIPBOX_URL}/os/${encodeURIComponent(boxId)}`;
}

/** The follow-up that asks the run's own agent for a catch-up summary. */
export const DEFAULT_SUMMARY_PROMPT = `The run is finished. Write a short catch-up for someone who was not watching. It goes into a phone notification, so keep it scannable.

Use exactly this structure, as plain text (no code blocks, no tables), at most about 15 lines:

Outcome: <one line: succeeded, partly done or failed, and the result>
What happened:
- <the key steps or findings, most important first>
Changes made:
- <files, commits, packages, containers or services changed, with names and versions; or "none">
Needs attention:
- <errors, warnings, decisions or follow-ups for a person; or "nothing">
Next time: <anything the next run should know; leave this line out if nothing>

Rules:
- Be specific: names, versions, counts, paths.
- Say plainly if something did not work or was skipped.
- Do not repeat the original task.
- Do not run any more commands or change anything; only summarize what already happened.`;
