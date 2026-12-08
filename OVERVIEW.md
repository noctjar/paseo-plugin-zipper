Zipper runs your Paseo agents on Zipbox VMs (https://zipbox.ai). A box keeps its files, tools and checkouts between runs. A paused box costs nothing.

> Independent community plugin. Not affiliated with, endorsed by, or supported by Zipbox (zipbox.ai) or Paseo.

## What it does

- Creates a new box, or adopts a box you already have.
- Installs the Paseo daemon on the box and adds it to your Paseo hosts over the relay. No SSH, no open ports, no Tailscale.
- Pauses, wakes, restarts and deletes boxes from the **Zipper** screen. Agents on your daemon can list, wake and pause boxes and run profiles with the `zipper_*` tools.
- Pauses idle boxes after a time you set.

## Automation profiles

A profile is one scheduled job. It holds:

- One or more targets: a git repo on a box. Each target has its own after-run choice: keep on, pause after a delay, or pause only if the run woke the box.
- The harness (Claude Code, Codex, Pi or OpenCode), the model and the prompt.
- A schedule: every few minutes or hours, daily, specific days, monthly or cron. Zipper keeps the schedule itself, so it can wake paused boxes.
- The CLI tools and keys the job needs.
- Notifications to ntfy, Paseo push, or a webhook (JSON, Slack or Discord). An optional AI summary replaces the final reply in the "Run finished" message.

**Verify setup** checks each box without changing anything; **Save & prepare** fixes what it can. Together they cover the Paseo daemon, the repo checkout, the harness, its sign-in, tools and keys. When a step needs you, it links to the box desktop.

Zipper never creates a box unless you allow it.

## What Zipper installs and connects to

Zipper only acts on boxes when you add a box, wake one, run Save & prepare, or a profile you scheduled runs.

- **On each box:** the Paseo CLI (`@getpaseo/cli` from npm, the same version as your daemon), run as the systemd service `zipper-paseo`; the harness you pick, through ZipOS's own installer (OpenCode from npm when ZipOS has none); the CLI tools you list, with apt or your own command; a git include for Zipbox's GitHub credential helper; and a root-only file that gives the daemon the box's Zipbox environment.
- **On your daemon host:** nothing is installed. Zipper keeps its state and secrets (your Zipbox key, box connection links, notification tokens) in `$PASEO_HOME/plugin-data/zipper`, readable only by your user.
- **Network:** the Zipbox API at zipbox.ai with your key; your boxes' Paseo daemons through the Paseo relay; and only the notification channels you add (ntfy, webhooks, Paseo push).
- Zipper never creates or deletes a box without you asking for it.

## Requirements

- A Zipbox account and API key. Zipper keeps the key in its own owner-only file, not in Paseo settings.
- The `paseo` CLI on the daemon host's PATH.
- Targets need a git remote, so Zipper can clone them onto the box.

## Read before you use it

- The Paseo daemon on each box runs agents with full access to that box.
- **Skip permissions** lets an unattended agent do anything on the box without asking.
- Zipper runs the box daemon as a systemd service with the keys you saved in Zipbox in its environment.

## Disclaimer

Zipper is an independent community plugin. It is not affiliated with, endorsed by, or supported by Zipbox (zipbox.ai) or Paseo.
