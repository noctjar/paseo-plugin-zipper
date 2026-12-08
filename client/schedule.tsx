// Schedule picker that writes a 5-field cron expression, with a plain-language
// summary and the next run times (from the server). Raw cron stays available.
import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { useCronPreview } from "./rpc";
import { message } from "./runtime";
import { Card, Chip, ChipGroup, Input, Row, SelectButton, Stack, Txt } from "./ui";

type Mode = "none" | "interval" | "daily" | "weekly" | "monthly" | "custom";

const DAYS = [
  { value: 1, short: "Mon", long: "Monday" },
  { value: 2, short: "Tue", long: "Tuesday" },
  { value: 3, short: "Wed", long: "Wednesday" },
  { value: 4, short: "Thu", long: "Thursday" },
  { value: 5, short: "Fri", long: "Friday" },
  { value: 6, short: "Sat", long: "Saturday" },
  { value: 0, short: "Sun", long: "Sunday" },
];
const MINUTE_STEPS = [5, 10, 15, 20, 30];
const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12];
const DAY_SETS: { label: string; days: number[] }[] = [
  { label: "Mon / Wed / Fri", days: [1, 3, 5] },
  { label: "Tue / Thu", days: [2, 4] },
  { label: "Weekdays", days: [1, 2, 3, 4, 5] },
  { label: "Weekends", days: [0, 6] },
];
const MODES: { value: Mode; label: string }[] = [
  { value: "none", label: "No schedule" },
  { value: "interval", label: "Every few minutes / hours" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Specific days" },
  { value: "monthly", label: "Monthly" },
  { value: "custom", label: "Custom (cron)" },
];

function sameDays(a: number[], b: number[]) {
  return a.length === b.length && [...a].sort().join() === [...b].sort().join();
}

interface SimpleState {
  mode: Mode;
  every: number;
  unit: "minutes" | "hours";
  time: string; // HH:MM
  dailyDays: "all" | "weekdays" | "weekends";
  weekDays: number[];
  monthDay: number;
  custom: string;
}

const DEFAULT_STATE: SimpleState = {
  mode: "none",
  every: 1,
  unit: "hours",
  time: "06:00",
  dailyDays: "all",
  weekDays: [1],
  monthDay: 1,
  custom: "",
};

function splitTime(time: string) {
  const [h, m] = time.split(":").map(Number);
  return { h: h ?? 0, m: m ?? 0 };
}

function toCron(state: SimpleState): string {
  const { h, m } = splitTime(state.time);
  switch (state.mode) {
    case "none":
      return "";
    case "interval":
      return state.unit === "minutes" ? `*/${state.every} * * * *` : state.every === 1 ? "0 * * * *" : `0 */${state.every} * * *`;
    case "daily": {
      const dow = state.dailyDays === "weekdays" ? "1-5" : state.dailyDays === "weekends" ? "0,6" : "*";
      return `${m} ${h} * * ${dow}`;
    }
    case "weekly": {
      const days = [...state.weekDays].sort((a, b) => a - b);
      return `${m} ${h} * * ${days.length ? days.join(",") : "1"}`;
    }
    case "monthly":
      return `${m} ${h} ${state.monthDay} * *`;
    case "custom":
      return state.custom.trim();
  }
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Recognize the expressions the simple modes produce; anything else is custom. */
function fromCron(expr: string): SimpleState {
  const value = expr.trim();
  if (value === "") return { ...DEFAULT_STATE };
  const f = value.split(/\s+/);
  const base = { ...DEFAULT_STATE, custom: value };
  if (f.length !== 5) return { ...base, mode: "custom" };
  const [mi, ho, dom, mon, dow] = f as [string, string, string, string, string];
  let match: RegExpExecArray | null;
  if ((match = /^\*\/(\d+)$/.exec(mi)) && ho === "*" && dom === "*" && mon === "*" && dow === "*" && MINUTE_STEPS.includes(Number(match[1]))) {
    return { ...base, mode: "interval", unit: "minutes", every: Number(match[1]) };
  }
  if (mi === "0" && dom === "*" && mon === "*" && dow === "*") {
    if (ho === "*") return { ...base, mode: "interval", unit: "hours", every: 1 };
    if ((match = /^\*\/(\d+)$/.exec(ho)) && HOUR_STEPS.includes(Number(match[1]))) {
      return { ...base, mode: "interval", unit: "hours", every: Number(match[1]) };
    }
  }
  if (!/^\d+$/.test(mi) || !/^\d+$/.test(ho) || mon !== "*") return { ...base, mode: "custom" };
  const time = `${pad(Number(ho))}:${pad(Number(mi))}`;
  if (Number(ho) > 23 || Number(mi) > 59) return { ...base, mode: "custom" };
  if (dom === "*") {
    if (dow === "*") return { ...base, mode: "daily", time, dailyDays: "all" };
    if (dow === "1-5") return { ...base, mode: "daily", time, dailyDays: "weekdays" };
    if (dow === "0,6" || dow === "6,0") return { ...base, mode: "daily", time, dailyDays: "weekends" };
    if (/^[0-6](,[0-6])*$/.test(dow)) return { ...base, mode: "weekly", time, weekDays: dow.split(",").map(Number) };
    return { ...base, mode: "custom" };
  }
  if (/^\d+$/.test(dom) && dow === "*" && Number(dom) >= 1 && Number(dom) <= 28) {
    return { ...base, mode: "monthly", time, monthDay: Number(dom) };
  }
  return { ...base, mode: "custom" };
}

function ordinal(n: number) {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]!);
}

