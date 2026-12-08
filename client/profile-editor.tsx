// Profile editor: describe what an automation needs, then Check or
// Save & prepare. Prepare does what it can on each box and lists the rest.
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { BOX_NAME_PATTERN, DEFAULT_SUMMARY_PROMPT, ENV_NAME_PATTERN, HARNESS_CHOICES, PROFILE_NAME_PATTERN, TIERS } from "../shared/constants";
import type { AfterRun, Permissions, Tier } from "../shared/constants";
import { boxActionRpc, prepareStartRpc, profileDeleteRpc } from "../shared/contracts";
import type { NotifyChannel, PrepareInput, Profile } from "../shared/contracts";
import { InfoButton } from "./help";
import { JobPanel } from "./job";
import { NotifySection, fromStored, toStored } from "./notify";
import type { ChannelRow, SummaryState } from "./notify";
import { keys, useBoxes, useCronPreview, useJob, useModels, useProfiles, useProjects, useZipperEvents } from "./rpc";
import { SCREEN_MAIN, message } from "./runtime";
import { SchedulePicker, localTimeZone } from "./schedule";
import { openExternal } from "./web";
import { Banner, Btn, Card, Check, ChipGroup, ErrorText, Field, Input, Page, Row, SelectButton, Spinner, Stack, Themed, Txt, useTheme } from "./ui";

const CUSTOM = "__custom__";
const NEW_BOX = "__new__";

interface TargetRow {
  key: string;
  /** project = a local Paseo project with a git remote; url = a typed repository. */
  source: "project" | "url";
  repo: string;
  projectName: string;
  /** Existing box name, or NEW_BOX with newBoxName. */
  box: string;
  newBoxName: string;
  afterRun: AfterRun;
  /** Wait before pausing, as typed (empty = right away). */
  delayValue: string;
  delayUnit: "minutes" | "hours";
}

interface ToolRow {
  name: string;
  install: string;
}

const AFTER_RUN_OPTIONS: { value: AfterRun; label: string; tip: string }[] = [
  { value: "keep", label: "keep on", tip: "Leave the box on after the run (the idle sweep may still pause it later)" },
  { value: "pause", label: "pause", tip: "Pause the box once the run's agent finishes; billing stops, files are kept" },
  { value: "restore", label: "pause if it was off", tip: "Pause the box after the run only if the run had to wake it; a box that was already on stays on" },
];

function newKey() {
  return Math.random().toString(36).slice(2, 10);
}

function emptyTarget(): TargetRow {
  return { key: newKey(), source: "project", repo: "", projectName: "", box: "", newBoxName: "", afterRun: "keep", delayValue: "", delayUnit: "minutes" };
}

function delayFromMinutes(minutes: number | undefined): { delayValue: string; delayUnit: "minutes" | "hours" } {
  if (!minutes) return { delayValue: "", delayUnit: "minutes" };
  return minutes % 60 === 0 ? { delayValue: String(minutes / 60), delayUnit: "hours" } : { delayValue: String(minutes), delayUnit: "minutes" };
}

function delayMinutes(row: TargetRow): number | null {
  const text = row.delayValue.trim();
  if (text === "") return 0;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) return null;
  const minutes = Math.round(row.delayUnit === "hours" ? value * 60 : value);
  return minutes <= 7 * 24 * 60 ? minutes : null;
}

/** Display name for a typed repository: its last path part without .git. */
function repoName(repo: string): string {
  const last = repo.trim().replace(/\/+$/, "").split(/[/:]/).pop() ?? "";
  return last.replace(/\.git$/, "") || repo.trim();
}

/** Shell forms an agent may meet in a prompt, explained in plain words. */
function explainExpansion(expr: string): { name: string; meaning: string } | null {
  const match = /^\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-+=?])(.*))?\}$|^\$([A-Za-z_][A-Za-z0-9_]*)$/.exec(expr);
  if (match === null) return null;
  const name = match[1] ?? match[4] ?? "";
  const op = match[2];
  const word = match[3] ?? "";
  switch (op) {
    case undefined:
      return { name, meaning: `the value of ${name} (the agent sees it if it prints this)` };
    case ":+":
    case "+":
      return { name, meaning: `"${word}" if ${name} is set, otherwise nothing. Checks the key exists without showing its value` };
    case ":-":
    case "-":
      return { name, meaning: `the value of ${name}, or "${word}" if it is not set` };
    case ":=":
    case "=":
      return { name, meaning: `the value of ${name}; sets it to "${word}" first if it is not set` };
    case ":?":
    case "?":
      return { name, meaning: `the value of ${name}; the command fails with "${word || "not set"}" if it is not set` };
    default:
      return null;
  }
}

