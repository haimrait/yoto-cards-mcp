import type { CallToolResult, InputRequiredResult, McpServer, ServerContext, ToolAnnotations } from '@modelcontextprotocol/server';
import type * as z from 'zod/v4';

import { fail } from './respond.js';

type Result = CallToolResult | InputRequiredResult;

/**
 * Registers a tool whose failures come back as readable tool errors (with a
 * "what to do" hint) instead of protocol errors the agent cannot act on.
 */
export function defineTool<S extends z.ZodObject>(
  server: McpServer,
  name: string,
  spec: { title: string; description: string; input: S; annotations?: ToolAnnotations; meta?: Record<string, unknown> },
  handler: (args: z.infer<S>, ctx: ServerContext) => Promise<Result>,
): void {
  server.registerTool(
    name,
    { title: spec.title, description: spec.description, inputSchema: spec.input, annotations: { title: spec.title, ...spec.annotations }, ...(spec.meta ? { _meta: spec.meta } : {}) },
    (async (args: z.infer<S>, ctx: ServerContext): Promise<Result> => {
      try {
        return await handler(args, ctx);
      } catch (error) {
        return fail(error, name);
      }
    }) as never,
  );
}

export const READ_ONLY: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };
export const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
export const DESTRUCTIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };
