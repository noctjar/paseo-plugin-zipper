// Automation profiles: everything a scheduled job needs on its boxes.
import { PROFILE_NAME_PATTERN } from "../shared/constants";
import { profileSchema, type Profile } from "../shared/contracts";
import type { Stores } from "./store";

const key = (name: string) => `profile/${name}`;

export function getProfile(stores: Stores, name: string): Profile | null {
  const parsed = profileSchema.safeParse(stores.state.get(key(name)));
  return parsed.success ? parsed.data : null;
}

export async function saveProfile(stores: Stores, profile: Profile): Promise<Profile> {
  const saved = profileSchema.parse({ ...profile, updatedAt: Date.now() });
  await stores.state.set(key(profile.name), saved);
  return saved;
}

export async function deleteProfile(stores: Stores, name: string): Promise<void> {
  await stores.state.delete(key(name));
  for (const entry of stores.secrets.list(`notify-secret/${name}/`)) await stores.secrets.delete(entry);
}

export function listProfiles(stores: Stores): Profile[] {
  return stores.state
    .list("profile/")
    .map((entry) => profileSchema.safeParse(stores.state.get(entry)))
    .filter((parsed) => parsed.success)
    .map((parsed) => parsed.data!)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Copy a profile under a new name (default <name>-copy, -copy-2, …). The copy
 * has no schedule: scheduling it is a separate, explicit step.
 */
export async function duplicateProfile(stores: Stores, source: Profile, requested?: string): Promise<Profile> {
  let name = requested?.trim() ?? "";
  if (name) {
    if (!PROFILE_NAME_PATTERN.test(name)) throw new Error("Profile names use lowercase letters, digits and hyphens (max 48).");
    if (getProfile(stores, name)) throw new Error(`A profile named ${name} already exists.`);
  } else {
    const base = `${source.name.slice(0, 40)}-copy`;
    name = base;
    for (let i = 2; getProfile(stores, name); i++) name = `${base}-${i}`;
  }
  const { schedule: _schedule, lastRunAt: _lastRunAt, ...rest } = source;
  const copy = await saveProfile(stores, {
    ...rest,
    name,
    ...(source.description ? { description: `${source.description} (copy)`.slice(0, 500) } : {}),
    updatedAt: Date.now(),
  });
  for (const channel of source.notify ?? []) {
    const value = stores.secrets.get<string>(`notify-secret/${source.name}/${channel.id}`);
    if (value) await stores.secrets.set(`notify-secret/${name}/${channel.id}`, value);
  }
  return copy;
}

/** Where a target's repo is cloned on its box. */
export function checkoutPath(repo: string): string {
  const base =
    repo
      .replace(/\.git$/, "")
      .split(/[/:]/)
      .filter(Boolean)
      .pop()
      ?.replace(/[^A-Za-z0-9._-]+/g, "-") || "project";
  return `/root/projects/${base}`;
}
