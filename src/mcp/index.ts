import { advertiseEvents } from './initialize.ts';
import {
  McpServer,
  Server,
  readRequestBody,
  hostHeaderValidationResponse,
  originValidationResponse,
  isJSONRPCRequest,
  isSpecType,
  isJsonContentType,
  isLegacyRequest,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '@modelcontextprotocol/server';
import { createMcpHandler } from 'agents/mcp/server';
import { schemas } from '../core/guards.ts';
import { invoke } from '../core/index.ts';
import { Problem, json, type Actor, type Row } from '../db/index.ts';
import { events, type Hooks } from '../events.ts';
import { evaluate, type ModelEnv } from '../models.ts';
const info = { name: 'cueloop', version: '0.1.0' };
const descriptions = {
  ensure_work: 'Resolve or create by stable work key.',
  get_work_context: 'Read current state, notes, cues and execution evidence before acting.',
  list_active_works: 'List active and muted work.',
  update_work_notes: 'Replace only your own versioned notes.',
  create_cue: 'Request a human decision with facts and explicit scope.',
  revise_cue: 'Submit a complete revision of your open cue.',
  list_pending_decisions: 'Pull actionable decisions and a separate reconciliation queue.',
  ack_decision: 'Claim once. Recheck state and target before acting.',
  report_execution: 'Report outcome and evidence once.',
  reconcile_execution: 'Resolve an unknown result after checking external effects.',
};
export async function mcp(
  req: Request,
  env: Hooks & ModelEnv & { MCP_HOST?: string },
  ctx: ExecutionContext,
  a: Actor,
) {
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  const body = await readRequestBody(req);
  if (body.tooLarge) return new Response(null, { status: 413 });
  const msg: Row = JSON.parse(body.text);
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string')
    return Response.json(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
      { status: 400 },
    );
  const rpc = (result: Row) => Response.json({ jsonrpc: '2.0', id: msg.id, result });
  const capable = a.scopes.includes('events') && a.scopes.includes('list_pending_decisions');
  if (['events/list', 'events/subscribe', 'events/unsubscribe'].includes(msg.method)) {
    try {
      return rpc(await events(env, a, msg.method, msg.params ?? {}));
    } catch (e) {
      const code =
        e instanceof Problem
          ? e.message
          : e instanceof Error && e.name === 'TimeoutError'
            ? 'timeout'
            : 'challenge_failed';
      return Response.json({
        jsonrpc: '2.0',
        id: msg.id,
        error: {
          code: code === 'FORBIDDEN' ? -32003 : -32015,
          message: 'CallbackEndpointError',
          data: { reason: code.toLowerCase() },
        },
      });
    }
  }
  if (msg.method === 'server/discover')
    return rpc({
      resultType: 'complete',
      supportedVersions: ['2026-07-28'],
      serverInfo: info,
      capabilities: { tools: {}, ...(capable ? { events: {} } : {}) },
    });
  async function call(name: keyof typeof schemas, input: Row) {
    let result: Row,
      isError = false;
    try {
      result = await invoke(env.DB, a, name, input, (r) => {
        if (name === 'create_cue' || name === 'revise_cue') ctx.waitUntil(evaluate(env, r));
      });
    } catch (e) {
      isError = true;
      const code = e instanceof Problem ? e.message : 'INTERNAL';
      result = {
        code,
        retryable: code === 'RETRY_CONFLICT',
        suggested_action: code.startsWith('STALE')
          ? 'call_get_work_context'
          : code.startsWith('MISSING') || code === 'INVALID_ARGUMENT'
            ? 'fill_required_fields'
            : 'stop',
        ...(e instanceof Problem ? e.details : {}),
      };
    }
    return {
      isError,
      structuredContent: result,
      content: [{ type: 'text' as const, text: json(result) }],
    };
  }
  const allowedHostnames = env.MCP_HOST ? [env.MCP_HOST] : ['localhost', '127.0.0.1'];
  const allowedOriginHostnames = env.MCP_HOST ? [env.MCP_HOST, 'chatgpt.com'] : allowedHostnames;
  // Streamable HTTP permits a single JSON response. Keep the SDK's classification,
  // envelope and host checks, without allocating a transport or opening an SSE stream.
  // The full handler below owns modern negotiation, tasks and all exceptional paths.
  const tool = msg.params?.name;
  const version = req.headers.get('mcp-protocol-version');
  const accept = req.headers.get('accept');
  const direct =
    msg.method === 'tools/call' &&
    typeof tool === 'string' &&
    Object.hasOwn(schemas, tool) &&
    a.scopes.includes(tool) &&
    !Object.hasOwn(msg.params, 'task');
  if (
    direct &&
    (version === null || SUPPORTED_PROTOCOL_VERSIONS.includes(version)) &&
    !req.headers.has('mcp-name') &&
    !req.headers.has('mcp-method') &&
    accept?.includes('application/json') &&
    accept.includes('text/event-stream') &&
    isJsonContentType(req.headers.get('content-type')) &&
    isJSONRPCRequest(msg) &&
    isSpecType.CallToolRequest(msg) &&
    (await isLegacyRequest(req, msg))
  ) {
    const rejected =
      hostHeaderValidationResponse(req, allowedHostnames) ??
      originValidationResponse(req, allowedOriginHostnames);
    if (rejected) return rejected;
    if (req.signal.aborted) return new Response(null, { status: 499 });
    return rpc(await call(tool as keyof typeof schemas, msg.params.arguments ?? {}));
  }
  const handler = createMcpHandler(
    () => {
      // Modern protocol and header negotiation still go through the SDK.
      if (direct) {
        const server = new Server(info, { capabilities: { tools: {} } });
        server.setRequestHandler('tools/call', async ({ params }) => {
          if (params.name !== tool) throw new Problem('FORBIDDEN');
          return call(tool as keyof typeof schemas, msg.params.arguments ?? {});
        });
        return server;
      }
      const server = new McpServer(info);
      for (const name of Object.keys(schemas) as (keyof typeof schemas)[]) {
        if (!a.scopes.includes(name)) continue;
        server.registerTool(
          name,
          { description: descriptions[name], inputSchema: schemas[name].shape },
          // Keep strict unknown-field validation even if the registry normalizes inputs.
          () => call(name, msg.params?.arguments ?? {}),
        );
      }
      return server;
    },
    {
      route: '/mcp',
      legacy: 'stateless',
      allowedHostnames,
      allowedOriginHostnames,
      corsOptions: false,
    },
  );
  const r = await handler.fetch(req, { parsedBody: msg });
  if (capable && msg.method === 'initialize' && r.ok) {
    return advertiseEvents(r);
  }
  return r;
}
