import { z } from "zod";
import { pageSnapshotSchema } from "./page.js";

export const categorySchema = z
  .string()
  .max(120)
  // Keep Unicode checks at runtime: JSON Schema cannot carry the JS `u` flag,
  // and some MCP clients reject Unicode property escapes in schema patterns.
  .refine(
    (value) => /^[\p{L}\p{M}\p{N} &+/'().,-]+$/u.test(value),
    "Use a short pool name without special control characters.",
  )
  .transform((value) => value.normalize("NFKC").trim().replace(/ +/g, " "))
  .pipe(
    z
      .string()
      .min(1)
      .max(60)
      .refine((value) => /[\p{L}\p{N}]/u.test(value)),
  );
export const views = ["All drops", "Saved", "Trash"] as const;
export const preferencesSchema = z
  .object({ aiSearchEnabled: z.boolean() })
  .strict();
export const storageSchema = z
  .object({
    attachmentBytes: z.number().int().nonnegative(),
    activeBytes: z.number().int().nonnegative(),
    trashBytes: z.number().int().nonnegative(),
    abandonedBytes: z.number().int().nonnegative(),
    expiredBytes: z.number().int().nonnegative(),
    attachmentLimitBytes: z.number().int().positive(),
    dropCount: z.number().int().nonnegative(),
    dropLimit: z.number().int().positive(),
    textBytes: z.number().int().nonnegative(),
    textLimitBytes: z.number().int().positive(),
  })
  .strict();
export const settingsSchema = z
  .object({
    aiConfigured: z.boolean(),
    chatgpt: z
      .object({
        enabled: z.boolean(),
        planAvailable: z.boolean(),
        connected: z.boolean(),
        planConnected: z.boolean(),
        planRequired: z.boolean(),
      })
      .strict()
      .optional(),
    connectedApps: z.number().int().nonnegative(),
    trashRetentionDays: z.literal(7),
    aiSearchEnabled: z.boolean().optional(),
    storage: storageSchema.optional(),
  })
  .strict();
export type LibrarySettings = z.infer<typeof settingsSchema>;
export const idSchema = z.string().uuid();
export const currentPasswordSchema = z.string().min(1).max(128);
export const newPasswordSchema = z.string().min(15).max(128);
// A single ASCII mailbox, never a display name, recipient list or header.
export const emailSchema = z
  .string()
  .max(254)
  .trim()
  .toLowerCase()
  .email()
  .regex(/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/);
export const loginIdentifierSchema = z.union([
  emailSchema,
  z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(40)
    .regex(/^[a-z0-9][a-z0-9_-]*$/),
]);
export const emailChallengeSchema = z
  .object({
    requestId: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    code: z.string().regex(/^[0-9]{6}$/),
  })
  .strict();
export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(40)
  .regex(
    /^[a-z0-9][a-z0-9_-]*$/,
    "Use letters, numbers, underscores or hyphens.",
  );
export const recoveryCodeSchema = z
  .string()
  .max(100)
  .trim()
  .regex(/^[A-Za-z0-9_-]{43}$/);
export const securityInfoSchema = z
  .object({
    email: emailSchema.nullable().optional(),
    emailAuthEnabled: z.boolean().optional(),
    recoveryEnabled: z.boolean(),
    recoveryCreatedAt: z.string().datetime().nullable(),
    sessions: z
      .array(
        z
          .object({
            id: idSchema,
            label: z.string().min(1).max(80),
            createdAt: z.string().datetime(),
            lastSeenAt: z.string().datetime(),
            expiresAt: z.string().datetime(),
            current: z.boolean(),
          })
          .strict(),
      )
      .max(50),
  })
  .strict();
export type SecurityInfo = z.infer<typeof securityInfoSchema>;
const boundedUrl = (limit: number) =>
  z
    .string()
    .trim()
    .max(limit)
    .url()
    .refine((value) => {
      try {
        const url = new URL(value);
        return (
          ["https:", "http:"].includes(url.protocol) &&
          !url.username &&
          url.href.length <= limit &&
          !url.password
        );
      } catch {
        return false;
      }
    }, "Use an HTTP or HTTPS URL without credentials.");
export const urlSchema = boundedUrl(2048);
// Historical limits were applied before URL percent encoding and case folding.
export const archivedUrlSchema = boundedUrl(2048 * 9);
const tagSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .refine(
    (tag) => tag.toLowerCase().length <= 40,
    "Use up to 40 characters per normalized tag.",
  );
export const fieldsSchema = z.object({
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().max(4000).default(""),
  category: categorySchema.default("Uncategorized"),
  tags: z
    .array(tagSchema)
    .max(12)
    .default([])
    .transform((tags) => [...new Set(tags.map((tag) => tag.toLowerCase()))]),
  notes: z.string().trim().max(8000).default(""),
});
export const sourceInputSchema = z
  .object({
    originalText: z.string().max(50000).default(""),
    url: z.union([urlSchema, z.literal("")]).default(""),
    attachmentId: idSchema.optional(),
    retrievalId: idSchema.optional(),
  })
  .strict();
export const draftSchema = z
  .object({ source: sourceInputSchema, fetchPage: z.boolean().optional() })
  .strict()
  .refine(
    ({ source }) =>
      Boolean(source.originalText.trim() || source.url || source.attachmentId),
    "Add text, a link, or a file first.",
  );
export const draftResultSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().max(4000),
    category: categorySchema,
    tags: z.array(tagSchema).max(12),
    extractedText: z.string().max(12000),
    sourceUrl: z.union([urlSchema, z.literal("")]).default(""),
  })
  .strict();
