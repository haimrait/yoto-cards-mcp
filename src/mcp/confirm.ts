import {
  acceptedContent,
  CLIENT_CAPABILITIES_META_KEY,
  type CallToolResult,
  type ClientCapabilities,
  inputRequired,
  type InputRequiredResult,
  inputResponse,
  type McpServer,
  type ServerContext,
} from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

const ConfirmSchema = z.object({
  confirm: z.boolean().meta({ title: 'Yes, go ahead' }),
});

export function clientCapabilities(server: McpServer, ctx: ServerContext): ClientCapabilities | undefined {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  return (envelope?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined) ?? server.server.getClientCapabilities();
}

/** True when the client can show the parent a form (elicitation, form mode). */
export function canAskWithForm(server: McpServer, ctx: ServerContext): boolean {
  const elicitation = clientCapabilities(server, ctx)?.elicitation as Record<string, unknown> | undefined;
  if (!elicitation) return false;
  // `{}` predates modes and means form; a client that lists modes must list form.
  return Object.keys(elicitation).length === 0 || 'form' in elicitation;
}

/** True when the client can open a link for the parent itself (elicitation, URL mode). */
export function canOpenUrl(server: McpServer, ctx: ServerContext): boolean {
  const elicitation = clientCapabilities(server, ctx)?.elicitation as Record<string, unknown> | undefined;
  return Boolean(elicitation && 'url' in elicitation);
}

export type Confirmation = { confirmed: true } | { confirmed: false; result: CallToolResult | InputRequiredResult };

/**
 * Shows the parent a plan to approve when the client can show a form, and
 * otherwise lets the call through: for non-destructive work the skill's
 * "show the plan in chat first" rule is the fallback.
 */
export function approvePlan(server: McpServer, ctx: ServerContext, message: string): Confirmation {
  if (!canAskWithForm(server, ctx)) return { confirmed: true };
  return confirmAction(server, ctx, message, undefined);
}

/**
 * Gets the parent's go-ahead for something destructive.
 *
 * Where the client can show a confirmation form, the parent answers it
 * directly and the `confirm` argument is ignored, so an agent cannot approve
 * on the parent's behalf. Elsewhere, the tool returns a "confirmation needed"
 * result and the agent must ask in chat and call again with `confirm: true`.
 */
export function confirmAction(server: McpServer, ctx: ServerContext, message: string, confirmArg: boolean | undefined): Confirmation {
  if (canAskWithForm(server, ctx)) {
    const view = inputResponse(ctx.mcpReq.inputResponses, 'confirm');
    if (view.kind === 'elicit') {
      const answer = view.action === 'accept' ? acceptedContent(ctx.mcpReq.inputResponses, 'confirm', ConfirmSchema) : undefined;
      if (answer?.confirm === true) return { confirmed: true };
      return { confirmed: false, result: { content: [{ type: 'text', text: 'The parent did not confirm, so nothing was changed.' }] } };
    }
    return {
      confirmed: false,
      result: inputRequired({ inputRequests: { confirm: inputRequired.elicit({ message, requestedSchema: ConfirmSchema }) } }),
    };
  }
  if (confirmArg === true) return { confirmed: true };
  return {
    confirmed: false,
    result: {
      content: [
        {
          type: 'text',
          text: `Confirmation needed, nothing was changed yet: ${message}\nAsk the parent in plain words. Only if they clearly agree, call this tool again with the same arguments plus "confirm": true.`,
        },
      ],
    },
  };
}
