// Automations tab: profiles with their schedule and actions, and recent runs.
import { useState } from "react";
import { View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { profileDeleteRpc, profileDuplicateRpc, profileRunRpc, profileScheduleRpc } from "../shared/contracts";
import type { Profile, RunRow } from "../shared/contracts";
import { keys, useBoxes, useProfiles, useRuns } from "./rpc";
import { SCREEN_JOB, SCREEN_PROFILE, message } from "./runtime";
import { formatRunTime, summarizeCron } from "./schedule";
import { Badge, Banner, Btn, Card, Divider, ErrorText, Row, SectionTitle, Spinner, Stack, Txt, useConfirm } from "./ui";
import type { Tone } from "./ui";

type ProfileRow = Profile & { nextRuns: number[] };

function ago(ms: number): string {
  const seconds = Math.round((Date.now() - ms) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function duration(run: RunRow): string {
  if (run.finishedAt === null) return "";
  const seconds = Math.max(0, Math.round((run.finishedAt - run.startedAt) / 1000));
  return seconds < 120 ? `${seconds}s` : `${Math.round(seconds / 60)} min`;
}

const RUN_TONE: Record<RunRow["status"], Tone> = {
  running: "accent",
  summarizing: "accent",
  finished: "success",
  failed: "danger",
  skipped: "warning",
};

function ProfileItem({
  profile,
  busy,
  onEdit,
  onRun,
  onToggleSchedule,
  onDuplicate,
  onDelete,
}: {
  profile: ProfileRow;
  busy: boolean;
  onEdit: () => void;
  onRun: () => void;
  onToggleSchedule: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const schedule = profile.schedule;
  return (
    <Stack gap={6} style={{ paddingVertical: 10 }}>
      <Row wrap>
        <Txt bold>{profile.name}</Txt>
        {profile.targets.length > 1 ? <Badge label={`${profile.targets.length} targets`} /> : null}
        {schedule ? <Badge label={summarizeCron(schedule.cron)} /> : <Badge label="not scheduled" />}
        {schedule ? schedule.enabled ? <Badge label="enabled" tone="success" /> : <Badge label="paused" tone="warning" /> : null}
      </Row>
      <Txt size={13} tone="muted" style={profile.description ? undefined : { fontStyle: "italic" }}>
        {profile.description || "No description. Edit to add one"}
      </Txt>
      <Txt size={12} tone="muted">
        {profile.targets.map((target) => `${target.projectName} on ${target.box}`).join(", ")} · {profile.providerId}
        {profile.model ? ` (${profile.model})` : ""}
        {profile.permissions ? ` · permissions: ${profile.permissions}` : " · permissions not chosen"}
        {profile.tools.length ? ` · tools ${profile.tools.map((tool) => tool.name).join(", ")}` : ""}
        {profile.secrets.length ? ` · keys ${profile.secrets.join(", ")}` : ""}
      </Txt>
      {schedule ? (
        <Txt size={12} tone="muted">
          {schedule.cron} ({schedule.timezone})
          {schedule.enabled && profile.nextRuns.length > 0
            ? ` · next: ${profile.nextRuns.slice(0, 3).map((run) => formatRunTime(run, schedule.timezone)).join(" · ")}`
            : ""}
        </Txt>
      ) : null}
      {schedule && !schedule.enabled && schedule.pausedReason ? (
        <Txt size={12} tone="warning">
          Paused: {schedule.pausedReason}
        </Txt>
      ) : null}
      <Txt size={12} tone="muted">
        {profile.lastRunAt ? `Last run ${ago(profile.lastRunAt)} (${formatRunTime(profile.lastRunAt)})` : "Never run"}
      </Txt>
      <Row gap={6} wrap>
        <Btn small icon="Play" label="Run now" variant="primary" disabled={busy} onPress={onRun} />
        <Btn small icon="Pencil" label="Edit" disabled={busy} onPress={onEdit} />
        {schedule ? (
          <Btn
            small
            icon={schedule.enabled ? "Pause" : "CalendarClock"}
            label={schedule.enabled ? "Pause schedule" : "Resume schedule"}
            disabled={busy}
            onPress={onToggleSchedule}
          />
        ) : null}
        <Btn small icon="Copy" label="Duplicate" variant="ghost" disabled={busy} onPress={onDuplicate} />
        <Btn small icon="Trash2" label="Delete" variant="danger" disabled={busy} onPress={onDelete} />
      </Row>
    </Stack>
  );
}

function RunItem({ run, onOpenAgent }: { run: RunRow; onOpenAgent: (() => void) | null }) {
  return (
    <Stack gap={4} style={{ paddingVertical: 8 }}>
      <Row wrap>
        <Badge label={run.status} tone={RUN_TONE[run.status]} />
        <Txt bold size={13}>
          {run.profile}
        </Txt>
        <Txt size={12} tone="muted">
          {run.projectName} on {run.box} · {formatRunTime(run.startedAt)}
          {run.finishedAt !== null ? ` · ${duration(run)}` : ""}
        </Txt>
        {onOpenAgent ? <Btn small icon="Bot" label="Open agent" variant="ghost" onPress={onOpenAgent} /> : null}
      </Row>
      {run.message ? (
        <Txt size={12} tone="muted" numberOfLines={4} selectable>
          {run.message}
        </Txt>
      ) : null}
    </Stack>
  );
}

export function AutomationsSection({ screen }: { screen: PluginScreenProps }) {
  const profiles = useProfiles();
  const runs = useRuns();
  const boxes = useBoxes();
  const queryClient = useQueryClient();
  const runNow = useRpc(profileRunRpc);
  const setSchedule = useRpc(profileScheduleRpc);
  const duplicate = useRpc(profileDuplicateRpc);
  const remove = useRpc(profileDeleteRpc);
  const { element: confirmElement, confirm } = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showAllRuns, setShowAllRuns] = useState(false);

  const guard = async (key: string, work: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await work();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(null);
      void queryClient.invalidateQueries({ queryKey: keys.profiles });
    }
  };

  const onRun = (profile: ProfileRow) =>
    guard(profile.name, async () => {
      const { jobId } = await runNow({ name: profile.name });
      screen.openScreen({ screenId: SCREEN_JOB, params: { jobId, title: `Run ${profile.name}` } });
    });

  const onToggle = (profile: ProfileRow) =>
    guard(profile.name, async () => {
      const result = await setSchedule({ name: profile.name, enabled: !(profile.schedule?.enabled ?? false) });
      setNotice(result.message);
    });

  const onDuplicate = (profile: ProfileRow) =>
    guard(profile.name, async () => {
      const { profile: copy } = await duplicate({ name: profile.name });
      screen.openScreen({
        screenId: SCREEN_PROFILE,
        params: {
          profile: copy.name,
          fresh: copy.name,
          ...(profile.schedule ? { scheduleFrom: profile.name } : {}),
          notice: `Created ${copy.name} from ${profile.name}. Rename it or change anything below, then Save & prepare.`,
        },
      });
    });

  const onDelete = async (profile: ProfileRow) => {
    const ok = await confirm({
      title: `Delete ${profile.name}?`,
      message: `Delete profile ${profile.name} and its schedule? Its boxes are left alone.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    await guard(profile.name, async () => {
      await remove({ name: profile.name });
    });
  };

  const serverIdForBox = (box: string): string | undefined => boxes.data?.boxes.find((row) => row.name === box)?.host?.serverId ?? undefined;
  const openAgent = (run: RunRow) => {
    const navigation = screen.navigation;
    if (!run.agentId || !navigation) return null;
    const agentId = run.agentId;
    const serverId = serverIdForBox(run.box);
    return () => navigation.openAgent({ agentId, ...(serverId ? { serverId } : {}) });
  };

  const list = profiles.data?.profiles ?? [];
  const runList = runs.data?.runs ?? [];
  const shownRuns = showAllRuns ? runList : runList.slice(0, 15);

  return (
    <Stack gap={12}>
      {confirmElement}
      <SectionTitle trailing={<Btn icon="Plus" label="New profile" variant="primary" onPress={() => screen.openScreen({ screenId: SCREEN_PROFILE })} />}>
        Automation profiles
      </SectionTitle>
      <Txt tone="muted" size={13}>
        A profile describes a job: where it runs, the harness, tools, keys, prompt and schedule. Save & prepare gets the boxes ready; Zipper's scheduler
        then starts runs on time.
      </Txt>
      <ErrorText>{error}</ErrorText>
      {notice ? <Txt tone="muted">{notice}</Txt> : null}
      {profiles.error ? <Banner tone="danger">{message(profiles.error)}</Banner> : null}
      {profiles.isPending ? (
        <Spinner />
      ) : list.length === 0 ? (
        <Card dashed>
          <Txt tone="muted">No profiles yet. Create one to run an agent on a box, by hand or on a schedule.</Txt>
        </Card>
      ) : (
        <Card style={{ paddingVertical: 2, gap: 0 }}>
          {list.map((profile, index) => (
            <View key={profile.name}>
              {index > 0 ? <Divider /> : null}
              <ProfileItem
                profile={profile}
                busy={busy !== null}
                onEdit={() => screen.openScreen({ screenId: SCREEN_PROFILE, params: { profile: profile.name } })}
                onRun={() => void onRun(profile)}
                onToggleSchedule={() => void onToggle(profile)}
                onDuplicate={() => void onDuplicate(profile)}
                onDelete={() => void onDelete(profile)}
              />
            </View>
          ))}
        </Card>
      )}

      <SectionTitle>Recent runs</SectionTitle>
      {runs.error ? <Banner tone="danger">{message(runs.error)}</Banner> : null}
      {runs.isPending ? (
        <Spinner />
      ) : runList.length === 0 ? (
        <Card dashed>
          <Txt tone="muted">No runs yet.</Txt>
        </Card>
      ) : (
        <Card style={{ paddingVertical: 2, gap: 0 }}>
          {shownRuns.map((run, index) => (
            <View key={run.id}>
              {index > 0 ? <Divider /> : null}
              <RunItem run={run} onOpenAgent={openAgent(run)} />
            </View>
          ))}
        </Card>
      )}
      {runList.length > 15 ? (
        <Row>
          <Btn small variant="ghost" label={showAllRuns ? "Show fewer" : `Show all ${runList.length} runs`} onPress={() => setShowAllRuns(!showAllRuns)} />
        </Row>
      ) : null}
    </Stack>
  );
}