export type DraftResult = z.infer<typeof draftResultSchema>;
export const captureDraftResultSchema = z
  .object({
    draft: draftResultSchema,
    retrieval: z
      .object({ id: idSchema, snapshot: pageSnapshotSchema })
      .strict()
      .optional(),
    retrievalNotice: z.string().max(1000).optional(),
    draftNotice: z.string().max(1000).optional(),
  })
  .strict();
export type CaptureDraftResult = z.infer<typeof captureDraftResultSchema>;
export const saveSchema = fieldsSchema
  .extend({
    requestId: idSchema,
    source: sourceInputSchema.optional(),
    sourceId: idSchema.optional(),
    allowDuplicate: z.boolean().default(false),
    reviewedTranscription: z.string().max(50000).nullable().optional(),
  })
  .strict()
  .refine(
    (v) => Boolean(v.source) !== Boolean(v.sourceId),
    "Provide source or sourceId, not both.",
  );
export const searchSchema = z
  .object({
    query: z.string().trim().max(300).default(""),
    mode: z.enum(["keyword", "semantic", "hybrid"]).default("hybrid"),
    category: categorySchema.optional(),
    view: z.enum(views).default("All drops"),
    tag: z.string().trim().max(40).optional(),
    before: z.string().datetime().optional(),
    after: z.string().datetime().optional(),
    limit: z.number().int().min(1).max(100).default(30),
    ranking: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    offset: z.number().int().min(0).max(100000).default(0),
  })
  .strict();
export const updateSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    summary: z.string().trim().max(4000).optional(),
    category: categorySchema.optional(),
    tags: z
      .array(tagSchema)
      .max(12)
      .transform((tags) => [...new Set(tags.map((tag) => tag.toLowerCase()))])
      .optional(),
    notes: z.string().trim().max(8000).optional(),
    id: idSchema,
    revision: z.number().int().positive(),
    isSaved: z.boolean().optional(),
    reviewedTranscription: z.string().max(50000).nullable().optional(),
  })
  .strict();
export const deleteSchema = z
  .object({ id: idSchema, revision: z.number().int().positive() })
  .strict();
export const fileParamSchema = z
  .object({
    download_url: z.string().url().max(4096),
    file_id: z.string().min(1).max(300),
    file_name: z.string().min(1).max(255).optional(),
    // Compatibility for already-open widgets using the previous descriptor.
    filename: z.string().min(1).max(255).optional(),
    mime_type: z
      .enum([
        "image/png",
        "image/jpeg",
        "image/webp",
        "application/pdf",
        "text/plain",
        "text/markdown",
        "text/csv",
        "application/json",
        "application/octet-stream",
      ])
      .optional(),
  })
  .strict();
export type SaveInput = z.input<typeof saveSchema>;
export type SearchInput = z.input<typeof searchSchema>;
export type Item = {
  id: string;
  sourceId: string;
  title: string;
  summary: string;
  category: string;
  isSaved: boolean;
  trashedAt: string | null;
  deleteAfter: string | null;
  tags: string[];
  notes: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  sourceUrl: string;
  hasImage: boolean;
  reviewedTranscription?: string | null;
  transcriptionUpdatedAt?: string | null;
  transcriptionProvenance?: "original" | "reviewed";
  excerpt?: string;
  fileType?: string;
  matchType?: "keyword" | "semantic" | "both";
  matchSnippet?: string;
};
export type Source = {
  id: string;
  originalText: string;
  url: string;
  createdAt: string;
  hasImage: boolean;
  hasFile: boolean;
  filename: string | null;
  mime: string | null;
  pageSnapshot?: import("./page.js").PageSnapshot | null;
};
export type SearchResult = {
  items: Item[];
  total: number;
  counts: Record<string, number>;
  categories: string[];
  /** Same order as categories. Omitted by earlier clients. */
  poolCounts?: number[];
  aiAvailable: boolean;
  pageAvailable?: boolean;
  ranking?: string;
  aiSearchEnabled?: boolean;
  mode: "keyword" | "semantic" | "hybrid";
  searchNotice?: string;
  searchIndex?: { total: number; indexed: number; pending: number };
};
