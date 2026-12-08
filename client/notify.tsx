// Notify section of the profile editor: Paseo push, ntfy and webhook channels,
// plus the optional AI catch-up summary.
import { useState } from "react";
import { View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { DEFAULT_SUMMARY_PROMPT, EVENT_LABELS, NOTIFY_EVENTS, PROFILE_NAME_PATTERN } from "../shared/constants";
import type { NotifyEvent } from "../shared/constants";
import { notifyTestRpc } from "../shared/contracts";
import type { NotifyChannel } from "../shared/contracts";
import { message } from "./runtime";
import { Btn, Card, Check, ChipGroup, Field, Input, Link, Row, Stack, Txt, useTheme } from "./ui";

type Kind = NotifyChannel["kind"];
type Priority = "min" | "low" | "default" | "high" | "urgent";
type Format = "json" | "slack" | "discord";

export interface ChannelRow {
  id: string;
  kind: Kind;
  label: string;
  server: string;
  topic: string;
  priority: Priority;
  url: string;
  format: Format;
  events: NotifyEvent[];
  /** A secret is stored on the server for this channel. */
  stored: boolean;
  /** Typed secret: "" = unchanged; null = clear. */
  secret: string | null;
}

const DEFAULT_EVENTS: NotifyEvent[] = ["finished", "failed", "not_ready"];

function newId() {
  return Math.random().toString(36).slice(2, 10);
}

export function newChannel(kind: Kind): ChannelRow {
  return {
    id: newId(),
    kind,
    label: "",
    server: "",
    topic: "",
    priority: "default",
    url: "",
    format: "json",
    events: [...DEFAULT_EVENTS],
    stored: false,
    secret: "",
  };
}

export function fromStored(channel: NotifyChannel): ChannelRow {
  const base = newChannel(channel.kind);
  const common = { ...base, id: channel.id, label: channel.label ?? "", events: [...channel.events] };
  switch (channel.kind) {
    case "ntfy":
      return {
        ...common,
        server: channel.server === "https://ntfy.sh" ? "" : channel.server,
        topic: channel.topic,
        priority: channel.priority,
        stored: channel.hasToken,
      };
    case "webhook":
      return { ...common, url: channel.url, format: channel.format, stored: channel.hasSecret };
    case "paseo":
      return common;
  }
}

/** Channel config for the server (no secrets), or an error message. */
export function toStored(row: ChannelRow): NotifyChannel | string {
  if (row.events.length === 0) return "pick at least one event";
  const label = row.label.trim() || undefined;
  const common = { id: row.id, ...(label ? { label } : {}), events: row.events };
  if (row.kind === "paseo") return { ...common, kind: "paseo" };
  if (row.kind === "ntfy") {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(row.topic.trim())) return "the ntfy topic uses letters, digits, - and _ (max 64)";
    const server = row.server.trim() || "https://ntfy.sh";
    if (!/^https?:\/\/[^\s/]+/.test(server)) return "the ntfy server must start with https://";
    const hasToken = row.secret === null ? false : row.secret ? true : row.stored;
    return { ...common, kind: "ntfy", server: server.replace(/\/+$/, ""), topic: row.topic.trim(), priority: row.priority, hasToken };
  }
  if (!/^https?:\/\/[^\s]+$/.test(row.url.trim())) return "the webhook URL must start with https://";
  const hasSecret = row.secret === null ? false : row.secret ? true : row.stored;
  return { ...common, kind: "webhook", url: row.url.trim(), format: row.format, hasSecret };
}

const SAMPLE_PAYLOAD = {
  version: 1,
  event: "finished",
  title: "nightly-report finished on vps-1",
  message: "The agent's final reply (up to 3000 characters).",
  occurredAt: "2026-12-02T12:00:41.000Z",
  profile: { name: "nightly-report", description: "Check for Linux updates and restart the web container" },
  target: { projectName: "infra", repo: "https://github.com/you/infra.git", box: "vps-1", boxUrl: "https://zipbox.ai/os/<box id>" },
  agent: { id: "agent_abc123", title: "nightly-report (2026-12-02 12:00)" },
  run: { startedAt: "2026-12-02T12:00:00.000Z", finishedAt: "2026-12-02T12:00:41.000Z", durationSeconds: 41, status: "succeeded" },
  schedule: { cron: "0 6 * * *", timezone: "America/Chicago" },
  needs: [],
  finalReply: "web container restarted; 12 packages upgraded",
  summary: "Outcome: succeeded, both updates applied\nWhat happened:\n- apt upgraded 12 packages (openssl 3.0.15)\n- restarted docker container web\nChanges made:\n- packages: openssl, curl, …\nNeeds attention:\n- nothing",
  paseoUrl: "https://app.paseo.sh",
};

