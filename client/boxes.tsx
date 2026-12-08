// Boxes tab: Zipbox boxes with their Paseo host, actions on each, and the
// Add box dialog (adopt an existing box or create a new one).
import { useState } from "react";
import { View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import { BOX_NAME_PATTERN, TIERS } from "../shared/constants";
import type { Tier } from "../shared/constants";
import { boxActionRpc, boxCreateRpc } from "../shared/contracts";
import type { BoxRow } from "../shared/contracts";
import { zipperSettings } from "../shared/settings";
import { InfoButton } from "./help";
import { JobPanel } from "./job";
import { keys, useBoxes } from "./rpc";
import { message } from "./runtime";
import { Badge, Banner, Btn, Card, Check, ChipGroup, Divider, ErrorText, Field, Input, Row, SectionTitle, Spinner, Stack, Txt, useConfirm, useTheme } from "./ui";
import { openExternal } from "./web";

type Action = "pause" | "resume" | "restart" | "wake" | "delete" | "unregister";

const NAME_COST_WARNING =
  "A new box uses one of your Zipbox box names. Box names count toward your Zipbox limit even after the box is deleted.";

function StatusDot({ status }: { status: string }) {
  const theme = useTheme();
  const color = status === "running" ? theme.colors.statusSuccess : status === "paused" ? theme.colors.foregroundMuted : theme.colors.statusWarning;
  return <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />;
}

function pct(value: number | null): string {
  return value === null ? "?" : `${Math.round(value)}%`;
}

function BoxItem({ box, disabled, onAction, onAdopt }: { box: BoxRow; disabled: boolean; onAction: (action: Action) => void; onAdopt: () => void }) {
  const label = box.name ?? box.id;
  const running = box.status === "running";
  const asleep = box.status === "paused" || box.status === "stopped" || box.status === "stopping";
  const busy = disabled || box.busy !== null;
  return (
    <Stack gap={6} style={{ paddingVertical: 10 }}>
      <Row wrap>
        <StatusDot status={box.status} />
        <Txt bold>{label}</Txt>
        <Badge label={box.tier ?? "?"} />
        {box.host?.adopted ? <Badge label="adopted" tone="accent" /> : null}
        {box.busy ? (
          <Row gap={4}>
            <Spinner />
            <Txt size={12} tone="warning">
              {box.busy}
            </Txt>
          </Row>
        ) : null}
      </Row>
      <Txt size={12} tone="muted">
        {box.phase ?? box.status}
        {running ? ` · cpu ${pct(box.cpuPct)} · mem ${pct(box.memPct)} · disk ${pct(box.diskPct)}` : ""}
        {" · "}
        {box.host ? `Paseo host ${box.host.status}${box.host.enabled ? "" : " (disabled)"}` : "not a Paseo host"}
        {box.domain ? ` · ${box.domain}` : ""}
      </Txt>
      <Row gap={6} wrap>
        {box.host === null && box.name ? <Btn small icon="Plus" label="Add to Paseo" disabled={busy} onPress={onAdopt} /> : null}
        {asleep ? (
          <Btn small icon="Play" label="Wake" disabled={busy} onPress={() => onAction("wake")} />
        ) : (
          <Btn small icon="Pause" label="Pause" disabled={busy || !running} onPress={() => onAction("pause")} />
        )}
        <Btn small icon="RotateCw" label="Restart" disabled={busy || !running} onPress={() => onAction("restart")} />
        <Btn small icon="ExternalLink" label="Open in Zipbox" onPress={() => void openExternal(box.url)} />
        {box.host ? <Btn small icon="Unlink" label="Remove from Paseo" variant="ghost" disabled={busy} onPress={() => onAction("unregister")} /> : null}
        <Btn small icon="Trash2" label="Delete" variant="danger" disabled={busy} onPress={() => onAction("delete")} />
      </Row>
    </Stack>
  );
}

function AddBoxDialog({ open, onOpenChange, boxes }: { open: boolean; onOpenChange: (open: boolean) => void; boxes: BoxRow[] }) {
  const settings = useSettings(zipperSettings);
  const defaultTier: Tier = settings.status === "ready" ? settings.values.defaultTier : "s";
  const create = useRpc(boxCreateRpc);
  const [name, setName] = useState("");
  const [tier, setTier] = useState<Tier | null>(null);
  const [allowCreate, setAllowCreate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);

  const trimmed = name.trim();
  const existing = trimmed !== "" ? boxes.find((box) => box.name === trimmed) : undefined;

  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setName("");
      setTier(null);
      setAllowCreate(false);
      setError(null);
      setJobId(null);
    }
  };

  const submit = () => {
    setError(null);
    if (trimmed !== "" && !BOX_NAME_PATTERN.test(trimmed)) {
      setError("Box names use lowercase letters, digits and hyphens (max 63), and start and end with a letter or digit.");
      return;
    }
    if (existing?.host) {
      setError(`${trimmed} is already a Paseo host.`);
      return;
    }
    if (!existing && !allowCreate) {
      setError(
        trimmed === ""
          ? "Without a name, Zipper creates a new box with a generated name. Tick “Create a new box” to allow it."
          : `No box named ${trimmed} was found. Tick “Create a new box” to create it.`,
      );
      return;
    }
    setStarting(true);
    create({ ...(trimmed ? { box: trimmed } : {}), tier: tier ?? defaultTier, allowCreate })
      .then((result) => setJobId(result.jobId), (cause) => setError(message(cause)))
      .finally(() => setStarting(false));
  };

  return (
    <Modal title="Add box" open={open} onOpenChange={close}>
      <Modal.Content>
        {jobId ? (
          <Stack gap={12}>
            <JobPanel jobId={jobId} />
            <Row style={{ justifyContent: "flex-end" }}>
              <Btn label="Close" onPress={() => close(false)} />
            </Row>
          </Stack>
        ) : (
          <Stack gap={14}>
            <Txt tone="muted" size={13}>
              Type the name of a box you already have to make it a Paseo host, or a new name to create one. The box is paired with this Paseo host
              through the relay.
            </Txt>
            <Field label="Box name" hint={existing ? `Existing box: ${existing.status}, tier ${existing.tier ?? "?"}` : "Optional for a new box; empty gives a generated name"}>
              <Input value={name} onChangeText={(text) => setName(text.toLowerCase())} placeholder="e.g. nightly-runner" mono />
            </Field>
            {!existing ? (
              <Field label="Tier" hint={`Size of a new box. Default from settings: ${defaultTier}`}>
                <ChipGroup options={TIERS.map((value) => ({ value, label: value }))} value={tier ?? defaultTier} onChange={setTier} />
              </Field>
            ) : null}
            <Check
              checked={allowCreate}
              onChange={setAllowCreate}
              label="Create a new box if it doesn't exist"
              hint={NAME_COST_WARNING}
            />
            <ErrorText>{error}</ErrorText>
            <Row style={{ justifyContent: "flex-end" }}>
              <Btn label="Cancel" variant="ghost" onPress={() => close(false)} />
              <Btn label={existing ? "Add to Paseo" : "Add box"} variant="primary" icon="Plus" busy={starting} onPress={submit} />
            </Row>
          </Stack>
        )}
      </Modal.Content>
    </Modal>
  );
}