/** The first target's box must run for Zipper to read its harnesses and models. */
function BoxOffCallout({ boxName }: { boxName: string }) {
  const boxes = useBoxes();
  const queryClient = useQueryClient();
  const act = useRpc(boxActionRpc);
  const [waking, setWaking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (!boxName) {
    return <Banner tone="warning">Pick a box in the Where step. Models are read from that box.</Banner>;
  }
  const row = boxes.data?.boxes.find((item) => item.name === boxName);
  if (!row) return null;
  const online = row.status === "running" && row.host?.status === "online";
  if (online) return null;
  return (
    <Banner
      tone="warning"
      action={
        row.host ? (
          <Btn
            small
            icon="Power"
            label={waking || row.busy ? "Waking…" : "Wake box"}
            busy={waking || Boolean(row.busy)}
            onPress={() => {
              setWaking(true);
              setNote(null);
              act({ target: boxName, action: "wake" })
                .then(
                  () => setNote("Waking; the model list loads when the box is online (usually under a minute)."),
                  (cause) => setNote(message(cause)),
                )
                .finally(() => {
                  setWaking(false);
                  void queryClient.invalidateQueries({ queryKey: keys.boxes });
                });
            }}
          />
        ) : null
      }
    >
      <Stack gap={4}>
        <Txt tone="warning">
          {`${boxName} is ${row.host ? row.status : "not a Paseo host yet"}. Zipper reads harnesses and models from the box itself, so the lists below stay empty until it is on.`}
        </Txt>
        {note ? <Txt size={12} tone="muted">{note}</Txt> : null}
      </Stack>
    </Banner>
  );
}

/** Inline only when it matters: the prompt uses a variable that is not in the keys list. */
function PromptWarnings({ prompt, secrets }: { prompt: string; secrets: string[] }) {
  const missing = useMemo(() => {
    const declared = new Set(secrets.filter((name) => ENV_NAME_PATTERN.test(name)));
    const names = new Set<string>();
    for (const m of prompt.matchAll(/\$\{[^}]+\}|\$[A-Za-z_][A-Za-z0-9_]*/g)) {
      const explained = explainExpansion(m[0]);
      if (explained && !declared.has(explained.name)) names.add(explained.name);
    }
    return [...names];
  }, [prompt, secrets]);
  if (missing.length === 0) return null;
  return (
    <Txt size={12} tone="warning">
      {missing.map((name) => `$${name}`).join(", ")} {missing.length === 1 ? "is" : "are"} not in the keys list (Agent step), so the box may not have {missing.length === 1 ? "it" : "them"}.
    </Txt>
  );
}

function ModelPicker({ providerId, box, value, onChange }: { providerId: string; box: string; value: string; onChange: (model: string) => void }) {
  const models = useModels(providerId.trim(), box);
  const [custom, setCustom] = useState(false);
  const list = models.data?.models ?? null;
  const known = list?.some((model) => model.id === value) ?? false;
  const showCustom = custom || (value !== "" && list !== null && !known) || models.isError;
  const fallback = list?.find((model) => model.isDefault);
  const options = [
    { value: "", label: models.isPending && providerId.trim() ? "Loading models…" : `Harness default${fallback ? ` (${fallback.label})` : ""}` },
    ...(list ?? []).map((model) => ({ value: model.id, label: model.label, description: model.id })),
    { value: CUSTOM, label: "Custom…", description: "Type any model id the harness accepts" },
  ];
  const note = models.data?.note ?? (models.error ? message(models.error) : null);
  return (
    <Stack gap={6}>
      <SelectButton
        title="Model"
        value={showCustom ? CUSTOM : value}
        options={options}
        searchable={(list?.length ?? 0) > 8}
        onChange={(next) => {
          if (next === CUSTOM) {
            setCustom(true);
            onChange("");
          } else {
            setCustom(false);
            onChange(next);
          }
        }}
      />
      {showCustom ? (
        <Input
          value={value}
          onChangeText={(text) => onChange(text.trim())}
          placeholder={providerId === "claude" ? "e.g. claude-sonnet-5-5" : providerId === "codex" ? "e.g. gpt-5.5" : "model id, e.g. openai/gpt-5.5"}
          mono
        />
      ) : null}
      {note ? (
        <Txt size={12} tone="muted">
          {note}
        </Txt>
      ) : null}
    </Stack>
  );
}

/** Keyed by the profile so opening another one starts from a clean form. */
export function ProfileEditorScreen(props: PluginScreenProps) {
  useZipperEvents();

  return <ProfileEditor key={`${props.params.profile ?? ""}|${props.params.fresh ?? ""}`} {...props} />;
}

