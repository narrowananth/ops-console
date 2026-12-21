import {
  htmlRenderSchema,
  type McpCallToolResult,
  mcpAppSchema,
  mcpAppToolInfoSchema,
  mcpCallToolResultSchema,
} from '@ops-console/shared';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { ApiError, apiBlob, apiGet, apiSend } from './api';

/** The pages the agent published with `html_render` and the MCP Apps under its tool calls, for a Session's page. */
export const agentPageKeys = {
  htmlRender: (sessionId: string, callId: string) => ['html-render', sessionId, callId] as const,
  mcpApps: (sessionId: string) => ['mcp-apps', sessionId] as const,
  toolInfo: (sessionId: string, callId: string, name: string) => ['mcp-app-tool', sessionId, callId, name] as const,
};

const base = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}`;

/**
 * The page an `html_render` call published. Until the call ends the page is not there yet: while the message streams
 * the query asks again each second; after, a page that never came (the call was refused) stays absent.
 */
export function useHtmlRender(sessionId: string, callId: string, streaming: boolean) {
  return useQuery({
    queryKey: agentPageKeys.htmlRender(sessionId, callId),
    queryFn: () =>
      apiGet(
        `${base(sessionId)}/html-renders/${encodeURIComponent(callId)}`,
        z.object({ data: htmlRenderSchema }),
      ).then((body) => body.data),
    retry: false,
    refetchInterval: (query) =>
      streaming && query.state.error instanceof ApiError && query.state.error.status === 404 ? 1000 : false,
  });
}

/** A published page's HTML, its policy and bootstrap first. */
export const htmlRenderDocument = (sessionId: string, callId: string): Promise<string> =>
  apiBlob(`${base(sessionId)}/html-renders/${encodeURIComponent(callId)}/document`).then((blob) => blob.text());

/** The Session's captured MCP Apps. */
export function useMcpApps(sessionId: string) {
  return useQuery({
    queryKey: agentPageKeys.mcpApps(sessionId),
    queryFn: () =>
      apiGet(`${base(sessionId)}/mcp-apps`, z.object({ data: z.array(mcpAppSchema) })).then((body) => body.data),
    enabled: sessionId !== '',
  });
}

/** An app's HTML, its policy first; the frame adds the bridge's bootstrap. */
export const mcpAppDocument = (sessionId: string, callId: string): Promise<string> =>
  apiBlob(`${base(sessionId)}/mcp-apps/${encodeURIComponent(callId)}/document`).then((blob) => blob.text());

const app = (sessionId: string, callId: string) => `${base(sessionId)}/mcp-apps/${encodeURIComponent(callId)}`;

export const mcpAppToolInfo = (sessionId: string, callId: string, name: string) =>
  apiSend('POST', `${app(sessionId, callId)}/tool-info`, { name }, z.object({ data: mcpAppToolInfoSchema })).then(
    (body) => body.data,
  );

/** The tool's definition, for the app's host context; undefined until it is read or when it cannot be. */
export function useMcpAppToolDefinition(sessionId: string, callId: string, name: string) {
  return useQuery({
    queryKey: agentPageKeys.toolInfo(sessionId, callId, name),
    queryFn: () => mcpAppToolInfo(sessionId, callId, name).then((info) => info.tool ?? null),
    retry: false,
    staleTime: 60_000,
  });
}

export const mcpAppCallTool = (
  sessionId: string,
  callId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<McpCallToolResult> =>
  apiSend(
    'POST',
    `${app(sessionId, callId)}/tools/call`,
    { name, arguments: args },
    z.object({ data: mcpCallToolResultSchema }),
  ).then((body) => body.data);

export const mcpAppReadResource = (sessionId: string, callId: string, uri: string) =>
  apiSend(
    'POST',
    `${app(sessionId, callId)}/resources/read`,
    { uri },
    z.object({ data: z.object({ contents: z.array(z.unknown()) }) }),
  ).then((body) => body.data);

export const mcpAppSetModelContext = (
  sessionId: string,
  callId: string,
  context: { content?: unknown[]; structured_content?: Record<string, unknown> },
) => apiSend('PUT', `${app(sessionId, callId)}/model-context`, context, z.unknown());