const FIELD_DOCS: [string, string][] = [
  ["event", "started · finished · failed · not_ready · paused"],
  ["title / message", "Ready-made text: one-line summary, and the final reply, error, or what is missing"],
  ["profile", "name and description"],
  ["target", "project, repository, box, link to the box in Zipbox"],
  ["agent", "the run's Paseo agent: id and title (null for not_ready / paused)"],
  ["run", "start, finish, duration in seconds, status (started, succeeded, failed, skipped, paused)"],
  ["schedule", "cron and time zone (null when run by hand)"],
  ["needs", "for not_ready: each thing to do, with a link to the box when it is done in Zipbox"],
  ["finalReply", "finished: the agent's last message of the run"],
  ["summary", "finished, with AI summary on: the structured catch-up (message then holds it too)"],
  ["paseoUrl", "your Link base URL setting, or null"],
];

const KIND_META: Record<Kind, { icon: string; title: string }> = {
  paseo: { icon: "Smartphone", title: "Paseo app" },
  ntfy: { icon: "Bell", title: "ntfy" },
  webhook: { icon: "Webhook", title: "Webhook" },
};

function SecretField({ row, label, placeholder, onChange }: { row: ChannelRow; label: string; placeholder: string; onChange: (next: ChannelRow) => void }) {
  const stored = row.stored && row.secret === "";
  return (
    <Field label={label}>
      <Row>
        <View style={{ flex: 1 }}>
          <Input
            secure
            value={row.secret ?? ""}
            onChangeText={(secret) => onChange({ ...row, secret })}
            placeholder={row.secret === null ? "will be removed on save" : stored ? "saved: type to replace" : placeholder}
            accessibilityLabel={label}
          />
        </View>
        {row.stored && row.secret !== null ? (
          <Btn small icon="X" variant="ghost" accessibilityLabel={`Remove the saved ${label.toLowerCase()} on save`} onPress={() => onChange({ ...row, secret: null })} />
        ) : null}
      </Row>
    </Field>
  );
}

