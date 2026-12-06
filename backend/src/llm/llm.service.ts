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
import { ChatMessage, OllamaChatResponse, ToolCall, ToolSchema } from './llm.types.js';

const TIMEOUT_MS = 180_000;
const KEEP_ALIVE = '30m'; // keep the model in memory between questions

type Stats = {
  total_duration?: number;
  load_duration?: number;
  prompt_eval_count?: number;
  prompt_eval_duration?: number;
  eval_count?: number;
  eval_duration?: number;
};

@Injectable()
export class LlmService implements OnModuleInit {
  private readonly logger = new Logger(LlmService.name);
  private readonly baseUrl = process.env.OLLAMA_URL ?? 'http://localhost:11434';
  private readonly defaultModel = process.env.OLLAMA_MODEL ?? 'qwen2.5:7b';
  private installed: { names: string[]; at: number } | null = null;

  // Load the chat model into memory at startup so the first question isn't slow
  onModuleInit() {
    void this.warmUp();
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

  // Chat models installed in Ollama (embedding models are hidden)
  async listModels(): Promise<{ default: string; models: string[] }> {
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

  // Only allow models that are actually installed
  private async resolveModel(requested?: string): Promise<string> {
    if (!requested || requested === this.defaultModel) return this.defaultModel;
    const { models } = await this.listModels();
    return models.includes(requested) ? requested : this.defaultModel;
  }

  private signals(signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    return { timeout, combined: signal ? AbortSignal.any([signal, timeout]) : timeout };
  }

  private async request(
    model: string,
    messages: ChatMessage[],
    tools: ToolSchema[] | undefined,
    stream: boolean,
    signal: AbortSignal,
  ): Promise<Response> {
    const res = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        tools,
        stream,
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
    return res;
  }

  // Turns low-level failures into clear errors
  private translate(err: unknown, signal: AbortSignal | undefined, timeout: AbortSignal): Error {
    if (err instanceof RequestAbortedError || err instanceof HttpException) return err;
    if (signal?.aborted) return new RequestAbortedError();
    if (timeout.aborted) return new GatewayTimeoutException('Ollama took too long to respond');
    this.logger.error(`Cannot reach Ollama at ${this.baseUrl}`, err as Error);
    return new ServiceUnavailableException('Cannot reach Ollama. Is it running on port 11434?');
  }

  private logStats(model: string, s: Stats) {
    const sec = (ns?: number) => ((ns ?? 0) / 1e9).toFixed(1);
    const tps = s.eval_count && s.eval_duration ? (s.eval_count / (s.eval_duration / 1e9)).toFixed(1) : '?';
    this.logger.log(
      `${model}: load ${sec(s.load_duration)}s | prompt ${s.prompt_eval_count ?? 0} tok in ${sec(s.prompt_eval_duration)}s | generated ${s.eval_count ?? 0} tok at ${tps} tok/s | total ${sec(s.total_duration)}s`,
    );
  }

  async chat(
    messages: ChatMessage[],
    tools?: ToolSchema[],
    signal?: AbortSignal,
    model?: string,
  ): Promise<ChatMessage> {
    const { timeout, combined } = this.signals(signal);
    try {
      const res = await this.request(await this.resolveModel(model), messages, tools, false, combined);
      const data = (await res.json()) as OllamaChatResponse;
      return data.message;
    } catch (err) {
      throw this.translate(err, signal, timeout);
    }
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
      const res = await this.request(model, messages, tools, true, combined);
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
    } catch (err) {
      throw this.translate(err, signal, timeout);
    }
  }
}
