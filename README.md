# Zipper for Paseo

Run [Paseo](https://paseo.sh) agents and scheduled automations on [Zipbox](https://zipbox.ai) VMs.
A box keeps its files, tools and checkouts between runs. A paused box costs nothing.

![Boxes](screenshots/1-boxes.png)

> Zipper is an independent community plugin. It is not affiliated with, endorsed by, or supported by Zipbox (zipbox.ai) or Paseo.

## Features

### Boxes as Paseo hosts

- Create a new box, or adopt a box you already have.
- Zipper installs the Paseo daemon on the box through the Zipbox command API (no SSH) and adds the box to your Paseo hosts over Paseo's relay. The box never has to reach your machine, so no Tailscale or open ports.
- Pause, wake, restart, unregister and delete boxes from the **Zipper** screen, or let your agents do it with the `zipper_*` tools.
- Idle boxes pause after a time you set. A paused box's host is disabled, so Paseo does not keep retrying it; waking re-enables it.

### Automation profiles

![Automations](screenshots/2-automations-overview.png)

A profile is one scheduled job.

- **Targets:** one or more git repos on boxes. The same job runs on each.
- **After run, per target:** keep the box on, pause it (now or after a delay), or pause it only if the run woke it. A pause waits for other agents on the box, including agents run outside Paseo.
- **Harness and model:** Claude Code, Codex, Pi or OpenCode.
- **Schedule:** every few minutes or hours, daily, specific days, monthly or cron, with the next run times shown. Zipper keeps the schedule itself, so it can wake a paused box.
- **Tools and keys:** CLI tools the job needs, and keys it reads as environment variables (from Zipbox keys).
- **Permissions:** the harness's unattended mode, or only what the harness settings allow.

### Step-by-step editor, Verify setup and Save & prepare

The profile editor walks through Job, Where, Agent, When and Review. Every setting has an (i) explanation.

![Review](screenshots/3-automations-review.png)

- **Verify setup** checks every box without changing anything. A paused box is woken to look and paused again.
- **Save & prepare** saves the profile and fixes what it can on each box:

1. Wake, adopt or (with your OK) create the box, and make it a Paseo host.
2. Give the box's Paseo daemon the box's Zipbox environment (git helper, saved keys, PATH).
3. Clone the repo onto the box.
4. Install the harness and check its sign-in and its Paseo provider status.
5. Install missing tools.
6. Open Zipbox's key form for missing keys.

When a step needs you, it links to the box desktop. Each run checks again and skips a target with a clear list instead of starting a broken agent.

### Agents on your boxes

A box is a normal Paseo host: start agents and workspaces on it from Paseo.

![In use](screenshots/4-in-use.png)

### Notifications

- ntfy, Paseo app push, or a webhook in JSON, Slack or Discord format. Webhooks can be HMAC-signed.
- Events: run started, run finished, run failed, box not ready, box paused.
- Optional AI summary: the run's own agent writes a short catch-up for the "Run finished" message.

## Setup

1. Turn on **Settings → Plugins → Enable plugins** in Paseo.
2. Install: `paseo plugin add git:noctjar/paseo-plugin-zipper` (or a local checkout: `paseo plugin install /path/to/paseo-plugin-zipper`).
3. Open **Settings → Zipper** and add your Zipbox API key (`zb_…`).

The daemon host needs the `paseo` CLI on its PATH (Zipper drives box daemons with it). Set `ZIPPER_PASEO_BIN` in the daemon's environment if it lives elsewhere.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| Zipbox API key | — | Kept in `$PASEO_HOME/plugin-data/zipper/secrets.json` (mode 600), not in Paseo settings |
| API URL | Zipbox default | Control-plane URL override |
| Default tier | `s` | Tier for new boxes |
| Name prefix | `paseo` | Prefix for generated box names |
| Pause idle boxes after | `30` min | 0 turns idle pausing off |
| When a box is unregistered | delete | `delete`, `pause` or `keep`. Adopted boxes are never deleted |
| Recreate missing boxes | off | Create a new box when a registered box was deleted outside Paseo |
| Link base URL | — | "Open Paseo" link in notifications |

## How it differs from Zipper for BB

- Boxes are Paseo hosts reached over the relay instead of BB machines; Tailscale is no longer needed.
- Paseo plugins cannot add CLI commands. Use the Zipper screen, or the `zipper_boxes`, `zipper_box_action`, `zipper_profiles` and `zipper_run_profile` tools that agents on your daemon get.
- Starting an agent directly on a paused box's host does not wake it: wake the box first (Zipper screen or `zipper_box_action`). Scheduled runs wake boxes themselves.
- There are no BB global variables: notification tokens are stored by Zipper, and job keys come from Zipbox keys.

## Read before you use it

- The Paseo daemon on each box runs agents with full access to that box.
- **Skip permissions** lets an unattended agent do anything on the box without asking.
- Zipper runs the box daemon as the systemd service `zipper-paseo`, with the keys you saved in Zipbox in its environment.
- A box's relay connection URI is a credential for its daemon. Zipper keeps it in its secrets file and never sends it to the app.

## License

MIT