function ChannelEditor({
  row,
  profileName,
  onChange,
  onRemove,
}: {
  row: ChannelRow;
  profileName: string;
  onChange: (next: ChannelRow) => void;
  onRemove: () => void;
}) {
  const theme = useTheme();
  const test = useRpc(notifyTestRpc);
  const [result, setResult] = useState<{ state: "idle" | "sending" | "ok" | "error"; message: string }>({ state: "idle", message: "" });
  const [showPayload, setShowPayload] = useState(false);
  const meta = KIND_META[row.kind];

  const sendTest = () => {
    const stored = toStored(row);
    if (typeof stored === "string") {
      setResult({ state: "error", message: `Can't send yet: ${stored}.` });
      return;
    }
    if (!PROFILE_NAME_PATTERN.test(profileName)) {
      setResult({ state: "error", message: "Give the profile a valid name first." });
      return;
    }
    setResult({ state: "sending", message: "" });
    test({ profile: profileName, channel: stored, ...(row.secret ? { secret: row.secret } : {}) }).then(
      (out) => setResult({ state: out.ok ? "ok" : "error", message: out.message }),
      (cause) => setResult({ state: "error", message: message(cause) }),
    );
  };

  return (
    <Card>
      <Row wrap>
        <Icon name={meta.icon} size={16} color={theme.colors.foreground} />
        <Txt bold>{meta.title}</Txt>
        <View style={{ flex: 1, minWidth: 140 }}>
          <Input
            value={row.label}
            onChangeText={(label) => onChange({ ...row, label })}
            placeholder={row.kind === "webhook" ? "label, e.g. #ops channel" : "label, e.g. My phone"}
            accessibilityLabel="Channel label"
          />
        </View>
        <Btn small icon="Send" label="Send test" busy={result.state === "sending"} onPress={sendTest} />
        <Btn small icon="X" variant="ghost" accessibilityLabel="Remove this channel" onPress={onRemove} />
      </Row>

      {row.kind === "paseo" ? (
        <Txt size={12} tone="muted">
          A push notification in the Paseo app on your devices. Nothing else to set up.
        </Txt>
      ) : null}

      {row.kind === "ntfy" ? (
        <Stack gap={10}>
          <Field label="Topic (subscribe to it in the ntfy app)">
            <Row>
              <View style={{ flex: 1 }}>
                <Input
                  value={row.topic}
                  onChangeText={(text) => onChange({ ...row, topic: text.replace(/[^A-Za-z0-9_-]/g, "") })}
                  placeholder="e.g. zipbox-nightly-7f3k9q2x"
                  mono
                />
              </View>
              <Btn
                small
                icon="Shuffle"
                label="Generate"
                accessibilityLabel="Make a hard-to-guess topic: on ntfy.sh anyone who knows the topic can read it"
                onPress={() => onChange({ ...row, topic: `zipbox-${(profileName || "paseo").slice(0, 20)}-${Math.random().toString(36).slice(2, 10)}` })}
              />
            </Row>
          </Field>
          <Field label="Server">
            <Input value={row.server} onChangeText={(text) => onChange({ ...row, server: text.trim() })} placeholder="https://ntfy.sh (default)" keyboardType="url" />
          </Field>
          <Field label="Priority for normal messages (failures are always high)">
            <ChipGroup
              options={[
                { value: "min" as const, label: "Min: no sound" },
                { value: "low" as const, label: "Low" },
                { value: "default" as const, label: "Default" },
                { value: "high" as const, label: "High" },
                { value: "urgent" as const, label: "Urgent" },
              ]}
              value={row.priority}
              onChange={(priority) => onChange({ ...row, priority })}
            />
          </Field>
          <SecretField row={row} label="Access token" placeholder="optional, e.g. tk_… for a protected topic" onChange={onChange} />
        </Stack>
      ) : null}

      {row.kind === "webhook" ? (
        <Stack gap={10}>
          <Field label="URL (receives a POST)">
            <Input
              value={row.url}
              onChangeText={(text) => onChange({ ...row, url: text.trim() })}
              placeholder="e.g. https://hooks.slack.com/services/… or https://example.com/hooks/zipbox"
              keyboardType="url"
              mono
            />
          </Field>
          <Field label="Format">
            <ChipGroup
              options={[
                { value: "json" as const, label: "JSON: the full payload (for your own endpoint)" },
                { value: "slack" as const, label: "Slack incoming webhook" },
                { value: "discord" as const, label: "Discord webhook" },
              ]}
              value={row.format}
              onChange={(format) => onChange({ ...row, format })}
            />
          </Field>
          <SecretField row={row} label="Signing secret" placeholder="optional: signs requests (X-Zipper-Signature)" onChange={onChange} />
        </Stack>
      ) : null}

      <Field label="Send when">
        <Row gap={14} wrap>
          {NOTIFY_EVENTS.map((event) => (
            <Check
              key={event}
              checked={row.events.includes(event)}
              onChange={(checked) => onChange({ ...row, events: checked ? [...row.events, event] : row.events.filter((id) => id !== event) })}
              label={EVENT_LABELS[event]}
            />
          ))}
        </Row>
      </Field>

      {row.kind === "webhook" && row.format === "json" ? (
        <Stack gap={6}>
          <Link label={`${showPayload ? "Hide" : "Show"} payload fields`} tone="muted" size={12} onPress={() => setShowPayload(!showPayload)} />
          {showPayload ? (
            <Stack gap={6}>
              {FIELD_DOCS.map(([field, doc]) => (
                <Txt key={field} size={12}>
                  <Txt size={12} mono bold>
                    {field}
                  </Txt>
                  <Txt size={12} tone="muted">
                    : {doc}
                  </Txt>
                </Txt>
              ))}
              <Txt size={12} tone="muted">
                Headers: X-Zipper-Event, and X-Zipper-Signature: sha256=… when a signing secret is set.
              </Txt>
              <Card style={{ backgroundColor: theme.colors.surface2 }}>
                <Txt mono size={11} selectable>
                  {JSON.stringify(SAMPLE_PAYLOAD, null, 2)}
                </Txt>
              </Card>
            </Stack>
          ) : null}
        </Stack>
      ) : null}

      {result.state === "ok" || result.state === "error" ? (
        <Txt size={12} tone={result.state === "ok" ? "success" : "danger"}>
          {result.state === "ok" ? "✓ " : "✗ "}
          {result.message}
        </Txt>
      ) : null}
    </Card>
  );
}

