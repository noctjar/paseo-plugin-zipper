// The Zipper screen: Boxes, Automations and Help tabs, with a banner when the
// Zipbox API key is missing.
import { useEffect, useState } from "react";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { JobScreen } from "./job";
import { ProfileEditorScreen } from "./profile-editor";
import { AutomationsSection } from "./automations";
import { BoxesSection } from "./boxes";
import { HelpSection } from "./help";
import { useStatus, useZipperEvents } from "./rpc";
import { SCREEN_JOB, SCREEN_MAIN, SCREEN_PROFILE, message, openZipperSettings } from "./runtime";
import { Banner, Btn, ChipGroup, Page, Themed, Txt } from "./ui";

type Tab = "boxes" | "automations" | "help";
const TABS: { value: Tab; label: string }[] = [
  { value: "boxes", label: "Boxes" },
  { value: "automations", label: "Automations" },
  { value: "help", label: "Help" },
];

function isTab(value: string | undefined): value is Tab {
  return value === "boxes" || value === "automations" || value === "help";
}

export function MainScreen(props: PluginScreenProps) {
  useZipperEvents();
  const status = useStatus();
  const [tab, setTab] = useState<Tab>(isTab(props.params.tab) ? props.params.tab : "boxes");
  useEffect(() => {
    if (isTab(props.params.tab)) setTab(props.params.tab);
  }, [props.params.tab]);

  // The editor and job views open inside this screen. Older apps (iOS 0.19) give screens no
  // openScreen, so Zipper never relies on navigating between its own screens.
  type Target = Parameters<PluginScreenProps["openScreen"]>[0];
  const [inner, setInner] = useState<{ screenId: string; params: Record<string, string> } | null>(null);
  const nav = (target: Target) => {
    const params = (target.params ?? {}) as Record<string, string>;
    if (target.screenId === SCREEN_PROFILE || target.screenId === SCREEN_JOB) {
      setInner({ screenId: target.screenId, params });
      return;
    }
    setInner(null);
    if (target.screenId === SCREEN_MAIN && isTab(params.tab)) setTab(params.tab);
  };
  const screen: PluginScreenProps = { ...props, openScreen: nav };

  if (inner) {
    const innerProps: PluginScreenProps = { ...screen, params: inner.params };
    return inner.screenId === SCREEN_PROFILE ? <ProfileEditorScreen {...innerProps} /> : <JobScreen {...innerProps} />;
  }

  const configured = status.data ? status.data.configured : null;
  return (
    <Themed theme={props.theme}>
      <Page>
        {configured === false ? (
          <Banner tone="warning" action={<Btn small icon="Settings" label="Open settings" onPress={openZipperSettings} />}>
            Zipper is not configured. Add your Zipbox API key in Settings → Zipper.
          </Banner>
        ) : null}
        {status.data?.error ? <Banner tone="danger">{status.data.error}</Banner> : null}
        {status.error ? <Banner tone="danger">{`Zipper's server did not answer: ${message(status.error)}`}</Banner> : null}
        <ChipGroup options={TABS} value={tab} onChange={setTab} />
        {tab === "boxes" ? <BoxesSection configured={configured} /> : null}
        {tab === "automations" ? <AutomationsSection screen={screen} /> : null}
        {tab === "help" ? (
          <>
            <Txt tone="muted" size={13}>
              What each part of Zipper does. The same text is behind the (i) buttons in the profile editor.
            </Txt>
            <HelpSection />
          </>
        ) : null}
      </Page>
    </Themed>
  );
}
