import {
  BadGatewayException,
  GatewayTimeoutException,
  HttpException,
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { RequestAbortedError } from './errors.js';
import { ChatMessage, ToolCall, ToolSchema } from './llm.types.js';

const TIMEOUT_MS = 180_000;
const KEEP_ALIVE = '30m'; // Ollama: keep the model in memory between questions

type Stats = {
  total_duration?: number;
  load_duration?: number;
  prompt_eval_count?: number;
  prompt_eval_duration?: number;
  eval_count?: number;
  eval_duration?: number;
};

type PendingCall = { id?: string; extra?: unknown; name: string; args: string };

// Some providers (Gemini) reject a tool whose parameters have no properties.
// Such tools are sent without "parameters", and an empty "required" list is dropped.
function cleanTool(tool: ToolSchema): Record<string, unknown> {
  const { parameters, ...fn } = tool.function;
  const props = (parameters?.properties ?? {}) as Record<string, unknown>;
  if (Object.keys(props).length === 0) return { type: 'function', function: fn };
  const { required, ...rest } = parameters;
  const keepRequired = Array.isArray(required) && required.length > 0;
  return { type: 'function', function: { ...fn, parameters: keepRequired ? parameters : rest } };
}

@Injectable()
export class LlmService implements OnModuleInit {
  private readonly logger = new Logger(LlmService.name);

  // LLM_PROVIDER=openai switches to any OpenAI-compatible API (Gemini, Groq, OpenRouter, ...)
  private readonly cloud = process.env.LLM_PROVIDER === 'openai';

  // Ollama (local)
  private readonly baseUrl = process.env.OLLAMA_URL ?? 'http://localhost:11434';

  // OpenAI-compatible (cloud)
  private readonly apiBase = (
    process.env.LLM_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta/openai'
  ).replace(/\/+$/, '');
  private readonly apiKey = process.env.LLM_API_KEY ?? '';
  private readonly effort = process.env.LLM_REASONING_EFFORT?.trim();
  private readonly temperature = process.env.LLM_TEMPERATURE?.trim();

  private readonly defaultModel = this.cloud
    ? (process.env.LLM_MODEL ?? '')
    : (process.env.OLLAMA_MODEL ?? 'qwen2.5:7b');
  private readonly cloudModels = [
    ...new Set(
      [process.env.LLM_MODEL ?? '', ...(process.env.LLM_MODELS ?? '').split(',').map((s) => s.trim())].filter(Boolean),
    ),
  ];
  private installed: { names: string[]; at: number } | null = null;

  onModuleInit() {
    if (this.cloud) {
      if (!this.apiKey || !this.defaultModel) {
        this.logger.error('LLM_PROVIDER=openai needs LLM_API_KEY and LLM_MODEL to be set');
      } else {
        this.logger.log(`Using cloud model ${this.defaultModel} via ${this.apiBase}`);
      }
      return;
    }
    void this.warmUp(); // load the Ollama model now so the first question isn't slow
  }

  private async warmUp() {
    try {
      const started = Date.now();
      const res = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: this.defaultModel, messages: [], stream: false, keep_alive: KEEP_ALIVE }),
        signal: AbortSignal.timeout(120_000),
      });
      await res.text();
      this.logger.log(`Model ${this.defaultModel} warmed up in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    } catch (err) {
      this.logger.warn(`Warm-up skipped: ${(err as Error).message}`);
    }
  }

  // Models offered in the picker
  async listModels(): Promise<{ default: string; models: string[] }> {
    if (this.cloud) return { default: this.defaultModel, models: this.cloudModels };

    const now = Date.now();
    if (!this.installed || now - this.installed.at > 15_000) {
      try {
        const res = await fetch(`${this.baseUrl}/api/tags`, { signal: AbortSignal.timeout(5000) });
        const data = (await res.json()) as { models?: { name: string }[] };
        const names = (data.models ?? []).map((m) => m.name).filter((n) => !/embed/i.test(n));
        this.installed = { names, at: now };
      } catch {
        return { default: this.defaultModel, models: this.installed?.names ?? [this.defaultModel] };
      }
    }
    return { default: this.defaultModel, models: this.installed.names };
  }

  // Only allow models that are actually available
  private async resolveModel(requested?: string): Promise<string> {
    if (!requested || requested === this.defaultModel) return this.defaultModel;
    const { models } = await this.listModels();
    return models.includes(requested) ? requested : this.defaultModel;
  }

  private signals(signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    return { timeout, combined: signal ? AbortSignal.any([signal, timeout]) : timeout };
  }

  // Turns low-level failures into clear errors
  private translate(err: unknown, signal: AbortSignal | undefined, timeout: AbortSignal): Error {
    if (err instanceof RequestAbortedError || err instanceof HttpException) return err;
    if (signal?.aborted) return new RequestAbortedError();
    if (timeout.aborted) {
      return new GatewayTimeoutException(
        this.cloud ? 'The AI provider took too long to respond' : 'Ollama took too long to respond',
      );
    }
    if (this.cloud) {
      this.logger.error(`Cannot reach the AI provider: ${(err as Error).message}`);
      return new ServiceUnavailableException('Cannot reach the AI provider. Check LLM_BASE_URL and the network.');
    }
    this.logger.error(`Cannot reach Ollama at ${this.baseUrl}`, err as Error);
    return new ServiceUnavailableException('Cannot reach Ollama. Is it running on port 11434?');
  }

  chat(
    messages: ChatMessage[],
    tools?: ToolSchema[],
    signal?: AbortSignal,
    model?: string,
  ): Promise<ChatMessage> {
    return this.chatStream(messages, tools, () => undefined, signal, model);
  }

  // Streams tokens through onToken and returns the complete assistant message
  async chatStream(
    messages: ChatMessage[],
    tools: ToolSchema[] | undefined,
    onToken: (text: string) => void,
    signal?: AbortSignal,
    requestedModel?: string,
  ): Promise<ChatMessage> {
    const { timeout, combined } = this.signals(signal);
    try {
      const model = await this.resolveModel(requestedModel);
      return this.cloud
        ? await this.streamCloud(model, messages, tools, onToken, combined)
        : await this.streamOllama(model, messages, tools, onToken, combined);
    } catch (err) {
      throw this.translate(err, signal, timeout);
    }
  }

  /* ------------------------- Ollama ------------------------- */

  private async streamOllama(
    model: string,
    messages: ChatMessage[],
    tools: ToolSchema[] | undefined,
    onToken: (text: string) => void,
    signal: AbortSignal,
  ): Promise<ChatMessage> {
    const res = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        tools,
        stream: true,
        keep_alive: KEEP_ALIVE,
        options: { temperature: 0.3, num_ctx: 16384 },
      }),
      signal,
    });

    if (!res.ok) {
      const text = await res.text();
      this.logger.error(`Ollama error ${res.status}: ${text}`);
      throw new BadGatewayException(`Ollama returned ${res.status}: ${text}`);
    }
    if (!res.body) throw new BadGatewayException('Ollama returned an empty stream');

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    const toolCalls: ToolCall[] = [];

    const handleLine = (line: string) => {
      if (!line.trim()) return;
      const chunk = JSON.parse(line) as { message?: ChatMessage; error?: string; done?: boolean } & Stats;
      if (chunk.error) throw new BadGatewayException(`Ollama error: ${chunk.error}`);
      const m = chunk.message;
      if (m?.content) {
        content += m.content;
        onToken(m.content);
      }
      if (m?.tool_calls?.length) toolCalls.push(...m.tool_calls);
      if (chunk.done) this.logStats(model, chunk);
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        handleLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
      }
    }
    handleLine(buffer);

    return { role: 'assistant', content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) };
  }

  private logStats(model: string, s: Stats) {
    const sec = (ns?: number) => ((ns ?? 0) / 1e9).toFixed(1);
    const tps = s.eval_count && s.eval_duration ? (s.eval_count / (s.eval_duration / 1e9)).toFixed(1) : '?';
    this.logger.log(
      `${model}: load ${sec(s.load_duration)}s | prompt ${s.prompt_eval_count ?? 0} tok in ${sec(s.prompt_eval_duration)}s | generated ${s.eval_count ?? 0} tok at ${tps} tok/s | total ${sec(s.total_duration)}s`,
    );
  }

  /* ------------------- OpenAI-compatible (cloud) ------------------- */

  // Our messages use Ollama's shape; OpenAI-style APIs want tool-call ids and JSON-string arguments
  private toCloudMessages(messages: ChatMessage[]): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    let pending: string[] = [];
    let counter = 0;

    for (const m of messages) {
      if (m.role === 'assistant' && m.tool_calls?.length) {
        pending = [];
        out.push({
          role: 'assistant',
          content: m.content || null,
          tool_calls: m.tool_calls.map((tc) => {
            const id = tc.id ?? `call_${++counter}`;
            pending.push(id);
            return {
              id,
              type: 'function',
              function: { name: tc.function.name, arguments: JSON.stringify(tc.function.arguments ?? {}) },
              ...(tc.extra_content ? { extra_content: tc.extra_content } : {}),
            };
          }),
        });
      } else if (m.role === 'tool') {
        out.push({ role: 'tool', tool_call_id: pending.shift() ?? `call_${++counter}`, content: m.content });
      } else {
        out.push({ role: m.role, content: m.content });
      }
    }
    return out;
  }

  private async streamCloud(
    model: string,
    messages: ChatMessage[],
    tools: ToolSchema[] | undefined,
    onToken: (text: string) => void,
    signal: AbortSignal,
  ): Promise<ChatMessage> {
    if (!this.apiKey) throw new BadGatewayException('LLM_API_KEY is not set');
    const started = Date.now();

    const res = await fetch(`${this.apiBase}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({
        model,
        messages: this.toCloudMessages(messages),
        ...(tools?.length ? { tools: tools.map(cleanTool) } : {}),
        stream: true,
        ...(this.temperature ? { temperature: Number(this.temperature) } : {}),
        ...(this.effort ? { reasoning_effort: this.effort } : {}),
      }),
      signal,
    });

    if (!res.ok) {
      const text = (await res.text()).slice(0, 400);
      this.logger.error(`AI provider error ${res.status}: ${text}`);
      if (res.status === 400 && tools?.length) {
        this.logger.warn('The provider rejected the request, retrying without tools');
        return this.streamCloud(model, messages, undefined, onToken, signal);
      }
      if (res.status === 429) {
        throw new HttpException('The AI provider is rate limiting requests (free tier). Wait a minute and try again.', 429);
      }
      if (res.status === 401 || res.status === 403) throw new BadGatewayException('The AI provider rejected the API key');
      throw new BadGatewayException(`AI provider returned ${res.status}: ${text}`);
    }
    if (!res.body) throw new BadGatewayException('The AI provider returned an empty stream');

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    const calls: PendingCall[] = [];

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) return;
      const data = trimmed.slice(5).trim();
      if (!data || data === '[DONE]') return;

      const chunk = JSON.parse(data) as {
        error?: { message?: string };
        choices?: {
          delta?: {
            content?: string | null;
            tool_calls?: {
              index?: number;
              id?: string;
              extra_content?: unknown;
              function?: { name?: string; arguments?: string };
            }[];
          };
        }[];
      };
      if (chunk.error) throw new BadGatewayException(`AI provider error: ${chunk.error.message ?? 'unknown'}`);

      const delta = chunk.choices?.[0]?.delta;
      if (!delta) return;

      if (delta.content) {
        content += delta.content;
        onToken(delta.content);
      }

      for (const tc of delta.tool_calls ?? []) {
        let target: PendingCall | undefined;
        if (tc.id) target = calls.find((c) => c.id === tc.id);
        else if (tc.index !== undefined) target = calls[tc.index];
        else target = calls[calls.length - 1];

        // no id, no index, but a fresh function name while the last call is already named: it is a new call
        if (!target || (!tc.id && tc.index === undefined && tc.function?.name && target.name)) {
          target = { id: tc.id, name: '', args: '' };
          calls.push(target);
        }

        if (tc.id) target.id = tc.id;
        if (tc.extra_content) target.extra = tc.extra_content;
        if (tc.function?.name && !target.name) target.name = tc.function.name;
        if (tc.function?.arguments) target.args += tc.function.arguments;
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        handleLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
      }
    }
    handleLine(buffer);

    const toolCalls: ToolCall[] = calls
      .filter((c) => c.name)
      .map((c) => {
        let args: Record<string, unknown> = {};
        try {
          args = c.args ? (JSON.parse(c.args) as Record<string, unknown>) : {};
        } catch {
          args = {};
        }
        return {
          ...(c.id ? { id: c.id } : {}),
          ...(c.extra ? { extra_content: c.extra } : {}),
          function: { name: c.name, arguments: args },
        };
      });

    this.logger.log(`${model}: ${((Date.now() - started) / 1000).toFixed(1)}s total (cloud)`);
    return { role: 'assistant', content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) };
  }
}
