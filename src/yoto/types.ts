import * as z from 'zod/v4';

/**
 * Card shapes follow https://yoto.dev/reference/card-content-schema.
 * Every object is "loose": fields this server does not know about are kept
 * and written back unchanged, so editing a card never strips data Yoto or
 * the Yoto app added.
 */

export const DisplaySchema = z.looseObject({
  icon16x16: z.string().nullable().optional(),
  iconUrl16x16: z.string().optional(),
});

export const TrackSchema = z.looseObject({
  key: z.string(),
  title: z.string(),
  trackUrl: z.string(),
  type: z.enum(['audio', 'stream']).or(z.string()),
  format: z.string().optional(),
  duration: z.number().optional(),
  fileSize: z.number().optional(),
  channels: z.union([z.enum(['stereo', 'mono']), z.number()]).optional(),
  overlayLabel: z.string().optional(),
  display: DisplaySchema.nullable().optional(),
});
export type Track = z.infer<typeof TrackSchema>;

export const ChapterSchema = z.looseObject({
  key: z.string(),
  title: z.string(),
  overlayLabel: z.string().optional(),
  tracks: z.array(TrackSchema),
  display: DisplaySchema.nullable().optional(),
  duration: z.number().optional(),
  fileSize: z.number().optional(),
});
export type Chapter = z.infer<typeof ChapterSchema>;

export const CardContentSchema = z.looseObject({
  chapters: z.array(ChapterSchema).default([]),
  playbackType: z.string().optional(),
  config: z
    .looseObject({
      autoadvance: z.string().optional(),
      onlineOnly: z.boolean().optional(),
      resumeTimeout: z.number().optional(),
    })
    .optional(),
});

export const CardMetadataSchema = z.looseObject({
  description: z.string().optional(),
  category: z.string().optional(),
  cover: z.looseObject({ imageL: z.string().optional() }).optional(),
  media: z.looseObject({ duration: z.number().optional(), fileSize: z.number().optional() }).optional(),
  languages: z.array(z.string()).optional(),
  minAge: z.number().optional(),
  maxAge: z.number().optional(),
});

export const CardSchema = z.looseObject({
  cardId: z.string(),
  title: z.string(),
  content: CardContentSchema.default({ chapters: [] }),
  metadata: CardMetadataSchema.default({}),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type Card = z.infer<typeof CardSchema>;

/** A card before Yoto has assigned it an ID. */
export type NewCard = Pick<Card, 'title' | 'content' | 'metadata'> & Partial<Pick<Card, 'cardId' | 'createdAt' | 'updatedAt'>>;

export const CardListItemSchema = z.looseObject({
  cardId: z.string(),
  title: z.string().optional().default('(untitled)'),
  updatedAt: z.string().optional(),
  createdAt: z.string().optional(),
  metadata: z.looseObject({ cover: z.looseObject({ imageL: z.string().optional() }).optional() }).optional(),
});
export type CardListItem = z.infer<typeof CardListItemSchema>;

export const TranscodeSchema = z.looseObject({
  transcodedSha256: z.string().optional().nullable(),
  transcodedInfo: z
    .looseObject({
      duration: z.number().optional(),
      fileSize: z.number().optional(),
      channels: z.union([z.number(), z.string()]).optional(),
      format: z.string().optional(),
    })
    .optional()
    .nullable(),
});
export type Transcode = z.infer<typeof TranscodeSchema>;

export const DisplayIconSchema = z.looseObject({
  mediaId: z.string(),
  displayIconId: z.string().optional(),
  title: z.string().optional(),
  url: z.unknown().optional(),
  publicTags: z.array(z.string()).optional(),
});
export type DisplayIcon = z.infer<typeof DisplayIconSchema>;

export const DeviceSchema = z.looseObject({
  deviceId: z.string(),
  name: z.string().optional().default('Yoto player'),
  online: z.boolean().optional(),
  deviceType: z.string().optional(),
  deviceFamily: z.string().optional(),
});
export type Device = z.infer<typeof DeviceSchema>;

/** Player settings. Yoto stores most values as strings ("16", "07:30"); unknown fields are kept as they are. */
export type DeviceConfig = Record<string, unknown> & {
  alarms?: string[];
  ambientColour?: string;
  nightAmbientColour?: string;
  dayTime?: string;
  nightTime?: string;
  maxVolumeLimit?: string;
  nightMaxVolumeLimit?: string;
};

/** Yoto's published limits for one Make Your Own card. */
export const CARD_LIMITS = {
  maxTracks: 100,
  maxCardSeconds: 5 * 60 * 60,
  maxCardBytes: 500 * 1024 * 1024,
  maxTrackSeconds: 60 * 60,
  maxTrackBytes: 100 * 1024 * 1024,
} as const;

/** The only values Yoto accepts in `metadata.languages` (from the API's own validation error). */
export const CARD_LANGUAGES = ['en', 'en-gb', 'en-us', 'fr', 'fr-fr', 'es', 'es-es', 'es-419', 'de', 'it', 'nl', 'zh_Hans'] as const;

export const COVER_TYPES =['default', 'activities', 'music', 'myo', 'podcast', 'radio', 'sfx', 'stories'] as const;
export const CATEGORIES = ['none', 'stories', 'music', 'radio', 'podcast', 'sfx', 'activities', 'alarms'] as const;