function describe(state: SimpleState): string {
  const time = state.time;
  switch (state.mode) {
    case "none":
      return "Not scheduled: prepare only, run it yourself";
    case "interval":
      return state.every === 1 ? `Every ${state.unit === "minutes" ? "minute" : "hour"}, on the hour` : `Every ${state.every} ${state.unit}`;
    case "daily":
      return state.dailyDays === "weekdays" ? `Weekdays at ${time}` : state.dailyDays === "weekends" ? `Weekends at ${time}` : `Every day at ${time}`;
    case "weekly": {
      const names = DAYS.filter((day) => state.weekDays.includes(day.value)).map((day) => day.long);
      if (names.length === 0) return `Every Monday at ${time}`;
      const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
      return `Every ${list} at ${time}`;
    }
    case "monthly":
      return `On the ${ordinal(state.monthDay)} of every month at ${time}`;
    case "custom":
      return "Custom cron expression";
  }
}

/** Plain-language summary of a cron expression, for lists. */
export function summarizeCron(expr: string): string {
  const state = fromCron(expr);
  return state.mode === "custom" ? `cron ${expr.trim()}` : describe(state);
}

export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function allTimeZones(current: string): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  let zones: string[] = [];
  try {
    zones = intl.supportedValuesOf ? intl.supportedValuesOf("timeZone") : [];
  } catch {
    zones = [];
  }
  if (!zones.includes("UTC")) zones = ["UTC", ...zones];
  return zones.includes(current) ? zones : [current, ...zones];
}

