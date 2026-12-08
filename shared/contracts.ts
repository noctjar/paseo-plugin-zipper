// RPC and subscription contracts between the Zipper app screens and the
// plugin server. Schemas here are the single source of truth for both sides.
import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import {
  AFTER_RUN,
  BOX_NAME_PATTERN,
  ENV_NAME_PATTERN,
  NOTIFY_EVENTS,
  PERMISSIONS,
  PROFILE_NAME_PATTERN,
  TIERS,
} from "./constants";

// ---------------------------------------------------------------------------
// Notification channels
// ---------------------------------------------------------------------------

export const channelSchema = z.discriminatedUnion("kind", [
  z.object({
    id: z.string().min(1).max(40),
    kind: z.literal("ntfy"),
    label: z.string().max(80).optional(),
    /** ntfy server, e.g. https://ntfy.sh or your own. */
    server: z.string().url().default("https://ntfy.sh"),
    topic: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    /** Priority for runs that went fine; failures and skipped runs are sent as high. */
    priority: z.enum(["min", "low", "default", "high", "urgent"]).default("default"),
    events: z.array(z.enum(NOTIFY_EVENTS)).min(1),
    /** True when an access token is stored (the token itself never leaves the server). */
    hasToken: z.boolean().default(false),
  }),
  z.object({
    id: z.string().min(1).max(40),
    kind: z.literal("webhook"),
    label: z.string().max(80).optional(),
    url: z.string().url(),
    /** json = the documented payload; slack/discord = their incoming-webhook formats. */
    format: z.enum(["json", "slack", "discord"]).default("json"),
    events: z.array(z.enum(NOTIFY_EVENTS)).min(1),
    /** True when a signing secret is stored: requests carry X-Zipper-Signature. */
    hasSecret: z.boolean().default(false),
  }),
  z.object({
    id: z.string().min(1).max(40),
    kind: z.literal("paseo"),
    label: z.string().max(80).optional(),
    /** A push notification in the Paseo app. */
    events: z.array(z.enum(NOTIFY_EVENTS)).min(1),
  }),
]);
export type NotifyChannel = z.infer<typeof channelSchema>;

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

export const targetSchema = z.object({
  /** Git remote the box clones. */
  repo: z.string().min(1).max(500),
  /** Display name (the local Paseo project it came from, or the repo name). */
  projectName: z.string().min(1).max(200),
  box: z.string().regex(BOX_NAME_PATTERN),
  /** After each run: keep the box on, pause it, or pause only if the run found it off. */
  afterRun: z.enum(AFTER_RUN).optional(),
  /** Minutes to wait after the run finishes before pausing (0 = right away). */
  pauseDelayMinutes: z.number().int().min(0).max(7 * 24 * 60).optional(),
});
export type ProfileTarget = z.infer<typeof targetSchema>;

export const scheduleSchema = z.object({
  cron: z.string().min(1).max(100),
  timezone: z.string().min(1).max(100),
  /** False while Prepare still lists things to do, or when the user paused it. */
  enabled: z.boolean(),
  /** Why it is paused, when Zipper paused it. */
  pausedReason: z.string().max(500).optional(),
});
export type Schedule = z.infer<typeof scheduleSchema>;

export const toolSchema = z.object({ name: z.string().min(1).max(64), install: z.string().max(4000).optional() });

export const profileSchema = z.object({
  name: z.string().regex(PROFILE_NAME_PATTERN),
  description: z.string().max(500).optional(),
  tier: z.enum(TIERS).optional(),
  targets: z.array(targetSchema).min(1).max(20),
  /** Paseo provider id (claude, codex, pi, …). */
  providerId: z.string().min(1),
  model: z.string().min(1).optional(),
  /** skip = the provider's unattended mode (full access); settings = its default mode. */
  permissions: z.enum(PERMISSIONS).optional(),
  tools: z.array(toolSchema).default([]),
  /** Env var names the job needs (values live in Zipbox keys, never here). */
  secrets: z.array(z.string().regex(ENV_NAME_PATTERN)).default([]),
  prompt: z.string().max(20_000).optional(),
  notify: z.array(channelSchema).max(10).optional(),
  summary: z.object({ enabled: z.boolean(), prompt: z.string().max(8000).optional() }).optional(),
  schedule: scheduleSchema.optional(),
  lastRunAt: z.number().optional(),
  updatedAt: z.number(),
});
export type Profile = z.infer<typeof profileSchema>;

