// Shows a background job (prepare, run, box create/wake): progress while it
// runs, then one report per target with what is done and what is left.
import { useState } from "react";
import { Pressable, View } from "react-native";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { JobDto, PreflightReport, PreflightStep } from "../shared/contracts";
import { useJob, useZipperEvents } from "./rpc";
import { message } from "./runtime";
import { Btn, Card, ErrorText, Page, Row, Spinner, Stack, Themed, Txt, toneColor, useTheme } from "./ui";
import type { Tone } from "./ui";
import { openExternal } from "./web";

const STATUS_STYLE: Record<PreflightStep["status"], { icon: string; tone: Tone; text: string }> = {
  ok: { icon: "Check", tone: "success", text: "Already in place" },
  done: { icon: "Sparkles", tone: "success", text: "Done for you" },
  needed: { icon: "CircleAlert", tone: "warning", text: "You need to do this" },
  warn: { icon: "TriangleAlert", tone: "warning", text: "Warning" },
  skipped: { icon: "Minus", tone: "muted", text: "Skipped" },
};

function StepRow({ step }: { step: PreflightStep }) {
  const theme = useTheme();
  const style = STATUS_STYLE[step.status];
  return (
    <View style={{ flexDirection: "row", gap: 10, paddingVertical: 8, alignItems: "flex-start" }}>
      <View accessibilityLabel={style.text} style={{ marginTop: 2 }}>
        <Icon name={style.icon} size={16} color={toneColor(theme, style.tone)} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt bold>{step.label}</Txt>
        {step.detail ? (
          <Txt size={12} tone="muted" selectable>
            {step.detail}
          </Txt>
        ) : null}
        {step.todo && (step.status === "needed" || step.status === "warn") ? (
          <Txt size={13} selectable>
            {step.todo}
          </Txt>
        ) : null}
      </View>
      {step.url ? <Btn small icon="ExternalLink" label="Open box" onPress={() => void openExternal(step.url ?? "")} /> : null}
    </View>
  );
}

function ReportCard({ report }: { report: PreflightReport }) {
  const theme = useTheme();
  const needed = report.steps.filter((step) => step.status === "needed");
  const rest = report.steps.filter((step) => step.status !== "needed");
  const [open, setOpen] = useState(needed.length === 0 && rest.length < 6);
  return (
    <Card>
      <Row wrap>
        <Icon name={report.ready ? "CircleCheck" : "CircleAlert"} size={16} color={report.ready ? theme.colors.statusSuccess : theme.colors.statusWarning} />
        <Txt bold>
          {report.ready ? "Ready to run" : `${needed.length} thing${needed.length === 1 ? "" : "s"} to do before this can run`}
        </Txt>
        {report.box ? (
          report.boxUrl ? (
            <Pressable accessibilityRole="link" onPress={() => void openExternal(report.boxUrl ?? "")}>
              <Txt tone="muted" style={{ textDecorationLine: "underline" }}>
                · box {report.box}
              </Txt>
            </Pressable>
          ) : (
            <Txt tone="muted">· box {report.box}</Txt>
          )
        ) : null}
      </Row>
      {needed.map((step) => (
        <StepRow key={step.id} step={step} />
      ))}
      {rest.length > 0 ? (
        <Pressable accessibilityRole="button" onPress={() => setOpen(!open)}>
          <Row gap={4}>
            <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
            <Txt tone="muted" size={13}>
              {rest.filter((step) => step.status === "done").length} done for you, {rest.filter((step) => step.status === "ok").length} already in place
              {rest.some((step) => step.status === "warn" || step.status === "skipped")
                ? `, ${rest.filter((step) => step.status === "warn" || step.status === "skipped").length} other`
                : ""}
            </Txt>
          </Row>
        </Pressable>
      ) : null}
      {open ? rest.map((step) => <StepRow key={step.id} step={step} />) : null}
    </Card>
  );
}

const RUNNING_TEXT: Record<JobDto["kind"], string> = {
  prepare: "Preparing the box… this can take a few minutes when tools are installed.",
  run: "Starting the run…",
  box: "Working on the box… creating or waking a box can take a few minutes.",
};