export interface SummaryState {
  enabled: boolean;
  /** The prompt as edited; equal to the default unless changed. */
  prompt: string;
}

function SummaryControls({ value, rows, onChange }: { value: SummaryState; rows: ChannelRow[]; onChange: (next: SummaryState) => void }) {
  const [open, setOpen] = useState(false);
  const usable = rows.some((row) => row.events.includes("finished"));
  const customized = value.prompt.trim() !== DEFAULT_SUMMARY_PROMPT.trim();
  return (
    <Card dashed>
      <Check
        checked={value.enabled}
        onChange={(enabled) => onChange({ ...value, enabled })}
        label={<Txt bold>Add an AI catch-up summary to “Run finished”</Txt>}
        hint={
          <Stack gap={2}>
            <Txt size={12} tone="muted">
              When the run is done, the same agent (it has the whole run in context) is asked for a short structured summary: outcome, what happened,
              changes, what needs attention. It replaces the final reply in the message; the payload keeps both. Costs one short extra turn; the box is
              not paused until it is done.
            </Txt>
            {value.enabled && !usable ? (
              <Txt size={12} tone="warning">
                No channel sends “Run finished” yet, so no summary will be requested.
              </Txt>
            ) : null}
          </Stack>
        }
      />
      {value.enabled ? (
        <Stack gap={6}>
          <Link
            label={`${open ? "Hide" : "Show"} the summary prompt${customized ? " (customized)" : ""}`}
            tone="muted"
            size={12}
            onPress={() => setOpen(!open)}
          />
          {open ? (
            <Stack gap={4}>
              <Input
                multiline
                minHeight={220}
                mono
                value={value.prompt}
                onChangeText={(prompt) => onChange({ ...value, prompt })}
                accessibilityLabel="Summary prompt"
              />
              <Row wrap>
                <Txt size={12} tone="muted">
                  Sent to the agent as a follow-up when the run is done.
                </Txt>
                {customized ? <Link label="Reset to default" tone="muted" size={12} onPress={() => onChange({ ...value, prompt: DEFAULT_SUMMARY_PROMPT })} /> : null}
              </Row>
            </Stack>
          ) : null}
        </Stack>
      ) : null}
    </Card>
  );
}

export function NotifySection({
  rows,
  profileName,
  onChange,
  summary,
  onSummaryChange,
}: {
  rows: ChannelRow[];
  profileName: string;
  onChange: (rows: ChannelRow[]) => void;
  summary: SummaryState;
  onSummaryChange: (next: SummaryState) => void;
}) {
  return (
    <Stack gap={10}>
      {rows.length === 0 ? (
        <Txt size={12} tone="muted">
          No notifications. Add one to hear about runs on your phone or in a channel.
        </Txt>
      ) : null}
      {rows.map((row, index) => (
        <ChannelEditor
          key={row.id}
          row={row}
          profileName={profileName}
          onChange={(next) => onChange(rows.map((item, i) => (i === index ? next : item)))}
          onRemove={() => onChange(rows.filter((_, i) => i !== index))}
        />
      ))}
      <Row wrap>
        <Btn small icon="Plus" label="Paseo app" accessibilityLabel="Add a push notification in the Paseo app" onPress={() => onChange([...rows, newChannel("paseo")])} />
        <Btn small icon="Plus" label="ntfy" accessibilityLabel="Push notifications with the free ntfy app" onPress={() => onChange([...rows, newChannel("ntfy")])} />
        <Btn small icon="Plus" label="Webhook" accessibilityLabel="POST to a URL: your own endpoint (JSON), Slack or Discord" onPress={() => onChange([...rows, newChannel("webhook")])} />
      </Row>
      {rows.length > 0 ? <SummaryControls value={summary} rows={rows} onChange={onSummaryChange} /> : null}
    </Stack>
  );
}