// ---------------------------------------------------------------------------
// Boxes, jobs, runs
// ---------------------------------------------------------------------------

export const boxRowSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  status: z.string(),
  phase: z.string().nullable(),
  tier: z.string().nullable(),
  cpuPct: z.number().nullable(),
  memPct: z.number().nullable(),
  diskPct: z.number().nullable(),
  domain: z.string().nullable(),
  url: z.string(),
  /** The Paseo host Zipper registered for this box; null when it is not a Paseo host. */
  host: z
    .object({
      registrationId: z.string(),
      serverId: z.string().nullable(),
      label: z.string(),
      status: z.string(),
      enabled: z.boolean(),
      adopted: z.boolean(),
    })
    .nullable(),
  /** A wake, create or adopt is running for this box. */
  busy: z.string().nullable(),
});
export type BoxRow = z.infer<typeof boxRowSchema>;

export const stepSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: z.enum(["ok", "done", "needed", "warn", "skipped"]),
  detail: z.string(),
  todo: z.string().optional(),
  url: z.string().optional(),
});
export type PreflightStep = z.infer<typeof stepSchema>;

export const reportSchema = z.object({
  ready: z.boolean(),
  box: z.string().nullable(),
  boxId: z.string().nullable(),
  boxUrl: z.string().nullable(),
  steps: z.array(stepSchema),
});
export type PreflightReport = z.infer<typeof reportSchema>;

export const jobSchema = z.object({
  id: z.string(),
  kind: z.enum(["prepare", "run", "box"]),
  title: z.string(),
  status: z.enum(["running", "done", "failed"]),
  progress: z.array(z.string()),
  /** Prepare and run: one report per target, in order. */
  reports: z.array(reportSchema),
  ready: z.boolean().nullable(),
  note: z.string(),
  error: z.string().nullable(),
});
export type JobDto = z.infer<typeof jobSchema>;

export const runRowSchema = z.object({
  id: z.string(),
  profile: z.string(),
  box: z.string(),
  projectName: z.string(),
  agentId: z.string().nullable(),
  status: z.enum(["running", "summarizing", "finished", "failed", "skipped"]),
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
  message: z.string(),
});
export type RunRow = z.infer<typeof runRowSchema>;

// ---------------------------------------------------------------------------
// Contracts
// ---------------------------------------------------------------------------

const none = z.object({}).strict();

export const statusRpc = defineRpc({
  name: "zipper.status",
  input: none,
  output: z.object({
    configured: z.boolean(),
    error: z.string().nullable(),
    paseoVersion: z.string().nullable(),
  }),
});

export const setApiKeyRpc = defineRpc({
  name: "zipper.api-key.set",
  input: z.object({ apiKey: z.string().max(500).nullable() }).strict(),
  output: z.object({ configured: z.boolean(), error: z.string().nullable() }),
});

export const boxesListRpc = defineRpc({
  name: "zipper.boxes.list",
  input: none,
  output: z.object({ boxes: z.array(boxRowSchema) }),
});

export const boxActionRpc = defineRpc({
  name: "zipper.boxes.action",
  input: z
    .object({
      target: z.string().min(1).max(128),
      action: z.enum(["pause", "resume", "restart", "wake", "delete", "unregister"]),
    })
    .strict(),
  /** Long actions (wake, resume, restart) return a job to follow. */
  output: z.object({ message: z.string(), jobId: z.string().nullable() }),
});

export const boxCreateRpc = defineRpc({
  name: "zipper.boxes.create",
  input: z
    .object({
      /** Existing box name to adopt, or a new name. Empty: a generated name. */
      box: z.string().trim().regex(BOX_NAME_PATTERN).optional(),
      tier: z.enum(TIERS).optional(),
      /** Creating a box uses one of your Zipbox box names; the app confirms first. */
      allowCreate: z.boolean(),
    })
    .strict(),
  output: z.object({ jobId: z.string() }),
});

export const jobRpc = defineRpc({
  name: "zipper.jobs.get",
  input: z.object({ jobId: z.string() }).strict(),
  output: jobSchema,
});

