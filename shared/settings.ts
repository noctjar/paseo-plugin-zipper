// Non-secret settings, stored by Paseo per host. The Zipbox API key is not
// here: it lives in Zipper's own secret store (see server/store.ts), because
// Paseo settings are readable by every connected app.
import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { TIERS } from "./constants";

export const ON_REMOVE = ["delete", "pause", "keep"] as const;

export const zipperSettings = defineSettings({
  id: "zipper",
  scope: "host",
  version: 1,
  schema: z.object({
    apiUrl: z.string().default(""),
    defaultTier: z.enum(TIERS).default("s"),
    namePrefix: z.string().max(40).default("paseo"),
    /** Pause a box after this long with no agent activity; 0 turns idle pausing off. */
    idlePauseMinutes: z.number().int().min(0).max(7 * 24 * 60).default(30),
    /** What removing a box Zipper created does to it. Adopted boxes are never deleted. */
    onRemove: z.enum(ON_REMOVE).default("delete"),
    /** Create a new box when a registered box was deleted outside Paseo. */
    recreateMissing: z.boolean().default(false),
    /** Base URL for "Open agent" links in notifications, e.g. https://app.paseo.sh. */
    linkBaseUrl: z.string().default(""),
  }),
});
export type ZipperSettings = z.output<typeof zipperSettings.schema>;
