// Thin OpenAI-compatible Chat Completions client. No SDK, plain fetch.
// Config comes from env (see .env): LLM_BASE_URL, LLM_API_KEY,
// LLM_MODEL_FAST (Nar parsing, Papatya tool turns), LLM_MODEL_CHAT (streaming replies).
// The API key never leaves this module and is never logged.

export interface LlmEnv {
  LLM_BASE_URL?: string;
  LLM_API_KEY?: string;
  LLM_MODEL_FAST?: string;
  LLM_MODEL_CHAT?: string;
}

export interface LlmToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface LlmMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: LlmToolCall[];
  tool_call_id?: string;
  name?: string;
  /** Assistant only, from completions: the model's reasoning text (`reasoning_content` or `reasoning`). Never sent back. */
  reasoning?: string;
}

export interface LlmTool {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface Llm {
  /** Model ids from env; callers pick fast (parse/tools) or chat (replies). */
  readonly models: { fast?: string; chat?: string };
  /** One-shot JSON completion (response_format json_object). Returns the raw JSON text. */
  json(model: string, messages: LlmMessage[], opts?: LlmOpts): Promise<string>;
  /** Non-streaming chat completion; returns the assistant message (may carry tool_calls and `reasoning`). */
  chat(model: string, messages: LlmMessage[], opts?: LlmOpts & { tools?: LlmTool[] }): Promise<LlmMessage>;
  /** Streaming completion; yields content deltas. Reasoning is ignored. `tools` is only needed when `messages`
   *  already contain a tool exchange (Anthropic requires the definitions then); the model is told not to call them. */
  stream(model: string, messages: LlmMessage[], opts?: LlmOpts & { tools?: LlmTool[] }): AsyncGenerator<string>;
}

export interface LlmOpts {
  signal?: AbortSignal;
  timeoutMs?: number;
}

const JSON_TIMEOUT_MS = 6_000;
const CHAT_TIMEOUT_MS = 15_000;
const STREAM_TIMEOUT_MS = 60_000;
const ANTHROPIC_MAX_TOKENS = 8192;

function combineSignals(signals: (AbortSignal | undefined)[]): AbortSignal | undefined {
  const live = signals.filter((s): s is AbortSignal => s !== undefined);
  if (!live.length) return undefined;
  if (live.length === 1) return live[0];
  return AbortSignal.any(live);
}

/** The provider serves Claude models only through the Anthropic Messages shape (POST {base}/messages). */
export function isAnthropicModel(model: string): boolean {
  return /^claude-/i.test(model);
}

type AnthropicBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string };
interface AnthropicMessage {
  role: "user" | "assistant";
  content: string | AnthropicBlock[];
}

function parseArgs(raw: string): unknown {
  try {
    const v = JSON.parse(raw || "{}") as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** OpenAI-style messages → Anthropic Messages body parts. System messages become `system`; a tool exchange becomes
 *  tool_use / tool_result blocks, with consecutive tool results merged into one user turn. */
export function toAnthropic(messages: LlmMessage[]): { system: string; messages: AnthropicMessage[] } {
  const system: string[] = [];
  const out: AnthropicMessage[] = [];
  for (const m of messages) {
    if (m.role === "system") {
      if (m.content) system.push(m.content);
    } else if (m.role === "user") {
      out.push({ role: "user", content: m.content ?? "" });
    } else if (m.role === "assistant") {
      const blocks: AnthropicBlock[] = [];
      if (m.content?.trim()) blocks.push({ type: "text", text: m.content });
      for (const c of m.tool_calls ?? []) {
        blocks.push({ type: "tool_use", id: c.id, name: c.function.name, input: parseArgs(c.function.arguments) });
      }
      if (blocks.length) out.push({ role: "assistant", content: m.tool_calls?.length ? blocks : (m.content ?? "") });
    } else {
      const result: AnthropicBlock = { type: "tool_result", tool_use_id: m.tool_call_id ?? "", content: m.content ?? "" };
      const last = out.at(-1);
      if (last?.role === "user" && Array.isArray(last.content) && last.content.every((b) => b.type === "tool_result")) {
        last.content.push(result);
      } else {
        out.push({ role: "user", content: [result] });
      }
    }
  }
  return { system: system.join("\n\n"), messages: out };
}

function anthropicTools(tools: LlmTool[] | undefined): Record<string, unknown> {
  if (!tools?.length) return {};
  return {
    tools: tools.map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters })),
  };
}

