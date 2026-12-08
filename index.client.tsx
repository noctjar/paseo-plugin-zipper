import { withBoundary } from "./client/boundary";
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import type { PluginCleanup } from "@getpaseo/plugin";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { eventsSubscription, profileRunRpc, profilesListRpc } from "./shared/contracts";
import { JobScreen } from "./client/job";
import { MainScreen } from "./client/main";
import { ProfileEditorScreen } from "./client/profile-editor";
import { SCREEN_JOB, SCREEN_MAIN, SCREEN_PROFILE, SETTINGS_ID, setClient } from "./client/runtime";
import { ZipperSettingsScreen } from "./client/settings";

/** assets/zipper.svg, inline so every platform can draw it. */
const ZIPPER_ICON = {
  svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="currentColor" fill-rule="evenodd" d="M12 1.5 21.5 7v10L12 22.5 2.5 17V7L12 1.5Zm0 2.3L5.2 7.7 12 11.6l6.8-3.9L12 3.8ZM4.5 9.4v6.4l6.5 3.8v-6.4L4.5 9.4Zm8.5 10.2 6.5-3.8V9.4L13 13.2v6.4Zm-2.6-12.4h3.9v1.1l-2.3 2.1h2.3v1.2h-4V10.5l2.3-2.1h-2.2V7.2Z"/></svg>',
};

const ZIPPER_SCREENS = new Set([SCREEN_MAIN, SCREEN_PROFILE, SCREEN_JOB]);

function ZipperItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon={ZIPPER_ICON}
      label="Zipper"
      active={currentScreen !== null && ZIPPER_SCREENS.has(currentScreen.screenId)}
      onPress={() => openScreen({ screenId: SCREEN_MAIN })}
    />
  );
}

/** One Command Center row per profile: "Zipper: run <name>". Kept in step with profile events. */
function registerRunItems(client: PluginClientContext): PluginCleanup {
  let items: PluginCleanup[] = [];
  let disposed = false;
  let generation = 0;

  const clear = () => {
    for (const cleanup of items) void cleanup();
    items = [];
  };

  const refresh = async () => {
    const mine = ++generation;
    try {
      const { profiles } = await client.rpc(profilesListRpc, {});
      if (disposed || mine !== generation) return;
      clear();
      items = profiles.map((profile) =>
        client.addCommandCenterItem({
          id: `run-${profile.name}`,
          title: `Zipper: run ${profile.name}`,
          icon: "Play",
          keywords: ["zipper", "zipbox", "automation", "run", profile.name, ...(profile.description ? [profile.description] : [])],
          context: "global",
          async onSelect({ rpc, openScreen }) {
            const { jobId } = await rpc(profileRunRpc, { name: profile.name });
            openScreen({ screenId: SCREEN_JOB, params: { jobId, title: `Run ${profile.name}` } });
          },
        }),
      );
    } catch {
      // The server may not be up yet; the next profiles event retries.
    }
  };

  const subscription = client.subscribe(eventsSubscription, {}, (event) => {
    if (event.topic === "profiles") void refresh();
  });
  subscription.ready.then(
    () => void refresh(),
    () => void refresh(),
  );

  return () => {
    disposed = true;
    clear();
    subscription();
  };
}

export default function contribute(client: PluginClientContext) {
  setClient(client);
  const cleanups: PluginCleanup[] = [
    client.addScreen({ id: SCREEN_MAIN, title: "Zipper", Component: withBoundary("main", MainScreen) }),
    client.addScreen({
      id: SCREEN_PROFILE,
      title: (params) => (params.profile ? `Zipper: ${params.profile}` : "Zipper: new profile"),
      Component: withBoundary("profile", ProfileEditorScreen),
    }),
    client.addScreen({ id: SCREEN_JOB, title: (params) => params.title || "Zipper job", Component: withBoundary("job", JobScreen) }),
    client.addSidebarHeaderItem({ id: "zipper", title: "Zipper", Component: ZipperItem }),
    client.addSettingsScreen({ id: SETTINGS_ID, title: "Zipper", icon: ZIPPER_ICON, Component: withBoundary("settings", ZipperSettingsScreen) }),
    client.addCommandCenterItem({
      id: "open",
      title: "Zipper: open",
      icon: ZIPPER_ICON,
      keywords: ["zipbox", "boxes", "vm"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: SCREEN_MAIN }),
    }),
    client.addCommandCenterItem({
      id: "automations",
      title: "Zipper: run automation…",
      icon: "Play",
      keywords: ["zipbox", "automation", "profile", "schedule"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: SCREEN_MAIN, params: { tab: "automations" } }),
    }),
    client.addCommandCenterItem({
      id: "settings",
      title: "Zipper: settings",
      icon: "Settings",
      keywords: ["zipbox", "api key"],
      context: "global",
      onSelect: ({ openSettings }) => openSettings(SETTINGS_ID),
    }),
    registerRunItems(client),
  ];
  return () => {
    setClient(null);
    for (const cleanup of cleanups.reverse()) void cleanup();
  };
}