export function BoxesSection({ configured }: { configured: boolean | null }) {
  const boxes = useBoxes();
  const queryClient = useQueryClient();
  const act = useRpc(boxActionRpc);
  const create = useRpc(boxCreateRpc);
  const { element: confirmElement, confirm } = useConfirm();
  const [adding, setAdding] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);

  const run = async (key: string, work: () => Promise<{ message: string; jobId: string | null }>) => {
    setPending(key);
    setNotice(null);
    setError(null);
    try {
      const result = await work();
      setNotice(result.message || null);
      if (result.jobId) setJobId(result.jobId);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setPending(null);
      void queryClient.invalidateQueries({ queryKey: keys.boxes });
    }
  };

  const onAction = async (box: BoxRow, action: Action) => {
    const label = box.name ?? box.id;
    if (action === "delete") {
      const ok = await confirm({
        title: `Delete ${label}?`,
        message: `Delete box ${label}${box.host ? " and remove its Paseo host" : ""}? Zipbox keeps a recoverable copy for 30 days, but the box name stays used and counts toward your limit.`,
        confirmLabel: "Delete",
        danger: true,
      });
      if (!ok) return;
    }
    if (action === "unregister") {
      const ok = await confirm({
        title: `Remove ${label} from Paseo?`,
        message: `The Paseo host for ${label} is removed. What happens to the box follows the setting “When a box is removed”${box.host?.adopted ? "; this box was adopted, so it is never deleted" : ""}.`,
        confirmLabel: "Remove",
        danger: true,
      });
      if (!ok) return;
    }
    await run(box.id, () => act({ target: box.name ?? box.id, action }));
  };

  const adopt = (box: BoxRow) => {
    if (!box.name) return;
    const name = box.name;
    void run(box.id, async () => {
      const result = await create({ box: name, allowCreate: false });
      return { message: `Adding ${name} to Paseo.`, jobId: result.jobId };
    });
  };

  const list = boxes.data?.boxes ?? [];
  return (
    <Stack gap={12}>
      {confirmElement}
      <SectionTitle
        trailing={<Btn icon="Plus" label="Add box" variant="primary" disabled={configured === false} onPress={() => setAdding(true)} />}
      >
        Boxes
      </SectionTitle>
      <Row gap={6} style={{ alignItems: "flex-start" }}>
        <View style={{ marginTop: 3 }}>
          <InfoButton help="boxPause" />
        </View>
        <Txt tone="muted" size={13} style={{ flex: 1 }}>
          Zipbox boxes are long-lived VMs. Add one to Paseo to run agents on it; Zipper pauses idle boxes and wakes them when an agent or automation
          needs them.
        </Txt>
      </Row>
      <ErrorText>{error}</ErrorText>
      {notice ? <Txt tone="muted">{notice}</Txt> : null}
      {jobId ? <JobPanel jobId={jobId} onDismiss={() => setJobId(null)} /> : null}
      {boxes.error ? <Banner tone="danger">{message(boxes.error)}</Banner> : null}
      {boxes.isPending ? (
        <Card dashed>
          <Row>
            <Spinner />
            <Txt tone="muted">Loading boxes…</Txt>
          </Row>
        </Card>
      ) : list.length === 0 ? (
        <Card dashed>
          <Txt tone="muted">No boxes yet. Add one above.</Txt>
        </Card>
      ) : (
        <Card style={{ paddingVertical: 2, gap: 0 }}>
          {list.map((box, index) => (
            <View key={box.id}>
              {index > 0 ? <Divider /> : null}
              <BoxItem box={box} disabled={pending !== null} onAction={(action) => void onAction(box, action)} onAdopt={() => adopt(box)} />
            </View>
          ))}
        </Card>
      )}
      <AddBoxDialog open={adding} onOpenChange={setAdding} boxes={list} />
    </Stack>
  );
}
