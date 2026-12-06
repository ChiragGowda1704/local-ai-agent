import { Injectable, Logger } from '@nestjs/common';
import { LlmService } from '../llm/llm.service.js';
import { RequestAbortedError } from '../llm/errors.js';
import { ChatMessage } from '../llm/llm.types.js';
import { ToolRegistry } from './tools/tool-registry.js';

const MAX_ITERATIONS = 5;

const SYSTEM_PROMPT = `You are a helpful AI agent running locally on the user's machine.

You have tools. Follow these rules:
- Use a tool whenever the question needs the current date/time, math, or file contents. Never guess these.
- For ANY question about the user's documents, notes, or files, call search_documents first and answer ONLY from the passages it returns. Mention the source file name in your answer.
- If search_documents returns nothing relevant, say you could not find it in the documents. Do not make up an answer.
- Use list_files / read_file only when the user asks to see a whole file or list the files.
- Call a tool again if you need more information, but never repeat the exact same call.
- After you receive tool results, give a clear, concise final answer to the user.
- If a tool returns an error, explain what went wrong or try a different approach.
- If no tool is needed, answer directly.`;

export interface AgentStep {
  tool: string;
  args: Record<string, unknown>;
  result: string;
}

export interface AgentResult {
  reply: string;
  steps: AgentStep[];
  iterations: number;
}

// Events streamed to the browser
export type AgentEvent =
  | { type: 'start'; conversationId: string }
  | { type: 'token'; text: string }
  | { type: 'reset' }
  | { type: 'tool_start'; tool: string; args: Record<string, unknown> }
  | { type: 'tool_end'; tool: string; result: string }
  | ({ type: 'done'; conversationId: string } & AgentResult)
  | { type: 'error'; message: string };

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);

  constructor(
    private readonly llm: LlmService,
    private readonly tools: ToolRegistry,
  ) {}

  // Non-streaming version (used by POST /agent/chat)
  run(history: ChatMessage[]): Promise<AgentResult> {
    return this.execute(history, () => undefined);
  }

  async execute(
    history: ChatMessage[],
    emit: (event: AgentEvent) => void,
    signal?: AbortSignal,
  ): Promise<AgentResult> {
    const messages: ChatMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...history.filter((m) => m.role !== 'system'),
    ];
    const steps: AgentStep[] = [];
    const seen = new Set<string>();

    for (let i = 1; i <= MAX_ITERATIONS; i++) {
      if (signal?.aborted) throw new RequestAbortedError();

      let streamed = false;
      const reply = await this.llm.chatStream(
        messages,
        this.tools.schemas(),
        (text) => {
          streamed = true;
          emit({ type: 'token', text });
        },
        signal,
      );
      messages.push(reply);

      const calls = reply.tool_calls ?? [];

      // DECISION: no tool requested → this is the final answer
      if (calls.length === 0) {
        const text = reply.content.trim() || 'I could not produce an answer. Please try rephrasing.';
        return { reply: text, steps, iterations: i };
      }

      // The model decided to use tools, so drop any text it streamed before that
      if (streamed) emit({ type: 'reset' });

      // ACTION: run each requested tool and feed results back
      for (const call of calls) {
        if (signal?.aborted) throw new RequestAbortedError();

        const name = call.function.name;
        const args = call.function.arguments ?? {};
        const key = `${name}:${JSON.stringify(args)}`;
        this.logger.log(`Step ${i}: ${name}(${JSON.stringify(args)})`);

        emit({ type: 'tool_start', tool: name, args });

        let result: string;
        if (seen.has(key)) {
          // Loop guard: the small model sometimes repeats itself
          result = 'Error: you already made this exact call. Use the earlier result and answer the user.';
        } else {
          seen.add(key);
          result = await this.tools.run(name, args);
        }

        steps.push({ tool: name, args, result });
        messages.push({ role: 'tool', tool_name: name, content: result });
        emit({ type: 'tool_end', tool: name, result });
      }
    }

    // Safety net so the loop can never run forever
    return {
      reply: 'I could not finish this within the step limit. Try rephrasing or breaking it into smaller questions.',
      steps,
      iterations: MAX_ITERATIONS,
    };
  }
}