export function JobView({ job }: { job: JobDto }) {
  const theme = useTheme();
  if (job.status === "running") {
    return (
      <Card>
        <Row>
          <Spinner />
          <Txt bold style={{ flex: 1 }}>
            {job.title ? `${job.title}: ` : ""}
            {RUNNING_TEXT[job.kind]}
          </Txt>
        </Row>
        <Stack gap={2}>
          {job.progress.length === 0 ? (
            <Txt mono size={12} tone="muted">
              Starting…
            </Txt>
          ) : null}
          {job.progress.slice(-12).map((line, index) => (
            <Txt key={index} mono size={12} tone="muted" selectable>
              {line}
            </Txt>
          ))}
        </Stack>
      </Card>
    );
  }
  if (job.status === "failed") {
    return (
      <Card style={{ borderColor: theme.colors.statusDanger }}>
        <Txt tone="danger" selectable>
          {job.title || "Job"} failed: {job.error ?? "unknown error"}
        </Txt>
        {job.progress.length > 0 ? <ProgressLog lines={job.progress} /> : null}
      </Card>
    );
  }
  const multi = job.reports.length > 1;
  const readyCount = job.reports.filter((report) => report.ready).length;
  return (
    <Stack gap={10}>
      {multi ? (
        <Row>
          <Icon name={job.ready ? "CircleCheck" : "CircleAlert"} size={16} color={job.ready ? theme.colors.statusSuccess : theme.colors.statusWarning} />
          <Txt bold>{job.ready ? `All ${job.reports.length} targets are ready` : `${readyCount} of ${job.reports.length} targets ready`}</Txt>
        </Row>
      ) : null}
      {job.reports.length === 0 ? (
        <Card>
          <Row>
            <Icon name="CircleCheck" size={16} color={theme.colors.statusSuccess} />
            <Txt bold>{job.title ? `${job.title}: done` : "Done"}</Txt>
          </Row>
          {job.progress.length > 0 ? <ProgressLog lines={job.progress} /> : null}
        </Card>
      ) : (
        job.reports.map((report, index) => <ReportCard key={`${report.box}-${index}`} report={report} />)
      )}
      {job.note ? <Txt selectable>{job.note}</Txt> : null}
    </Stack>
  );
}

function ProgressLog({ lines }: { lines: string[] }) {
  const [open, setOpen] = useState(false);
  const theme = useTheme();
  return (
    <Stack gap={2}>
      <Pressable accessibilityRole="button" onPress={() => setOpen(!open)}>
        <Row gap={4}>
          <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
          <Txt tone="muted" size={12}>
            {open ? "Hide" : "Show"} progress ({lines.length} lines)
          </Txt>
        </Row>
      </Pressable>
      {open
        ? lines.map((line, index) => (
            <Txt key={index} mono size={12} tone="muted" selectable>
              {line}
            </Txt>
          ))
        : null}
    </Stack>
  );
}

/** Loads and follows a job by id. */
export function JobPanel({ jobId, onDismiss }: { jobId: string; onDismiss?: () => void }) {
  const job = useJob(jobId);
  return (
    <Stack gap={8}>
      {job.data ? <JobView job={job.data} /> : job.error ? <ErrorText>{message(job.error)}</ErrorText> : <Spinner />}
      {onDismiss && job.data && job.data.status !== "running" ? (
        <Row>
          <Btn small variant="ghost" label="Dismiss" onPress={onDismiss} />
        </Row>
      ) : null}
    </Stack>
  );
}

/** Screen for one job, opened after Run now or from the Command Center. */
export function JobScreen(props: PluginScreenProps) {
  useZipperEvents();
  const jobId = props.params.jobId ?? "";
  return (
    <Themed theme={props.theme}>
      <Page>
        <Row style={{ justifyContent: "space-between" }} wrap>
          <Txt size={16} bold>
            {props.params.title || "Job"}
          </Txt>
          <Btn small icon="ArrowLeft" label="Automations" onPress={() => props.openScreen({ screenId: "zipper", params: { tab: "automations" } })} />
        </Row>
        {jobId ? <JobPanel jobId={jobId} /> : <ErrorText>No job to show.</ErrorText>}
      </Page>
    </Themed>
  );
}
