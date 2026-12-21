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
const instructions = [
  'CueLoop is a Human-in-the-Loop steering inbox and shared secondary memory.',
  'Act like a proactive chief of staff / executive secretary: prepare a concrete recommendation before asking the human.',
  'WHEN NOT TO CREATE A CUE:',
  '- Do NOT create a cue for non-destructive personal prep (e.g. ordering personal meeting notes or private summaries). Do those autonomously and save them directly.',
  '- Do NOT ask an open-ended "What should I do?" without a hypothesis, recommended option, and concrete next action.',
  '- Do NOT resurface muted, resolved_elsewhere, unchanged deferred_to_pc, or already pending_pickup/leased/needs_reconciliation works.',
  'WHEN TO CREATE A CUE (1 CUE = 1 TARGET / 1 PRIMARY OPERATION):',
  '- Create a cue only when human judgment or steering changes a single concrete, observable downstream operation (e.g. updating a task description with a reverse-scheduled plan, creating one specific subtask, updating a draft, or correcting a shifted premise/goal). Never bundle updating a parent item and creating multiple subtasks into one cue.',
  '- Always call ensure_work / get_work_context first to read confirmed_state, standing_constraints, suppression, pending decisions, and prior notes.',
  'HOW TO WRITE A HIGH-CLARITY CUE:',
  '- Set presentation_mode="framed_proposal" (default) with proposal_summary and at most one option marked is_recommended=true. Use "evidence_first" when premises or goals changed so raw facts appear before the question and options.',
  '- Provide options[] with unique IDs and fill options[].effect with the exact destination and action, plus options[].draft_preview whenever text, schedule plans, or message drafts will be written.',
  '- Never write vague will_change like "prepare a memo" without naming where it lands. Populate target_ref (label, url, version, write_guard) with 1 allowed_operations entry for existing targets, clickable https:// URLs in facts[].source_id_or_url, and expires_at for the final decision deadline.',
  'EXECUTION DISCIPLINE:',
  '- Use list_pending_decisions as the source of truth, verify get_work_context and expires_at (stop with unapplied if expired before side effects; never blindly retry after side effects), claim once via ack_decision (5-min lease), prioritize human instruction over selected option, execute strictly within allowed_operations/will_change, report honest evidence with artifact_refs links (and copyable_patch body-only) via report_execution, and update work notes with next check date.',
].join('\n');
const descriptions = {
  ensure_work:
    'Resolve an existing Work by stable external_ref or dedup_key, or create it once. Call before get_work_context when work_id is unknown.',
  get_work_context:
    'Read confirmed_state (goal, constraints, suppression), agent notes, open/past cues, decisions, and executions before proposing or acting.',
  list_active_works: 'List active and muted Works to avoid duplicate or suppressed proposals.',
  update_work_notes:
    'Replace only your own versioned progress/handoff note for a Work (record next deliverable, milestones, owner, dependencies, and next check date; never mutates human confirmed_state).',
  create_cue:
    'Request a human decision/steering cue ONLY for 1 concrete target and 1 primary operation (never bundle parent update + multiple subtask creations, and never gate non-destructive personal prep). Include proposal_summary, target_ref (label, url, version, write_guard when updating an existing target), options[] with unique IDs, one is_recommended=true, per-option effect and draft_preview, clickable source URLs, and expires_at for time-bound decisions.',
  revise_cue:
    'Submit a complete revised version of your open cue when facts, deadlines, proposal, or scope materially changed. Do not revise deferred_to_pc cues unless premises materially changed.',
  list_pending_decisions:
    'Pull actionable pending_pickup decisions (source of truth) and a separate needs_reconciliation queue.',
  ack_decision:
    'Exclusively claim a pending_pickup decision (5-minute lease) after verifying confirmed_state_version and expires_at, restating what will and will not be touched.',
  report_execution:
    'Report honest execution outcome (applied_in_place, prepared_safe_artifact, unapplied, failed, or unknown) with concrete evidence, artifact_refs links, and body-only copyable_patch.',
  reconcile_execution:
    'Resolve a needs_reconciliation/unknown execution after checking external state; only retry when confirmed_no_effect=true.',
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
      instructions,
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
      const server = new McpServer(info, { instructions });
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
