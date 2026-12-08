// Help text: what each setting does, plus good-to-knows. Shown behind the (i)
// buttons in the profile editor and as a whole on the Help tab.
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { NOT_AFFILIATED, ZIPBOX_URL } from "../shared/constants";
import { Btn, Card, Stack, Txt, useTheme } from "./ui";
import { openExternal } from "./web";

/** A list item: plain text, or a bold lead-in followed by text. */
type HelpItem = string | { bold: string; text: string };

export interface HelpEntry {
  title: string;
  what: string;
  lists?: { heading: string; items: HelpItem[] }[];
}

export const HELP = {
  overview: {
    title: "How Zipper works",
    what: "Zipper runs Paseo agents on Zipbox boxes: long-lived VMs you rent from Zipbox. Each box becomes a Paseo host through relay pairing, so it shows up in Paseo like any other machine. No Tailscale, SSH tunnel or open port is needed.",
    lists: [
      {
        heading: "Good to know",
        items: [
          "Add your Zipbox API key in Settings → Zipper. Zipper keeps it in its own secret store on this host; Paseo settings never hold it.",
          "Add box creates a new box or adopts one you already have, installs the Paseo daemon on it and pairs it with this host.",
          "Zipper pauses idle boxes (see Settings) and wakes them when an agent or a scheduled run needs them.",
          "Automations run on Zipper's own scheduler inside the plugin, on the host where Zipper is installed. Paseo does not need to be open on a device.",
          "Use this screen, the Command Center (Zipper: open, Zipper: run …), or ask an agent: the zipper_* agent tools do the same things. There is no separate CLI.",
        ],
      },
    ],
  },
  description: {
    title: "Description",
    what: "A sentence about what this automation is for. It is shown under the profile's name in the list and included in notifications.",
    lists: [{ heading: "Tip", items: ["Say what it does and why, e.g. “Check both VPS for Linux updates and restart the web container”."] }],
  },
  profileName: {
    title: "Profile name",
    what: "The profile's id. The schedule, the Command Center and the zipper_* agent tools use it.",
    lists: [
      {
        heading: "Good to know",
        items: ["Lowercase letters, digits and hyphens.", "Saving under a new name creates a new profile; the old one stays until you delete it."],
      },
    ],
  },
  tier: {
    title: "Tier for new boxes",
    what: "The size of a box Save & prepare creates for a target set to New box. Existing boxes keep their tier.",
    lists: [{ heading: "Good to know", items: ["Default uses the tier in Settings → Zipper.", "Larger tiers cost more per hour while the box runs; a paused box costs nothing."] }],
  },
  harness: {
    title: "Harness",
    what: "The coding agent (Paseo provider) that runs each turn on the box.",
    lists: [
      {
        heading: "Good to know",
        items: [
          "Claude Code, Codex, Pi and OpenCode are installed and checked by Prepare. Another provider id works if the box already has it.",
          "Each box needs the harness signed in once, or an API key in Zipbox keys. Metered Zipbox boxes come with provider keys billed to your Zipbox credits.",
        ],
      },
    ],
  },
  targets: {
    title: "Targets",
    what: "Where the job runs: each target is a git repository cloned onto a Zipbox box. Every run starts the same prompt on all targets, each as its own Paseo agent.",
    lists: [
      {
        heading: "How runs treat targets",
        items: [
          "Prepare checks and fixes every target. The schedule is only enabled when all of them are ready.",
          "A run starts an agent on each ready target. If a target is not ready, it is skipped, you are notified, and the run is marked failed.",
          "Harness, tools, keys, permissions, prompt and schedule are shared by all targets.",
        ],
      },
      {
        heading: "Good to know",
        items: [
          "Pick a local Paseo project with a git remote, or type any repository URL the box can clone.",
          "Creating a new box uses one of your Zipbox box names, even if you delete it later. Prefer existing boxes.",
        ],
      },
    ],
  },
  afterRun: {
    title: "After run",
    what: "What happens to each box when its run is done. Set per target, so one box can stay on while another pauses.",
    lists: [
      {
        heading: "Options",
        items: [
          { bold: "keep on", text: ": nothing changes. The idle setting (default 30 min without activity) may still pause it later." },
          { bold: "pause", text: ": pause once the run's agent has finished, after the optional wait." },
          { bold: "pause if it was off", text: ": pause only if this run had to wake the box. A box you were already using stays on." },
        ],
      },
      {
        heading: "Before it pauses, it waits for",
        items: [
          "The run's own agent to finish, then the wait you set (checked once a minute).",
          "Any other Paseo agent on that box that is running: one you started by hand, another automation, or an agent working there.",
          "Agents running on the box outside Paseo: claude, codex, pi, opencode and similar, started in a Zipbox terminal or over SSH.",
        ],
      },
      {
        heading: "Good to know",
        items: [
          "If the box stays busy for 6 hours past the wait, the pause is given up rather than interrupting anyone.",
          "Other programs (servers, cron jobs, containers) are not waited for. A pause freezes them until the box resumes.",
          "Paused boxes bill nothing and wake when an agent or the next run needs them.",
        ],
      },
    ],
  },
  model: {
    title: "Model",
    what: "Which model the harness uses. The list comes from Paseo for the chosen harness, on the first target's box when it is a Paseo host.",
    lists: [{ heading: "Tip", items: ["Leave it on the harness default unless the job needs a specific model. Custom… takes any id the harness accepts."] }],
  },
  schedule: {
    title: "Schedule",
    what: "When the automation runs. Zipper's own scheduler, inside the plugin on this host, starts each run.",
    lists: [
      {
        heading: "Good to know",
        items: [
          "Times are in the time zone shown; the preview lists the next runs.",
          "The schedule stays paused until every target is ready, and turns on when you Save & prepare again.",
          "You can pause and resume a schedule from the Automations list without changing the profile.",
          "Choosing No schedule and saving removes the schedule.",
          "Monthly stops at the 28th so it runs every month.",
        ],
      },
    ],
  },
  tools: {
    title: "CLI tools",
    what: "Commands the job needs on the box. Prepare checks each one and installs what is missing, on every target box.",
    lists: [
      {
        heading: "Good to know",
        items: [
          "Common tools (jq, rg, gh, ffmpeg, docker, playwright, uv, …) have built-in recipes: leave the install command empty.",
          "For anything else, give the install command (bash, runs as root), e.g. curl -fsSL https://example.com/install.sh | sh.",
          "Runs re-check tools, so a missing tool is reinstalled before the agent starts.",
        ],
      },
    ],
  },
  keys: {
    title: "Keys",
    what: "Environment variables the job reads, such as API tokens. Values are stored by Zipbox (Zipbox keys), never in Paseo or in this profile.",
    lists: [
      {
        heading: "Good to know",
        items: [
          "Missing keys link to Zipbox's key form in your Zipbox dashboard. Fill them there, then prepare again.",
          "Keys reach the agent's shell on the box, e.g. $TAVILY_API_KEY in a command it runs.",
          "Keys are per box: with several targets, each box needs them.",
        ],
      },
    ],
  },
  permissions: {
    title: "Permission prompts",
    what: "Unattended runs have nobody to approve a permission prompt, so a run that hits one stops.",
    lists: [
      {
        heading: "Choose",
        items: [
          {
            bold: "Skip permissions",
            text: ": the agent can do anything on the box without asking. Simplest for automations; only use it on boxes that hold nothing you can't lose. Claude Code needs a person to accept its warning once per box.",
          },
          {
            bold: "Only what settings allow",
            text: ": the agent may only use what its settings allow (Claude Code: permissions.allow). Safer, but list everything the job does, or runs stop.",
          },
        ],
      },
    ],
  },
  prompt: {
    title: "Prompt",
    what: "The first message of every run's agent, sent exactly as written.",
    lists: [
      {
        heading: "Tips",
        items: [
          "Say what done looks like and what to report, e.g. “Reply with a one-line summary”. The final reply is what notifications show.",
          "Variables like $NAME are not filled in by Zipper; they work when the agent runs a shell command containing them.",
        ],
      },
    ],
  },
  notify: {
    title: "Notify",
    what: "Get a message when runs start, finish, fail, are skipped, or when a box is paused after a run.",
    lists: [
      {
        heading: "Channels",
        items: [
          { bold: "Paseo", text: ": a push notification in the Paseo app on your devices. Nothing to set up." },
          {
            bold: "ntfy",
            text: ": push notifications through the ntfy app. Subscribe to the topic and you are done. On ntfy.sh anyone who knows the topic can read it, so use a hard-to-guess topic (Generate) or your own server with a token.",
          },
          { bold: "Webhook", text: ": an HTTP POST. JSON sends the full payload; Slack and Discord send their incoming-webhook format." },
        ],
      },
      {
        heading: "Good to know",
        items: [
          "Tokens and signing secrets are stored in the plugin, not in the profile, and are never shown again.",
          "With a signing secret, webhooks carry X-Zipper-Signature: sha256=HMAC of the body.",
          "Failed sends are logged and never block a run. Use Send test after setting up.",
          "“Run finished” carries the agent's final reply. With the AI summary on, the same agent writes a structured catch-up after the run, and that is sent instead (the payload keeps both).",
        ],
      },
    ],
  },
  prepare: {
    title: "Save & prepare",
    what: "Saves the profile and gets every target box ready now: wakes or adopts it, clones the repository, installs the harness and tools, and picks up keys Zipbox already has. Then it lists only what is left for you.",
    lists: [
      {
        heading: "Good to know",
        items: [
          "Safe to run again at any time; it only changes what is missing.",
          "It may restart the Paseo daemon on a box to pass on new keys or tools, but never while an agent there is running.",
          "Verify setup checks the same things without changing anything or saving the profile. It wakes a paused box to look, then pauses it again.",
        ],
      },
    ],
  },
  boxPause: {
    title: "Wake, pause, restart, delete",
    what: "Actions on the Zipbox box itself.",
    lists: [
      {
        heading: "Good to know",
        items: [
          { bold: "Pause", text: ": stops billing; files and installed software are kept." },
          {
            bold: "Wake",
            text: ": resumes the box and waits until its Paseo host is online. A recently paused box is back in about a second; one moved to cold storage boots from it (under a minute for xs, longer for larger disks).",
          },
          { bold: "Restart", text: ": hard reboot; files survive, running programs do not. The Paseo daemon is started again." },
          { bold: "Remove from Paseo", text: ": removes the Paseo host. What happens to the box follows the setting “When a box is removed”. Adopted boxes are never deleted." },
          { bold: "Delete", text: ": Zipbox keeps a recoverable copy for 30 days, but the box name stays used and counts toward your limit." },
          "Zipper pauses idle boxes after the idle time in Settings (default 30 min).",
        ],
      },
    ],
  },
} satisfies Record<string, HelpEntry>;

