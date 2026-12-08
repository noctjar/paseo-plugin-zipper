// Settings → Zipper: the Zipbox API key (kept in Zipper's own secret store)
// and the host-scoped, non-secret settings.
import { useEffect, useState } from "react";
import { View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { Loading, SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { NOT_AFFILIATED, TIERS, ZIPBOX_URL } from "../shared/constants";
import { openExternal } from "./web";
import { setApiKeyRpc } from "../shared/contracts";
import { ON_REMOVE, zipperSettings } from "../shared/settings";
import type { ZipperSettings } from "../shared/settings";
import { keys, useStatus } from "./rpc";
import { message } from "./runtime";
import { Themed, Txt } from "./ui";

const ON_REMOVE_LABELS: Record<(typeof ON_REMOVE)[number], string> = {
  delete: "Delete the box (recoverable for 30 days)",
  pause: "Pause the box",
  keep: "Leave the box running",
};

function ApiKeySection() {
  const status = useStatus();
  const setKey = useRpc(setApiKeyRpc);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");
  const [inputKey, setInputKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ configured: boolean; error: string | null } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const save = (apiKey: string | null) => {
    setSaving(true);
    setFailure(null);
    setKey({ apiKey })
      .then(
        (out) => {
          setResult(out);
          setDraft("");
          setInputKey((n) => n + 1);
          void queryClient.invalidateQueries({ queryKey: keys.all });
        },
        (cause) => setFailure(message(cause)),
      )
      .finally(() => setSaving(false));
  };

  const configured = result?.configured ?? status.data?.configured ?? false;
  const error = failure ?? result?.error ?? status.data?.error ?? (status.error ? message(status.error) : null);
  const state = status.isPending && !result ? "Checking…" : configured ? "Configured. The key is stored by Zipper on this host and never shown again." : "Not configured";

  return (
    <SettingsSection title="Zipbox account">
      <SettingsCard>
        <SettingsRow label="API key status" hint={state} error={error} />
        <SettingsInput
          key={inputKey}
          label={configured ? "Replace API key" : "Zipbox API key"}
          hint="Create one in your Zipbox dashboard. It is kept in Zipper's own secret store, not in Paseo settings."
          placeholder={configured ? "type a new key to replace the saved one" : "zb_…"}
          secureTextEntry
          onChangeText={setDraft}
        />
        <SettingsAction label="Save the key" actionLabel={saving ? "Saving…" : "Save key"} disabled={saving || draft.trim() === ""} onPress={() => save(draft.trim())} />
        {configured ? (
          <SettingsAction label="Remove the saved key" hint="Zipper stops managing boxes until a key is added again" actionLabel="Remove key" disabled={saving} onPress={() => save(null)} />
        ) : null}
        <SettingsAction
          label="Get an API key"
          hint="Sign in at zipbox.ai, then Settings → API keys."
          actionLabel="Open zipbox.ai"
          onPress={() => void openExternal(ZIPBOX_URL)}
        />
        {status.data?.paseoVersion ? <SettingsRow label="Paseo version" hint={status.data.paseoVersion} /> : null}
        <SettingsRow label="About" hint={NOT_AFFILIATED} />
      </SettingsCard>
    </SettingsSection>
  );
}

function GeneralSection() {
  const settings = useSettings(zipperSettings);
  const [draft, setDraft] = useState<ZipperSettings | null>(null);
  const [idleText, setIdleText] = useState("");
  const revision = settings.status === "ready" ? settings.revision : null;

  useEffect(() => {
    if (settings.status === "ready") {
      setDraft(settings.values);
      setIdleText(String(settings.values.idlePauseMinutes));
    }
    // Reload the draft when a new revision is saved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision]);

  if (settings.status === "loading") return <Loading />;
  if (settings.status === "error") {
    return (
      <SettingsSection title="Boxes">
        <SettingsCard>
          <SettingsRow label="Settings could not be loaded" error={settings.error} />
          <SettingsAction label="Try again" actionLabel="Reload" onPress={() => void settings.reload()} />
        </SettingsCard>
      </SettingsSection>
    );
  }
  if (settings.status === "invalid") {
    return (
      <SettingsSection title="Boxes">
        <SettingsCard>
          <SettingsRow label="Saved settings are invalid" error={settings.error} />
          <SettingsAction label="Replace them with the defaults" actionLabel="Reset" onPress={() => void settings.reset()} />
        </SettingsCard>
      </SettingsSection>
    );
  }
  if (!draft) return <Loading />;

  const idle = Number(idleText.trim());
  const idleError = idleText.trim() === "" || !Number.isInteger(idle) || idle < 0 || idle > 7 * 24 * 60 ? "Whole minutes from 0 to 10080" : null;
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings.values) || (idleError === null && idle !== settings.values.idlePauseMinutes);
  const update = (patch: Partial<ZipperSettings>) => setDraft({ ...draft, ...patch });
  const save = () => {
    if (idleError) return;
    void settings.save({ ...draft, idlePauseMinutes: idle }, settings.revision);
  };

  return (
    <>
      <SettingsSection title="Boxes">
        <SettingsCard key={settings.revision}>
          <SettingsSelect
            label="Default tier"
            hint="Size of new boxes when none is chosen"
            value={draft.defaultTier}
            options={TIERS.map((tier) => ({ label: tier, value: tier }))}
            onValueChange={(defaultTier) => update({ defaultTier })}
          />
          <SettingsInput
            label="Name prefix"
            hint="Generated box names start with this, e.g. paseo-7f3k"
            initialValue={settings.values.namePrefix}
            placeholder="paseo"
            onChangeText={(namePrefix) => update({ namePrefix: namePrefix.trim() })}
          />
          <SettingsInput
            label="Pause idle boxes after (minutes)"
            hint="With no agent activity for this long, the box is paused. 0 turns idle pausing off"
            initialValue={String(settings.values.idlePauseMinutes)}
            placeholder="30"
            error={idleError}
            onChangeText={setIdleText}
          />
          <SettingsSelect
            label="When a box is removed"
            hint="What removing a box Zipper created does to it. Adopted boxes are never deleted"
            value={draft.onRemove}
            options={ON_REMOVE.map((value) => ({ label: ON_REMOVE_LABELS[value], value }))}
            onValueChange={(onRemove) => update({ onRemove })}
          />
          <SettingsSwitch
            label="Recreate missing boxes"
            hint="Create a new box when a registered box was deleted outside Paseo. Each new box uses one of your Zipbox box names"
            value={draft.recreateMissing}
            onValueChange={(recreateMissing) => update({ recreateMissing })}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Advanced">
        <SettingsCard key={settings.revision}>
          <SettingsInput
            label="Zipbox API URL"
            hint="Leave empty for the default Zipbox API"
            initialValue={settings.values.apiUrl}
            placeholder="https://…"
            onChangeText={(apiUrl) => update({ apiUrl: apiUrl.trim() })}
          />
          <SettingsInput
            label="Link base URL"
            hint="Base URL for “Open agent” links in notifications, e.g. https://app.paseo.sh"
            initialValue={settings.values.linkBaseUrl}
            placeholder="https://app.paseo.sh"
            onChangeText={(linkBaseUrl) => update({ linkBaseUrl: linkBaseUrl.trim() })}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Save">
        <SettingsCard>
          <SettingsAction
            label={dirty ? "You have unsaved changes" : "All changes saved"}
            error={settings.saveError}
            actionLabel={settings.saving ? "Saving…" : "Save settings"}
            disabled={!dirty || settings.saving || idleError !== null}
            onPress={save}
          />
          <SettingsAction label="Restore the default settings" actionLabel="Reset" disabled={settings.saving} onPress={() => void settings.reset()} />
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

export function ZipperSettingsScreen(props: PluginSurfaceProps) {
  return (
    <Themed theme={props.theme}>
      <View style={{ gap: 16 }}>
        <Txt tone="muted" size={13}>
          Zipper runs Paseo agents on Zipbox boxes. These settings apply to this Paseo host.
        </Txt>
        <ApiKeySection />
        <GeneralSection />
      </View>
    </Themed>
  );
}
