import {
  BadGatewayException,
  GatewayTimeoutException,
  HttpException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { RequestAbortedError } from './errors.js';
import { ChatMessage, OllamaChatResponse, ToolCall, ToolSchema } from './llm.types.js';

const TIMEOUT_MS = 180_000;

@Injectable()
export class LlmService {
  private readonly logger = new Logger(LlmService.name);
  private readonly baseUrl = process.env.OLLAMA_URL ?? 'http://localhost:11434';
  private readonly model = process.env.OLLAMA_MODEL ?? 'qwen2.5:7b';

  private signals(signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    return { timeout, combined: signal ? AbortSignal.any([signal, timeout]) : timeout };
  }

  private async request(
    messages: ChatMessage[],
    tools: ToolSchema[] | undefined,
    stream: boolean,
    signal: AbortSignal,
  ): Promise<Response> {
    const res = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        messages,
        tools,
        stream,
        options: { temperature: 0.3, num_ctx: 8192 },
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

  async chat(
    messages: ChatMessage[],
    tools?: ToolSchema[],
    signal?: AbortSignal,
  ): Promise<ChatMessage> {
    const { timeout, combined } = this.signals(signal);
    try {
      const res = await this.request(messages, tools, false, combined);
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
  ): Promise<ChatMessage> {
    const { timeout, combined } = this.signals(signal);
    try {
      const res = await this.request(messages, tools, true, combined);
      if (!res.body) throw new BadGatewayException('Ollama returned an empty stream');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let content = '';
      const toolCalls: ToolCall[] = [];

      const handleLine = (line: string) => {
        if (!line.trim()) return;
        const chunk = JSON.parse(line) as { message?: ChatMessage; error?: string };
        if (chunk.error) throw new BadGatewayException(`Ollama error: ${chunk.error}`);
        const m = chunk.message;
        if (!m) return;
        if (m.content) {
          content += m.content;
          onToken(m.content);
        }
        if (m.tool_calls?.length) toolCalls.push(...m.tool_calls);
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