/** Formats epoch milliseconds in a time zone; falls back to the device zone. */
export function formatRunTime(ms: number, timeZone?: string): string {
  const options: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
  try {
    return new Intl.DateTimeFormat(undefined, timeZone ? { ...options, timeZone } : options).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

/** HH:MM field that only reports valid times. */
function TimeInput({ value, onChange }: { value: string; onChange: (time: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const valid = (t: string) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
    return m !== null && Number(m[1]) <= 23 && Number(m[2]) <= 59;
  };
  return (
    <Input
      value={text}
      invalid={!valid(text)}
      onChangeText={(next) => {
        setText(next);
        if (valid(next)) {
          const { h, m } = splitTime(next.trim());
          onChange(`${pad(h)}:${pad(m)}`);
        }
      }}
      placeholder="HH:MM"
      accessibilityLabel="Time (24-hour, HH:MM)"
      mono
      style={{ width: 80 }}
    />
  );
}

export function SchedulePicker({
  value,
  onChange,
  timezone,
  onTimezoneChange,
}: {
  value: string;
  onChange: (cron: string) => void;
  timezone: string;
  onTimezoneChange: (zone: string) => void;
}) {
  const [state, setState] = useState<SimpleState>(() => fromCron(value));
  // A profile loaded from outside replaces the picker state.
  useEffect(() => {
    if (toCron(state) !== value.trim()) setState(fromCron(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const update = (patch: Partial<SimpleState>) => {
    const next = { ...state, ...patch };
    setState(next);
    onChange(toCron(next));
  };

  const cron = toCron(state);
  const preview = useCronPreview(cron, timezone);
  const zones = useMemo(() => allTimeZones(timezone), [timezone]);
  const previewError = preview.data?.error ?? (preview.error ? message(preview.error) : null);
  const runs = preview.data && !preview.data.error ? preview.data.next : [];

  return (
    <Stack gap={10}>
      <ChipGroup
        options={MODES}
        value={state.mode}
        onChange={(mode) => update({ mode, custom: mode === "custom" ? cron || state.custom || "0 6 * * *" : state.custom })}
      />

      {state.mode === "interval" ? (
        <Row wrap>
          <Txt>Every</Txt>
          <ChipGroup
            options={(state.unit === "minutes" ? MINUTE_STEPS : HOUR_STEPS).map((n) => ({ value: n, label: String(n) }))}
            value={state.every}
            onChange={(every) => update({ every })}
          />
          <ChipGroup
            options={[
              { value: "minutes" as const, label: "minutes" },
              { value: "hours" as const, label: "hours" },
            ]}
            value={state.unit}
            onChange={(unit) => update({ unit, every: unit === "minutes" ? 15 : 1 })}
          />
        </Row>
      ) : null}

      {state.mode === "daily" ? (
        <Row wrap>
          <ChipGroup
            options={[
              { value: "all" as const, label: "Every day" },
              { value: "weekdays" as const, label: "Weekdays (Mon–Fri)" },
              { value: "weekends" as const, label: "Weekends (Sat–Sun)" },
            ]}
            value={state.dailyDays}
            onChange={(dailyDays) => update({ dailyDays })}
          />
          <Txt>at</Txt>
          <TimeInput value={state.time} onChange={(time) => update({ time })} />
        </Row>
      ) : null}

      {state.mode === "weekly" ? (
        <Stack gap={8}>
          <Row gap={6} wrap>
            <Txt size={12} tone="muted">
              Pick one or more days, or:
            </Txt>
            {DAY_SETS.map((set) => (
              <Chip key={set.label} label={set.label} selected={sameDays(state.weekDays, set.days)} onPress={() => update({ weekDays: [...set.days] })} />
            ))}
          </Row>
          <Row wrap>
            <Row gap={4} wrap>
              {DAYS.map((day) => {
                const on = state.weekDays.includes(day.value);
                return (
                  <Chip
                    key={day.value}
                    label={day.short}
                    selected={on}
                    onPress={() => update({ weekDays: on ? state.weekDays.filter((d) => d !== day.value) : [...state.weekDays, day.value] })}
                  />
                );
              })}
            </Row>
            <Txt>at</Txt>
            <TimeInput value={state.time} onChange={(time) => update({ time })} />
          </Row>
        </Stack>
      ) : null}

      {state.mode === "monthly" ? (
        <Row wrap>
          <Txt>On the</Txt>
          <View style={{ width: 110 }}>
            <SelectButton
              title="Day of the month"
              value={String(state.monthDay)}
              options={Array.from({ length: 28 }, (_, i) => ({ value: String(i + 1), label: ordinal(i + 1) }))}
              onChange={(day) => update({ monthDay: Number(day) })}
            />
          </View>
          <Txt>at</Txt>
          <TimeInput value={state.time} onChange={(time) => update({ time })} />
        </Row>
      ) : null}

      {state.mode === "custom" ? (
        <Stack gap={4}>
          <Input
            value={state.custom}
            onChangeText={(custom) => update({ custom })}
            placeholder="minute hour day month weekday, e.g. 30 7 * * 1-5"
            accessibilityLabel="Cron expression"
            invalid={Boolean(previewError)}
            mono
          />
          <Txt size={12} tone="muted">
            Fields: minute (0–59) · hour (0–23) · day of month (1–31) · month (1–12) · weekday (0–6, Sun=0). * = any, */15 = every 15, 1-5 = range, 1,3 =
            list.
          </Txt>
        </Stack>
      ) : null}

      {state.mode !== "none" ? (
        <Row wrap>
          <Txt tone="muted">Time zone</Txt>
          <View style={{ flex: 1, minWidth: 200, maxWidth: 320 }}>
            <SelectButton
              title="Time zone"
              value={timezone}
              options={zones.map((zone) => ({ value: zone, label: zone }))}
              onChange={onTimezoneChange}
              searchable
            />
          </View>
        </Row>
      ) : null}

      <Card style={{ paddingVertical: 8 }}>
        <Txt bold size={13}>
          {state.mode === "custom" && !previewError && cron ? `Custom: ${cron}` : describe(state)}
        </Txt>
        {previewError ? (
          <Txt size={12} tone="danger">
            {previewError}
          </Txt>
        ) : null}
        {runs.length > 0 ? (
          <Txt size={12} tone="muted">
            Next runs: {runs.slice(0, 3).map((run) => formatRunTime(run, timezone)).join(" · ")}
            {state.mode !== "custom" ? ` · cron ${cron}` : ""}
          </Txt>
        ) : null}
        {cron && preview.data && !preview.data.error && runs.length === 0 ? (
          <Txt size={12} tone="warning">
            This expression never runs within the next year.
          </Txt>
        ) : null}
      </Card>
    </Stack>
  );
}