/** Anthropic response content blocks → one assistant message in the OpenAI-style shape the bots use. */
export function fromAnthropic(content: unknown): LlmMessage {
  const blocks = Array.isArray(content) ? (content as Record<string, unknown>[]) : [];
  const text = blocks.filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text as string).join("");
  const thinking = blocks.filter((b) => b.type === "thinking" && typeof b.thinking === "string").map((b) => b.thinking as string).join(" ").trim();
  const calls: LlmToolCall[] = blocks
    .filter((b) => b.type === "tool_use" && typeof b.name === "string")
    .map((b) => ({ id: String(b.id), type: "function" as const, function: { name: b.name as string, arguments: JSON.stringify(b.input ?? {}) } }));
  return {
    role: "assistant",
    content: text || null,
    ...(calls.length ? { tool_calls: calls } : {}),
    ...(thinking ? { reasoning: thinking } : {}),
  };
}

export function createLlm(env: LlmEnv): Llm | null {
  const baseUrl = env.LLM_BASE_URL?.trim().replace(/\/+$/, "");
  const apiKey = env.LLM_API_KEY?.trim();
  if (!baseUrl || !apiKey) return null;

  async function post(path: string, body: Record<string, unknown>, opts: LlmOpts & { stream?: boolean }): Promise<Response> {
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? (opts.stream ? STREAM_TIMEOUT_MS : JSON_TIMEOUT_MS));
    const signal = combineSignals([timeout, opts.signal]);
    const res = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
        ...(path === "/messages" ? { "anthropic-version": "2023-06-01" } : {}),
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`LLM-Fehler ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
    }
    return res;
  }

  async function chatOnce(model: string, messages: LlmMessage[], opts: LlmOpts & { tools?: LlmTool[]; jsonObject?: boolean } = {}): Promise<LlmMessage> {
    const timeoutMs = opts.timeoutMs ?? CHAT_TIMEOUT_MS;
    if (isAnthropicModel(model)) {
      const converted = toAnthropic(messages);
      const system = opts.jsonObject ? `${converted.system}\n\nAntworte ausschließlich mit einem gültigen JSON-Objekt.` : converted.system;
      const res = await post(
        "/messages",
        { model, max_tokens: ANTHROPIC_MAX_TOKENS, ...(system ? { system } : {}), messages: converted.messages, ...anthropicTools(opts.tools) },
        { ...opts, timeoutMs },
      );
      const data = (await res.json()) as { content?: unknown };
      if (!Array.isArray(data.content)) throw new Error("LLM hat keine Antwort geliefert.");
      return fromAnthropic(data.content);
    }
    const res = await post(
      "/chat/completions",
      {
        model,
        messages,
        ...(opts.tools?.length ? { tools: opts.tools } : {}),
        ...(opts.jsonObject ? { response_format: { type: "json_object" } } : {}),
      },
      { ...opts, timeoutMs },
    );
    const data = (await res.json()) as {
      choices?: {
        message?: {
          role?: string;
          content?: string | null;
          tool_calls?: LlmToolCall[];
          reasoning_content?: unknown;
          reasoning?: unknown;
        };
      }[];
    };
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error("LLM hat keine Antwort geliefert.");
    const reasoning = [msg.reasoning_content, msg.reasoning].find((r): r is string => typeof r === "string" && r.trim() !== "");
    return {
      role: "assistant",
      content: typeof msg.content === "string" ? msg.content : null,
      ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}),
      ...(reasoning ? { reasoning } : {}),
    };
  }

  interface SseFrame {
    event: string;
    data: string;
    json: unknown;
    done: boolean;
  }

  function lineEndingLengthAt(buf: string, index: number): number {
    const ch = buf[index];
    if (ch === "\n") return 1;
    if (ch !== "\r") return 0;
    if (index + 1 >= buf.length) return 0;
    return buf[index + 1] === "\n" ? 2 : 1;
  }

  function frameEnd(buf: string): { index: number; length: number } | null {
    for (let index = 0; index < buf.length; index++) {
      const first = lineEndingLengthAt(buf, index);
      if (!first) continue;
      const second = lineEndingLengthAt(buf, index + first);
      if (second) return { index, length: first + second };
    }
    return null;
  }

  async function* sseFrames(res: Response): AsyncGenerator<SseFrame> {
    if (!res.body) throw new Error("LLM-Stream ohne Body.");
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let cut: { index: number; length: number } | null;
        while ((cut = frameEnd(buf))) {
          const frame = buf.slice(0, cut.index);
          buf = buf.slice(cut.index + cut.length);
          let event = "";
          const dataLines: string[] = [];
          for (const line of frame.split(/\r\n|\r|\n/)) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) {
              let data = line.slice(5);
              if (data.startsWith(" ")) data = data.slice(1);
              dataLines.push(data);
            }
          }
          const data = dataLines.join("\n");
          if (!data) continue;
          if (data.trim() === "[DONE]") {
            yield { event, data, json: null, done: true };
            continue;
          }
          try {
            yield { event, data, json: JSON.parse(data) as unknown, done: false };
          } catch {
            /* ignore malformed keep-alive chunks */
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  function streamErrorMessage(frame: SseFrame): string | null {
    if (typeof frame.json !== "object" || frame.json === null) return null;
    const obj = frame.json as Record<string, unknown>;
    const error = obj.error;
    if (typeof error === "string" && error.trim()) return error;
    if (typeof error === "object" && error !== null) {
      const message = (error as Record<string, unknown>).message;
      if (typeof message === "string" && message.trim()) return message;
    }
    if ((frame.event === "error" || obj.type === "error") && typeof obj.message === "string" && obj.message.trim()) return obj.message;
    return null;
  }

  const PREMATURE_STREAM_END = "LLM-Stream endete vorzeitig.";

  return {
    models: { fast: env.LLM_MODEL_FAST, chat: env.LLM_MODEL_CHAT },
    async json(model, messages, opts = {}) {
      const msg = await chatOnce(model, messages, { ...opts, jsonObject: true, timeoutMs: opts.timeoutMs ?? JSON_TIMEOUT_MS });
      if (!msg.content) throw new Error("LLM hat keinen Text geliefert.");
      return msg.content;
    },
    chat(model, messages, opts = {}) {
      return chatOnce(model, messages, opts);
    },
    async *stream(model, messages, opts = {}) {
      if (isAnthropicModel(model)) {
        const converted = toAnthropic(messages);
        const tools = anthropicTools(opts.tools);
        const res = await post(
          "/messages",
          {
            model,
            max_tokens: ANTHROPIC_MAX_TOKENS,
            stream: true,
            ...(converted.system ? { system: converted.system } : {}),
            messages: converted.messages,
            ...tools,
            ...("tools" in tools ? { tool_choice: { type: "none" } } : {}),
          },
          { ...opts, stream: true },
        );
        let terminal = false;
        for await (const frame of sseFrames(res)) {
          if (frame.done) continue;
          const error = streamErrorMessage(frame);
          if (error) throw new Error(`LLM-Fehler: ${error}`);
          const ev = frame.json as { type?: string; delta?: { type?: string; text?: unknown } };
          if (ev.type === "message_stop") {
            terminal = true;
            break;
          }
          if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && typeof ev.delta.text === "string" && ev.delta.text) {
            yield ev.delta.text;
          }
        }
        if (!terminal) throw new Error(PREMATURE_STREAM_END);
        return;
      }
      const res = await post(
        "/chat/completions",
        {
          model,
          messages,
          stream: true,
          ...(opts.tools?.length ? { tools: opts.tools, tool_choice: "none" } : {}),
        },
        { ...opts, stream: true },
      );
      let terminal = false;
      for await (const frame of sseFrames(res)) {
        if (frame.done) {
          terminal = true;
          break;
        }
        const error = streamErrorMessage(frame);
        if (error) throw new Error(`LLM-Fehler: ${error}`);
        const content = (frame.json as { choices?: { delta?: { content?: unknown } }[] }).choices?.[0]?.delta?.content;
        if (typeof content === "string" && content) yield content;
      }
      if (!terminal) throw new Error(PREMATURE_STREAM_END);
    },
  };
}