export const projectsListRpc = defineRpc({
  name: "zipper.projects.list",
  input: none,
  output: z.object({
    projects: z.array(z.object({ name: z.string(), rootPath: z.string(), remote: z.string().nullable() })),
  }),
});

export const profilesListRpc = defineRpc({
  name: "zipper.profiles.list",
  input: none,
  output: z.object({
    profiles: z.array(profileSchema.extend({ nextRuns: z.array(z.number()) })),
  }),
});

export const profileDuplicateRpc = defineRpc({
  name: "zipper.profiles.duplicate",
  input: z.object({ name: z.string().min(1), newName: z.string().optional() }).strict(),
  output: z.object({ profile: profileSchema }),
});

export const profileDeleteRpc = defineRpc({
  name: "zipper.profiles.delete",
  input: z.object({ name: z.string().min(1) }).strict(),
  output: z.object({ deleted: z.boolean() }),
});

export const profileScheduleRpc = defineRpc({
  name: "zipper.profiles.schedule",
  input: z.object({ name: z.string().min(1), enabled: z.boolean() }).strict(),
  output: z.object({ message: z.string() }),
});

export const profileRunRpc = defineRpc({
  name: "zipper.profiles.run",
  input: z.object({ name: z.string().min(1) }).strict(),
  output: z.object({ jobId: z.string() }),
});

export const runsListRpc = defineRpc({
  name: "zipper.runs.list",
  input: z.object({ profile: z.string().optional() }).strict(),
  output: z.object({ runs: z.array(runRowSchema) }),
});

export const prepareInputSchema = z
  .object({
    name: z.string().regex(PROFILE_NAME_PATTERN),
    description: z.string().max(500).optional(),
    targets: z.array(targetSchema.strict()).min(1).max(20),
    createBox: z.boolean(),
    tier: z.enum(TIERS).optional(),
    providerId: z.string().min(1),
    model: z.string().optional(),
    permissions: z.enum(PERMISSIONS).optional(),
    /** "name" or "name=install command". */
    tools: z.array(z.string().min(1).max(4000)).max(50),
    secrets: z.array(z.string().regex(ENV_NAME_PATTERN)).max(50),
    prompt: z.string().max(20_000).optional(),
    notify: z.array(channelSchema).max(10).optional(),
    summary: z.object({ enabled: z.boolean(), prompt: z.string().max(8000).optional() }).strict().optional(),
    /** Channel id → token or signing secret to store (null clears; absent keeps). */
    notifySecrets: z.record(z.string(), z.string().max(500).nullable()).optional(),
    /** Empty string removes the schedule. Absent keeps it. */
    cron: z.string().max(100).optional(),
    timezone: z.string().max(100).optional(),
    checkOnly: z.boolean(),
  })
  .strict();
export type PrepareInput = z.infer<typeof prepareInputSchema>;

export const prepareStartRpc = defineRpc({
  name: "zipper.prepare.start",
  input: prepareInputSchema,
  output: z.object({ jobId: z.string() }),
});

export const modelsListRpc = defineRpc({
  name: "zipper.models.list",
  input: z.object({ providerId: z.string().min(1), box: z.string().optional() }).strict(),
  output: z.object({
    models: z.array(z.object({ id: z.string(), label: z.string(), isDefault: z.boolean() })),
    note: z.string().nullable(),
  }),
});

export const notifyTestRpc = defineRpc({
  name: "zipper.notify.test",
  input: z
    .object({
      profile: z.string().regex(PROFILE_NAME_PATTERN),
      channel: channelSchema,
      /** A secret typed in the form but not saved yet; else the stored one is used. */
      secret: z.string().max(500).optional(),
    })
    .strict(),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

export const cronPreviewRpc = defineRpc({
  name: "zipper.cron.preview",
  input: z.object({ cron: z.string().max(100), timezone: z.string().max(100) }).strict(),
  output: z.object({ next: z.array(z.number()), error: z.string().nullable() }),
});

/** Pushes when boxes, profiles, runs or a job change, so screens refetch. */
export const eventsSubscription = defineSubscription({
  name: "zipper.events",
  input: none,
  event: z.object({
    topic: z.enum(["boxes", "profiles", "runs", "job"]),
    jobId: z.string().optional(),
  }),
});

