// Holds the client context from contribute() so screens can reach APIs that
// their props do not carry (openSettings).
import type { PluginClientContext } from "@getpaseo/plugin/client";

export const SCREEN_MAIN = "zipper";
export const SCREEN_PROFILE = "zipper-profile";
export const SCREEN_JOB = "zipper-job";
export const SETTINGS_ID = "zipper-settings";

let current: PluginClientContext | null = null;

export function setClient(client: PluginClientContext | null): void {
  current = client;
}

export function openZipperSettings(): void {
  current?.openSettings(SETTINGS_ID);
}

export function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
