import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createSdkMcpServer, query, tool, type Options } from '@anthropic-ai/claude-agent-sdk';
import { AGENT_MCP_SERVER } from '@mock-coding/shared';
import {
  TOOL_DESCRIPTIONS,
  executeTool,
  toolSchemas,
  toolsForMode,
  type ToolName,
} from './tools.js';
import type { AgentProvider, AgentTurnInput, AgentTurnResult } from './provider.js';
import { isolatedSdkOptions, subscriptionEnv } from '../llm/sdkIsolation.js';
import { fromAnthropicUsage, type LlmUsage } from '../llm/usage.js';
import { z } from 'zod';

const SESSION_FILE = 'agent-session.json';

/** The SDK's `tool()` wants a raw Zod shape; our schemas are ZodObjects. */
function rawShape(name: ToolName): z.ZodRawShape {
  const schema = toolSchemas[name];
  if (!(schema instanceof z.ZodObject)) throw new Error(`tool schema for ${name} is not an object`);
  return schema.shape;
}

interface AgentSessionFile {
  sessionId: string;
}

/**
 * Claude subscription provider (SPEC §6): runs the `claude` CLI login already present on the
 * host through the Agent SDK, with built-in tools disabled and our five tools exposed through an
 * in-process MCP server. The CLI process runs in an empty host dir; the workspace is only
 * reachable through the MCP tools, and commands run inside the session container.
 */
export function createSubscriptionProvider(opts: {
  model: string | undefined;
  sessionDir: string;
  cwd: string;
}): AgentProvider {
  return {
    id: 'claude-subscription',
    keepsHistory: true,
    async streamTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
      const stored = await readAgentSession(opts.sessionDir);
      const host = input.host;

      const mcpServer = createSdkMcpServer({
        name: AGENT_MCP_SERVER,
        version: '1.0.0',
        tools: toolsForMode(host.mode).map((name) =>
          tool(name, TOOL_DESCRIPTIONS[name], rawShape(name), (args: unknown) =>
            executeTool(host, name, args).then((result) => ({
              content: [{ type: 'text' as const, text: result.text }],
              isError: result.isError,
            })),
          ),
        ),
      });

      const controller = new AbortController();
      const onAbort = () => controller.abort();
      input.signal.addEventListener('abort', onAbort, { once: true });

      const options: Options = {
        cwd: opts.cwd,
        systemPrompt: { type: 'custom', prompt: input.system },
        mcpServers: { [AGENT_MCP_SERVER]: mcpServer },
        tools: [],
        // No host settings/plugins/claude.ai connectors: they cost ≈ 340k tokens per call and
        // are tools the candidate's agent must not have (llm/sdkIsolation.ts).
        ...isolatedSdkOptions(),
        permissionMode: 'bypassPermissions',
        allowedTools: toolsForMode(host.mode).map((name) => `mcp__${AGENT_MCP_SERVER}__${name}`),
        includePartialMessages: true,
        maxTurns: 32,
        abortController: controller,
        // Never let an ambient API key override the subscription login.
        env: subscriptionEnv(),
        ...(opts.model ? { model: opts.model } : {}),
        ...(stored ? { resume: stored } : {}),
      };

      let text = '';
      let assistantText = '';
      let sawStreamText = false;
      let stopReason = 'end_turn';
      let resultSessionId = stored;
      let usage: LlmUsage | undefined;

      try {
        for await (const msg of query({ prompt: input.prompt, options })) {
          if (msg.type === 'stream_event') {
            const event = (
              msg as { event?: { type?: string; delta?: { type?: string; text?: string } } }
            ).event;
            if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
              const delta = event.delta.text ?? '';
              if (delta) {
                sawStreamText = true;
                text += delta;
                input.host.emit({ type: 'text', delta });
              }
            }
          } else if (msg.type === 'assistant') {
            // Tool calls are executed by the MCP server (which emits their own events); text is
            // streamed above. Collect it as a fallback for transports without partial events.
            for (const block of msg.message.content) {
              if (block.type === 'text') assistantText += block.text;
            }
          } else if (msg.type === 'result') {
            usage = fromAnthropicUsage(msg.usage, msg.num_turns, msg.total_cost_usd);
            if (msg.subtype === 'success') {
              resultSessionId = msg.session_id;
              stopReason = msg.stop_reason ?? 'end_turn';
            } else {
              const error = (msg as { errors?: { message?: string }[] }).errors?.[0]?.message;
              throw new Error(error || `Claude agent session ended (${msg.subtype})`);
            }
          }
        }
        if (!sawStreamText && assistantText) {
          text += assistantText;
          input.host.emit({ type: 'text', delta: assistantText });
        }
      } finally {
        input.signal.removeEventListener('abort', onAbort);
      }

      if (resultSessionId) await saveAgentSession(opts.sessionDir, resultSessionId);
      return { text, stopReason, sessionId: resultSessionId, ...(usage ? { usage } : {}) };
    },
  };
}

async function readAgentSession(sessionDir: string): Promise<string | undefined> {
  try {
    const parsed = JSON.parse(
      await readFile(path.join(sessionDir, SESSION_FILE), 'utf8'),
    ) as Partial<AgentSessionFile>;
    return typeof parsed.sessionId === 'string' && parsed.sessionId ? parsed.sessionId : undefined;
  } catch {
    return undefined;
  }
}

/** "New conversation": forget the SDK transcript id so the next turn starts a fresh session. */
export async function clearAgentSession(sessionDir: string): Promise<void> {
  await rm(path.join(sessionDir, SESSION_FILE), { force: true });
}

async function saveAgentSession(sessionDir: string, sessionId: string): Promise<void> {
  await mkdir(sessionDir, { recursive: true, mode: 0o700 });
  await writeFile(
    path.join(sessionDir, SESSION_FILE),
    `${JSON.stringify({ sessionId }, null, 2)}\n`,
    { mode: 0o600 },
  );
}
