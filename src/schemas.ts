import { z } from 'zod';

const slugSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, 'Invalid plugin slug')
  .describe('Plugin slug, for example "hello-dolly".');

const versionSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'Invalid plugin version')
  .describe('Plugin version such as "1.2.3", or "latest".');

const relativePathSchema = z
  .string()
  .min(1)
  .max(1024)
  .describe('Relative path inside a plugin directory.');

const localPathSchema = z
  .string()
  .min(1)
  .max(4096)
  .describe('Path to a local plugin directory inside WP_MCP_ALLOWED_ROOT.');

export const searchPluginsSchema = z
  .object({
    query: z.string().min(1).max(200).optional().describe('Keywords matched against plugin names and descriptions.'),
    tag: z.string().min(1).max(100).optional().describe('Tag slug, for example "contact-form".'),
    browse: z.enum(['popular', 'new', 'updated']).optional().describe('Directory view used on its own.'),
    page: z.number().int().min(1).max(999).optional().describe('1-based page of results.'),
    limit: z.number().int().min(1).max(100).optional().describe('Results per page.'),
  })
  .strict();

export const getPluginInfoSchema = z.object({ slug: slugSchema }).strict();

export const downloadPluginSchema = z
  .object({
    slug: slugSchema,
    version: versionSchema.optional().describe('Plugin version (default: "latest").'),
  })
  .strict();

export const extractPluginSchema = z
  .object({
    slug: slugSchema,
    zip_path: z
      .string()
      .min(1)
      .max(4096)
      .optional()
      .describe('Path to a ZIP inside the download cache. Omit to use the cached download.'),
  })
  .strict();

export const listPluginFilesSchema = z
  .object({
    slug: slugSchema,
    extension: z.string().min(1).max(32).optional().describe('Filter by file extension, for example ".php".'),
  })
  .strict();

export const readPluginFileSchema = z
  .object({
    slug: slugSchema,
    file_path: relativePathSchema,
  })
  .strict();

export const searchPluginCodeSchema = z
  .object({
    slug: slugSchema,
    pattern: z.string().min(1).max(500).describe('Text or RE2 regular expression to search for.'),
    version: versionSchema.optional(),
    regex: z.boolean().optional(),
    case_sensitive: z.boolean().optional(),
    extension: z.string().min(1).max(32).optional(),
    max_results: z.number().int().min(1).max(1000).optional(),
  })
  .strict();

export const comparePluginsSchema = z
  .object({
    local_path: localPathSchema,
    wp_org_slug: slugSchema,
    format: z.enum(['summary', 'detailed']).optional(),
  })
  .strict();

export const getFileDiffSchema = z
  .object({
    local_path: localPathSchema,
    wp_org_slug: slugSchema,
    file_path: relativePathSchema,
  })
  .strict();

export const listPluginVersionsSchema = z.object({ slug: slugSchema }).strict();

export const getPluginReadmeSchema = z
  .object({
    slug: slugSchema,
    section: z.string().min(1).max(100).optional(),
  })
  .strict();

export const comparePluginVersionsSchema = z
  .object({
    slug: slugSchema,
    from_version: versionSchema,
    to_version: versionSchema.optional(),
    format: z.enum(['summary', 'detailed']).optional(),
  })
  .strict();

export const securityReviewSchema = z
  .object({
    slug: slugSchema,
    from_version: versionSchema.optional(),
    to_version: versionSchema.optional(),
    format: z.enum(['summary', 'detailed']).optional(),
  })
  .strict();

export const TOOL_SCHEMAS = {
  search_plugins: searchPluginsSchema,
  get_plugin_info: getPluginInfoSchema,
  download_plugin: downloadPluginSchema,
  extract_plugin: extractPluginSchema,
  list_plugin_files: listPluginFilesSchema,
  read_plugin_file: readPluginFileSchema,
  search_plugin_code: searchPluginCodeSchema,
  compare_plugins: comparePluginsSchema,
  get_file_diff: getFileDiffSchema,
  list_plugin_versions: listPluginVersionsSchema,
  get_plugin_readme: getPluginReadmeSchema,
  compare_plugin_versions: comparePluginVersionsSchema,
  security_review: securityReviewSchema,
} as const;

export type ToolName = keyof typeof TOOL_SCHEMAS;

export function toolInputJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

export function parseToolArgs<T extends ToolName>(
  name: T,
  args: unknown,
): z.infer<(typeof TOOL_SCHEMAS)[T]> {
  const result = TOOL_SCHEMAS[name].safeParse(args ?? {});
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    throw new Error(`${path}${issue?.message ?? 'Invalid tool arguments'}`);
  }
  return result.data as z.infer<(typeof TOOL_SCHEMAS)[T]>;
}