function ProfileEditor(props: PluginScreenProps) {
  const { params, openScreen } = props;
  const editing = params.profile ?? "";
  const queryClient = useQueryClient();
  const profiles = useProfiles();
  const projects = useProjects();
  const boxes = useBoxes();
  const prepare = useRpc(prepareStartRpc);
  const deleteProfile = useRpc(profileDeleteRpc);

  const [name, setName] = useState(editing);
  const [description, setDescription] = useState("");
  const [targets, setTargets] = useState<TargetRow[]>([emptyTarget()]);
  const [tier, setTier] = useState<Tier | "">("");
  const [providerId, setProviderId] = useState<string>("claude");
  const [customHarness, setCustomHarness] = useState(false);
  const [model, setModel] = useState("");
  const [permissions, setPermissions] = useState<Permissions | "">("");
  const [tools, setTools] = useState<ToolRow[]>([]);
  const [secrets, setSecrets] = useState<string[]>([]);
  const [prompt, setPrompt] = useState("");
  const [notifyRows, setNotifyRows] = useState<ChannelRow[]>([]);
  const [summary, setSummary] = useState<SummaryState>({ enabled: false, prompt: DEFAULT_SUMMARY_PROMPT });
  const [cron, setCron] = useState("");
  const [timezone, setTimezone] = useState(localTimeZone);
  const [createBox, setCreateBox] = useState(false);
  /** Wizard step: 0 Job, 1 Where, 2 Agent, 3 When, 4 Review. Editing opens on Review. */
  const [step, setStep] = useState(editing ? 4 : 0);
  /** A just-duplicated profile that has not been prepared yet; renaming it replaces it. */
  const [freshCopy, setFreshCopy] = useState<string | null>(params.fresh ?? null);

  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const loaded = useRef<string | null>(null);

  const projectList = projects.data?.projects ?? [];
  const namedBoxes = (boxes.data?.boxes ?? []).filter((row) => row.name);
  const boxNames = new Set(namedBoxes.map((row) => row.name ?? ""));

  // Load the profile once the lists are in.
  useEffect(() => {
    if (!editing || loaded.current === editing || !profiles.data || !boxes.data || !projects.data) return;
    const profile = profiles.data.profiles.find((item) => item.name === editing);
    if (!profile) return;
    loaded.current = editing;
    load(profile, params.scheduleFrom ? profiles.data.profiles.find((item) => item.name === params.scheduleFrom) : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, profiles.data, boxes.data, projects.data]);

  // A new profile starts on the first project that has a git remote.
  useEffect(() => {
    if (editing || !projects.data) return;
    const first = projects.data.projects.find((project) => project.remote);
    if (!first) return;
    setTargets((rows) =>
      rows.length === 1 && !rows[0]!.repo ? [{ ...rows[0]!, source: "project", repo: first.remote ?? "", projectName: first.name }] : rows,
    );
  }, [editing, projects.data]);

  function load(profile: Profile, scheduleSource?: Profile) {
    setName(profile.name);
    setDescription(profile.description ?? "");
    setTier(profile.tier ?? "");
    setTargets(
      profile.targets.map((target) => {
        const project = projectList.find((item) => item.remote === target.repo) ?? projects.data?.projects.find((item) => item.remote === target.repo);
        const exists = (boxes.data?.boxes ?? []).some((row) => row.name === target.box);
        return {
          key: newKey(),
          source: project ? "project" : "url",
          repo: target.repo,
          projectName: target.projectName,
          box: exists ? target.box : NEW_BOX,
          newBoxName: exists ? "" : target.box,
          afterRun: target.afterRun ?? "keep",
          ...delayFromMinutes(target.pauseDelayMinutes),
        } satisfies TargetRow;
      }),
    );
    setProviderId(profile.providerId);
    setCustomHarness(!HARNESS_CHOICES.some((choice) => choice.providerId === profile.providerId));
    setModel(profile.model ?? "");
    setPermissions(profile.permissions ?? "");
    setTools(profile.tools.map((tool) => ({ name: tool.name, install: tool.install ?? "" })));
    setSecrets([...profile.secrets]);
    setPrompt(profile.prompt ?? "");
    setNotifyRows((profile.notify ?? []).map(fromStored));
    setSummary({ enabled: profile.summary?.enabled ?? false, prompt: profile.summary?.prompt ?? DEFAULT_SUMMARY_PROMPT });
    // A copy has no schedule of its own; offer the source's so booking one is a click away.
    const schedule = profile.schedule ?? scheduleSource?.schedule;
    setCron(schedule?.cron ?? "");
    setTimezone(schedule?.timezone ?? localTimeZone());
    setJobId(null);
  }

  const preview = useCronPreview(cron, timezone);
  const firstBox = targets[0] && targets[0].box !== NEW_BOX ? targets[0].box : "";
  const newBoxes = targets.filter((target) => target.box === NEW_BOX && target.newBoxName.trim()).map((target) => target.newBoxName.trim());
  const job = useJob(jobId);
  const running = starting || job.data?.status === "running";

  const updateTarget = (index: number, patch: Partial<TargetRow>) => setTargets(targets.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  const start = (checkOnly: boolean) => {
    setError(null);
    if (!PROFILE_NAME_PATTERN.test(name)) {
      setError("Profile names use lowercase letters, digits and hyphens (max 48), starting with a letter or digit.");
      return;
    }
    const badDelay = targets.findIndex((target) => target.afterRun !== "keep" && delayMinutes(target) === null);
    if (badDelay !== -1) {
      setError(`Target ${badDelay + 1}: the wait before pausing must be a number (at most 7 days).`);
      return;
    }
    const resolved = targets.map((target) => ({
      repo: target.repo.trim(),
      projectName: target.projectName.trim() || repoName(target.repo),
      box: target.box === NEW_BOX ? target.newBoxName.trim() : target.box,
      afterRun: target.afterRun,
      pauseDelayMinutes: target.afterRun === "keep" ? 0 : (delayMinutes(target) ?? 0),
    }));
    const incomplete = resolved.findIndex((target) => !target.repo || !target.box);
    if (incomplete !== -1) {
      setError(`Target ${incomplete + 1}: pick a project (or type a repository URL) and a box (or New box with a name).`);
      return;
    }
    const badBox = resolved.find((target) => !BOX_NAME_PATTERN.test(target.box));
    if (badBox) {
      setError(`"${badBox.box}" is not a valid box name (lowercase letters, digits and hyphens).`);
      return;
    }
    const cleanSecrets = secrets.map((secret) => secret.trim()).filter(Boolean);
    const badSecret = cleanSecrets.find((secret) => !ENV_NAME_PATTERN.test(secret));
    if (badSecret) {
      setError(`"${badSecret}" is not a valid variable name (letters, digits and _, not starting with a digit).`);
      return;
    }
    if (!providerId.trim()) {
      setError("Choose a harness.");
      return;
    }
    if (!permissions && !checkOnly) {
      setError("Choose how permission prompts are handled during unattended runs.");
      return;
    }
    if (cron.trim() && preview.data?.error) {
      setError(`Schedule: ${preview.data.error}`);
      return;
    }
    const storedChannels = notifyRows.map(toStored);
    const badChannel = storedChannels.findIndex((channel) => typeof channel === "string");
    if (badChannel !== -1) {
      setError(`Notification ${badChannel + 1}: ${String(storedChannels[badChannel])}.`);
      return;
    }
    const notifySecrets: Record<string, string | null> = {};
    for (const row of notifyRows) {
      if (row.kind === "paseo") continue;
      if (row.secret === null) notifySecrets[row.id] = null;
      else if (row.secret) notifySecrets[row.id] = row.secret;
    }
    if (cron.trim() && !prompt.trim()) {
      setError("A schedule needs a prompt for each run.");
      return;
    }
    const cleanTools = tools.filter((tool) => tool.name.trim());
    const summaryPrompt = summary.prompt.trim();
    const input: PrepareInput = {
      name,
      description: description.trim(),
      targets: resolved,
      createBox: !checkOnly && createBox && newBoxes.length > 0,
      ...(tier ? { tier } : {}),
      providerId: providerId.trim(),
      ...(model ? { model } : {}),
      ...(permissions ? { permissions } : {}),
      tools: cleanTools.map((tool) => (tool.install.trim() ? `${tool.name.trim()}=${tool.install.trim()}` : tool.name.trim())),
      secrets: cleanSecrets,
      notify: storedChannels.filter((channel): channel is NotifyChannel => typeof channel !== "string"),
      ...(Object.keys(notifySecrets).length ? { notifySecrets } : {}),
      summary: {
        enabled: summary.enabled,
        ...(summaryPrompt && summaryPrompt !== DEFAULT_SUMMARY_PROMPT.trim() ? { prompt: summaryPrompt } : {}),
      },
      ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
      cron: cron.trim(),
      ...(cron.trim() ? { timezone } : {}),
      checkOnly,
    };
    setStarting(true);
    prepare(input)
      .then(
        ({ jobId: id }) => {
          // A fresh copy saved under a new name replaces the auto-named copy.
          if (!checkOnly && freshCopy && freshCopy !== name) {
            const stale = freshCopy;
            deleteProfile({ name: stale }).then(
              () => void queryClient.invalidateQueries({ queryKey: keys.profiles }),
              () => undefined,
            );
          }
          if (!checkOnly) {
            setFreshCopy(null);
            // Secrets typed here are now stored; show them as saved.
            setNotifyRows((rows) =>
              rows.map((row) => (row.secret === null ? { ...row, stored: false, secret: "" } : row.secret ? { ...row, stored: true, secret: "" } : row)),
            );
            void queryClient.invalidateQueries({ queryKey: keys.profiles });
          }
          setJobId(id);
        },
        (cause) => setError(message(cause)),
      )
      .finally(() => setStarting(false));
  };

  const waiting = Boolean(editing) && loaded.current !== editing && (profiles.isPending || boxes.isPending || projects.isPending);
  const missing = Boolean(editing) && profiles.data && !profiles.data.profiles.some((item) => item.name === editing) && loaded.current !== editing;

  const harnessOptions = [
    ...HARNESS_CHOICES.map((choice) => ({ value: choice.providerId as string, label: choice.label })),
    { value: CUSTOM, label: "Other…" },
  ];

  const firstMissing = (): string | null => {
    switch (step) {
      case 0:
        return PROFILE_NAME_PATTERN.test(name) ? null : "Give the profile a name: lowercase letters, digits and hyphens.";
      case 1: {
        const bad = targets.findIndex((target) => !target.repo.trim() || !(target.box === NEW_BOX ? target.newBoxName.trim() : target.box));
        return bad === -1 ? null : `Target ${bad + 1}: pick a repository and a box.`;
      }
      case 2:
        if (!providerId.trim()) return "Choose a harness.";
        return permissions ? null : "Choose how permission prompts are handled.";
      default:
        return null;
    }
  };

  const go = (next: number) => {
    setError(null);
    // Moving forward checks the step you leave; jumping back never blocks.
    if (next > step) {
      const problem = firstMissing();
      if (problem) {
        setError(problem);
        return;
      }
    }
    setStep(Math.max(0, Math.min(STEPS.length - 1, next)));
  };

  const firstBoxRow = (boxes.data?.boxes ?? []).find((row) => row.name === firstBox) ?? null;
  const targetSummary = targets
    .map((target) => `${target.projectName || repoName(target.repo) || "?"} on ${(target.box === NEW_BOX ? target.newBoxName : target.box) || "?"}`)
    .join(", ");
  const harnessLabel = HARNESS_CHOICES.find((choice) => choice.providerId === providerId)?.label ?? (providerId || "not chosen");
  const scheduleLabel = cron.trim() ? `${cron.trim()} (${timezone})` : "No schedule";

  return (
    <Themed theme={props.theme}>
      <Page>
        <Row style={{ justifyContent: "space-between" }} wrap>
          <Txt size={18} bold>
            {editing ? `Edit ${editing}` : "New automation"}
          </Txt>
          <Btn small icon="ArrowLeft" label="Automations" onPress={() => openScreen({ screenId: SCREEN_MAIN, params: { tab: "automations" } })} />
        </Row>
        <StepBar step={step} onPick={(index) => (editing ? (setError(null), setStep(index)) : go(index))} />
        {params.notice ? <Banner tone="accent">{params.notice}</Banner> : null}
        {waiting ? <Spinner /> : null}
        {missing ? <Banner tone="danger">{`Profile ${editing} was not found.`}</Banner> : null}

        {step === 0 ? (
          <Stack gap={16}>
            <Field label="Name" info={<InfoButton help="profileName" />}>
              <Input value={name} onChangeText={(text) => setName(text.toLowerCase())} placeholder="e.g. nightly-report" mono invalid={name !== "" && !PROFILE_NAME_PATTERN.test(name)} />
            </Field>
            <Field label="Description" info={<InfoButton help="description" />}>
              <Input value={description} onChangeText={(text) => setDescription(text.slice(0, 500))} placeholder="What this automation is for" />
            </Field>
            <Field label="Prompt for each run" info={<InfoButton help="prompt" />} hint={<PromptWarnings prompt={prompt} secrets={secrets} />}>
              <Input multiline minHeight={140} value={prompt} onChangeText={setPrompt} placeholder="e.g. Summarize yesterday's errors from the logs and open an issue if any are new." />
            </Field>
          </Stack>
        ) : null}

        {step === 1 ? (
          <Stack gap={16}>
            <Field label="Runs on" info={<InfoButton help="targets" />}>
              <Stack gap={8}>
                {targets.map((target, index) => (
                  <Card key={target.key}>
                    <Row style={{ justifyContent: "space-between" }}>
                      <Txt bold size={13}>
                        Target {index + 1}
                      </Txt>
                      {targets.length > 1 ? (
                        <Btn small icon="X" variant="ghost" accessibilityLabel={`Remove target ${index + 1}`} onPress={() => setTargets(targets.filter((_, i) => i !== index))} />
                      ) : null}
                    </Row>
                    <ChipGroup
                      options={[
                        { value: "project" as const, label: "Paseo project" },
                        { value: "url" as const, label: "Repository URL" },
                      ]}
                      value={target.source}
                      onChange={(source) => updateTarget(index, { source })}
                    />
                    {target.source === "project" ? (
                      <SelectButton
                        title={`Target ${index + 1} project`}
                        value={target.repo}
                        placeholder={projects.isPending ? "Loading projects…" : "Choose a project…"}
                        searchable={projectList.length > 8}
                        options={projectList.map((project) => ({
                          value: project.remote ?? `none:${project.rootPath}`,
                          label: `${project.name}${project.remote ? "" : " (no git remote)"}`,
                          description: project.remote ?? project.rootPath,
                          disabled: !project.remote,
                        }))}
                        onChange={(repo) => {
                          const project = projectList.find((item) => item.remote === repo);
                          updateTarget(index, { repo, projectName: project?.name ?? repoName(repo) });
                        }}
                      />
                    ) : (
                      <Stack gap={6}>
                        <Input value={target.repo} onChangeText={(repo) => updateTarget(index, { repo: repo.trim() })} placeholder="https://github.com/you/infra.git" keyboardType="url" mono />
                        <Input value={target.projectName} onChangeText={(projectName) => updateTarget(index, { projectName })} placeholder={`Display name (${repoName(target.repo) || "repository name"})`} />
                      </Stack>
                    )}
                    {target.source === "project" && projectList.length > 0 && !projectList.some((project) => project.remote) ? (
                      <Txt size={12} tone="warning">
                        None of your Paseo projects has a git remote. Use Repository URL.
                      </Txt>
                    ) : null}
                    <SelectButton
                      title={`Target ${index + 1} box`}
                      value={target.box}
                      placeholder={boxes.isPending ? "Loading boxes…" : "Choose a box…"}
                      searchable={namedBoxes.length > 8}
                      options={[
                        ...namedBoxes.map((row) => ({
                          value: row.name ?? "",
                          label: row.name ?? "",
                          description: `${row.status}, ${row.tier ?? "?"}${row.host ? "" : " · not a Paseo host yet"}`,
                        })),
                        { value: NEW_BOX, label: "New box…" },
                      ]}
                      onChange={(box) => updateTarget(index, { box })}
                    />
                    {target.box === NEW_BOX ? (
                      <Input
                        value={target.newBoxName}
                        onChangeText={(text) => updateTarget(index, { newBoxName: text.toLowerCase() })}
                        placeholder="new box name, e.g. nightly-runner"
                        accessibilityLabel={`Target ${index + 1} new box name`}
                        mono
                      />
                    ) : null}
                    <Row gap={4}>
                      <Txt tone="muted" size={13}>
                        After the run
                      </Txt>
                      <InfoButton help="afterRun" />
                    </Row>
                    <ChipGroup options={AFTER_RUN_OPTIONS} value={target.afterRun} onChange={(afterRun) => updateTarget(index, { afterRun })} />
                    {target.afterRun !== "keep" ? (
                      <Row wrap>
                        <Txt tone="muted" size={13}>
                          Wait
                        </Txt>
                        <Input
                          value={target.delayValue}
                          onChangeText={(text) => updateTarget(index, { delayValue: text.replace(/[^0-9.]/g, "") })}
                          placeholder="0"
                          keyboardType="numeric"
                          accessibilityLabel={`Target ${index + 1}: wait before pausing`}
                          invalid={delayMinutes(target) === null}
                          style={{ width: 70 }}
                        />
                        <ChipGroup
                          options={[
                            { value: "minutes" as const, label: "min" },
                            { value: "hours" as const, label: "hours" },
                          ]}
                          value={target.delayUnit}
                          onChange={(delayUnit) => updateTarget(index, { delayUnit })}
                        />
                        <Txt tone="muted" size={13}>
                          before pausing
                        </Txt>
                      </Row>
                    ) : null}
                  </Card>
                ))}
                <Row>
                  <Btn
                    small
                    icon="Plus"
                    label="Add target"
                    onPress={() => {
                      const last = targets[targets.length - 1];
                      setTargets([
                        ...targets,
                        {
                          ...emptyTarget(),
                          source: last?.source ?? "project",
                          repo: last?.repo ?? "",
                          projectName: last?.projectName ?? "",
                          afterRun: last?.afterRun ?? "keep",
                          delayValue: last?.delayValue ?? "",
                          delayUnit: last?.delayUnit ?? "minutes",
                        },
                      ]);
                    }}
                  />
                </Row>
              </Stack>
            </Field>
            {newBoxes.length > 0 ? (
              <>
                <Field label="Tier for new boxes" info={<InfoButton help="tier" />}>
                  <ChipGroup
                    options={[{ value: "" as const, label: "Default" }, ...TIERS.map((value) => ({ value, label: value }))]}
                    value={tier}
                    onChange={setTier}
                  />
                </Field>
                <Check
                  checked={createBox}
                  onChange={setCreateBox}
                  label={`Create ${newBoxes.join(", ")} if ${newBoxes.length === 1 ? "it doesn't" : "they don't"} exist`}
                  hint="Each new box uses one of your Zipbox box names, which counts toward your limit even after the box is deleted."
                />
              </>
            ) : null}
          </Stack>
        ) : null}

        {step === 2 ? (
          <Stack gap={16}>
            <BoxOffCallout boxName={firstBox} />
            <Field label="Harness" info={<InfoButton help="harness" />}>
              <Stack gap={6}>
                <ChipGroup
                  options={harnessOptions}
                  value={customHarness ? CUSTOM : providerId}
                  onChange={(value) => {
                    if (value === CUSTOM) {
                      setCustomHarness(true);
                    } else {
                      setCustomHarness(false);
                      setProviderId(value);
                    }
                    setModel("");
                  }}
                />
                {customHarness ? <Input value={providerId} onChangeText={(text) => setProviderId(text.trim())} placeholder="Paseo provider id, e.g. gemini" mono /> : null}
              </Stack>
            </Field>
            <Field label="Model" info={<InfoButton help="model" />}>
              <ModelPicker providerId={providerId} box={firstBox} value={model} onChange={setModel} />
            </Field>
            <Field label="Permission prompts" info={<InfoButton help="permissions" />}>
              <Stack gap={8}>
                <ChipGroup
                  options={[
                    { value: "skip" as const, label: "Skip all" },
                    { value: "settings" as const, label: "Settings only" },
                  ]}
                  value={permissions || ("" as Permissions)}
                  onChange={(value) => setPermissions(value)}
                />
                {permissions === "skip" ? <Banner tone="danger">The agent can do anything on the box without asking.</Banner> : null}
              </Stack>
            </Field>
            <Field label="Tools on the box" info={<InfoButton help="tools" />}>
              <Stack gap={6}>
                {tools.map((tool, index) => (
                  <Row key={index} wrap>
                    <View style={{ width: 140 }}>
                      <Input
                        value={tool.name}
                        onChangeText={(text) => setTools(tools.map((row, i) => (i === index ? { ...row, name: text.trim() } : row)))}
                        placeholder="jq"
                        accessibilityLabel={`Tool ${index + 1} command`}
                        mono
                      />
                    </View>
                    <View style={{ flex: 1, minWidth: 180 }}>
                      <Input
                        value={tool.install}
                        onChangeText={(text) => setTools(tools.map((row, i) => (i === index ? { ...row, install: text } : row)))}
                        placeholder="install command (optional)"
                        accessibilityLabel={`Tool ${index + 1} install command`}
                        mono
                      />
                    </View>
                    <Btn small icon="X" variant="ghost" accessibilityLabel={`Remove ${tool.name || "this tool"}`} onPress={() => setTools(tools.filter((_, i) => i !== index))} />
                  </Row>
                ))}
                <Row>
                  <Btn small icon="Plus" label="Add tool" onPress={() => setTools([...tools, { name: "", install: "" }])} />
                </Row>
              </Stack>
            </Field>
            <Field label="Keys the job reads" info={<InfoButton help="keys" />}>
              <Stack gap={6}>
                <Banner
                  tone="accent"
                  action={
                    firstBoxRow ? <Btn small icon="ExternalLink" label="Open in Zipbox" onPress={() => void openExternal(firstBoxRow.url)} /> : null
                  }
                >
                  {`Set each key's value in Zipbox, on every box this job runs on (box → API keys). Zipper only checks that the keys exist; it never sees or stores the values.`}
                </Banner>
                {secrets.map((secret, index) => (
                  <Row key={index}>
                    <View style={{ flex: 1 }}>
                      <Input
                        value={secret}
                        onChangeText={(text) => setSecrets(secrets.map((row, i) => (i === index ? text.trim().toUpperCase() : row)))}
                        placeholder="TAVILY_API_KEY"
                        accessibilityLabel={`Key ${index + 1} name`}
                        invalid={secret !== "" && !ENV_NAME_PATTERN.test(secret)}
                        mono
                      />
                    </View>
                    <Btn small icon="X" variant="ghost" accessibilityLabel={`Remove ${secret || "this key"}`} onPress={() => setSecrets(secrets.filter((_, i) => i !== index))} />
                  </Row>
                ))}
                <Row>
                  <Btn small icon="Plus" label="Add key" onPress={() => setSecrets([...secrets, ""])} />
                </Row>
              </Stack>
            </Field>
          </Stack>
        ) : null}

        {step === 3 ? (
          <Stack gap={16}>
            <Field label="Schedule" info={<InfoButton help="schedule" />}>
              <SchedulePicker value={cron} onChange={setCron} timezone={timezone} onTimezoneChange={setTimezone} />
            </Field>
            <Field label="Notify" info={<InfoButton help="notify" />}>
              <NotifySection rows={notifyRows} profileName={name} onChange={setNotifyRows} summary={summary} onSummaryChange={setSummary} />
            </Field>
          </Stack>
        ) : null}

        {step === 4 ? (
          <Stack gap={12}>
            <Card>
              <ReviewRow label="Job" value={name || "unnamed"} detail={description || prompt.slice(0, 80)} onPress={() => setStep(0)} />
              <ReviewRow label="Runs on" value={targetSummary} onPress={() => setStep(1)} />
              <ReviewRow
                label="Agent"
                value={`${harnessLabel}${model ? ` · ${model}` : ""}`}
                detail={permissions === "skip" ? "Skip all permission prompts" : permissions === "settings" ? "Only what settings allow" : "Permissions not chosen"}
                danger={permissions === "skip"}
                onPress={() => setStep(2)}
              />
              <ReviewRow
                label="Needs"
                value={[tools.filter((tool) => tool.name.trim()).map((tool) => tool.name.trim()).join(", "), secrets.filter(Boolean).join(", ")].filter(Boolean).join(" · ") || "Nothing extra"}
                onPress={() => setStep(2)}
              />
              <ReviewRow label="When" value={scheduleLabel} onPress={() => setStep(3)} />
              <ReviewRow
                label="Notify"
                value={notifyRows.length ? `${notifyRows.length} channel${notifyRows.length === 1 ? "" : "s"}${summary.enabled ? " · AI summary" : ""}` : "No notifications"}
                onPress={() => setStep(3)}
                last
              />
            </Card>
            <Card>
              <Row gap={4}>
                <Txt bold>Verify setup</Txt>
              </Row>
              <Txt size={13} tone="muted">
                Checks every box for this job: repository, harness and sign-in, permissions, tools and keys. A paused box is woken to look and paused again afterwards. Nothing else changes and nothing is saved.
              </Txt>
              <Row gap={4}>
                <Txt bold>{cron.trim() ? "Save & schedule" : "Save & prepare"}</Txt>
                <InfoButton help="prepare" />
              </Row>
              <Txt size={13} tone="muted">
                Saves the profile and sets each box up: wakes or adds it, clones the repository, installs the harness and tools. Whatever it can't do is listed for you.
              </Txt>
            </Card>
            {jobId ? <JobPanel jobId={jobId} /> : null}
          </Stack>
        ) : null}

        <ErrorText>{error}</ErrorText>
        <Row style={{ justifyContent: "space-between" }} wrap>
          <Btn icon="ArrowLeft" label="Back" disabled={step === 0 || running} onPress={() => go(step - 1)} />
          {step < STEPS.length - 1 ? (
            <Btn variant="primary" label={`Next: ${STEPS[step + 1]}`} onPress={() => go(step + 1)} />
          ) : (
            <Row>
              <Btn icon="ListChecks" label="Verify setup" disabled={running} onPress={() => start(true)} />
              <Btn variant="primary" icon="Rocket" label={cron.trim() ? "Save & schedule" : "Save & prepare"} busy={running} onPress={() => start(false)} />
            </Row>
          )}
        </Row>
      </Page>
    </Themed>
  );
}

const STEPS = ["Job", "Where", "Agent", "When", "Review"] as const;

function StepBar({ step, onPick }: { step: number; onPick: (index: number) => void }) {
  const theme = useTheme();
  return (
    <Row gap={6}>
      {STEPS.map((label, index) => (
        <Pressable
          key={label}
          accessibilityRole="button"
          accessibilityLabel={`Step ${index + 1}: ${label}`}
          accessibilityState={{ selected: index === step }}
          onPress={() => onPick(index)}
          style={{ flex: 1, gap: 4 }}
        >
          <View style={{ height: 4, borderRadius: 2, backgroundColor: index <= step ? theme.colors.accent : theme.colors.border, opacity: index < step ? 0.6 : 1 }} />
          <Txt size={12} bold={index === step} tone={index === step ? "default" : "muted"}>
            {label}
          </Txt>
        </Pressable>
      ))}
    </Row>
  );
}

function ReviewRow({
  label,
  value,
  detail,
  danger,
  last,
  onPress,
}: {
  label: string;
  value: string;
  detail?: string;
  danger?: boolean;
  last?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Edit ${label}`}
      onPress={onPress}
      style={{ flexDirection: "row", gap: 12, paddingVertical: 10, borderBottomWidth: last ? 0 : 1, borderBottomColor: theme.colors.border }}
    >
      <Txt tone="muted" style={{ width: 70 }}>
        {label}
      </Txt>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt>{value}</Txt>
        {detail ? (
          <Txt size={12} tone={danger ? "danger" : "muted"} numberOfLines={2}>
            {detail}
          </Txt>
        ) : null}
      </View>
      <Txt tone="muted">›</Txt>
    </Pressable>
  );
}