export type HelpKey = keyof typeof HELP;

function HelpBody({ entry }: { entry: HelpEntry }) {
  const theme = useTheme();
  return (
    <Stack gap={10}>
      <Txt>{entry.what}</Txt>
      {(entry.lists ?? []).map((list) => (
        <Stack key={list.heading} gap={4}>
          <Txt bold size={13}>
            {list.heading}
          </Txt>
          {list.items.map((item, index) => (
            <View key={index} style={{ flexDirection: "row", gap: 6 }}>
              <Txt tone="muted" size={13}>
                •
              </Txt>
              <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: 13, lineHeight: 18 }}>
                {typeof item === "string" ? (
                  item
                ) : (
                  <>
                    <Text style={{ fontWeight: "600" }}>{item.bold}</Text>
                    {item.text}
                  </>
                )}
              </Text>
            </View>
          ))}
        </Stack>
      ))}
    </Stack>
  );
}

/** An (i) button that opens the help for one setting. */
export function InfoButton({ help }: { help: HelpKey }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const entry: HelpEntry = HELP[help];
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={`About ${entry.title}`} hitSlop={8} onPress={() => setOpen(true)}>
        <Icon name="Info" size={14} color={theme.colors.foregroundMuted} />
      </Pressable>
      <Modal title={entry.title} open={open} onOpenChange={setOpen}>
        <Modal.Content>
          <HelpBody entry={entry} />
        </Modal.Content>
      </Modal>
    </>
  );
}

const HELP_ORDER: HelpKey[] = [
  "overview",
  "boxPause",
  "targets",
  "afterRun",
  "harness",
  "model",
  "permissions",
  "tools",
  "keys",
  "prompt",
  "schedule",
  "notify",
  "prepare",
];

export function HelpSection() {
  return (
    <Stack gap={12}>
      {HELP_ORDER.map((key) => {
        const entry: HelpEntry = HELP[key];
        return (
          <Card key={key}>
            <Txt bold size={15}>
              {entry.title}
            </Txt>
            <HelpBody entry={entry} />
          </Card>
        );
      })}
      <Card>
        <Txt bold size={15}>
          About Zipper
        </Txt>
        <Txt size={13}>Zipbox boxes are long-lived VMs from Zipbox. Create an account and API key at zipbox.ai.</Txt>
        <Txt size={13} tone="muted">
          {NOT_AFFILIATED}
        </Txt>
        <View style={{ flexDirection: "row" }}>
          <Btn small icon="ExternalLink" label="Open zipbox.ai" onPress={() => void openExternal(ZIPBOX_URL)} />
        </View>
      </Card>
    </Stack>
  );
}
