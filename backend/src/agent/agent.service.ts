import { Injectable, Logger } from '@nestjs/common';
import { LlmService } from '../llm/llm.service.js';
import { RequestAbortedError } from '../llm/errors.js';
import { ChatMessage } from '../llm/llm.types.js';
import { DocumentContext, DocumentContextService } from '../documents/document-context.service.js';
import { ToolRegistry } from './tools/tool-registry.js';

const MAX_ITERATIONS = 5;

const BASE_PROMPT = `You are Clank, a friendly and capable AI assistant that runs locally on the user's machine. Your tagline is "Less typing. More doing."

You can talk about anything. Answer general knowledge questions, explain concepts, write and debug code, brainstorm, draft emails, summarize text and give advice, just like ChatGPT or Claude. For these, answer directly and helpfully. Never say you cannot answer just because a question is not about the user's documents.

You also have tools. Use them when they help:
- calculator: for exact arithmetic. Never do arithmetic in your head.
- get_current_time: for the current date or time. Never guess it.
- search_documents: to look something up in the user's documents.
- list_files / read_file: to list files or read a whole file.

Style: be clear and concise. Use Markdown (lists, code blocks) when it helps. If you are not sure about something, say so instead of making it up.

If a tool returns an error, explain it or try another approach. Never repeat the exact same tool call.`;

function buildSystemPrompt(ctx: DocumentContext): string {
  if (!ctx.names.length) {
    return `${BASE_PROMPT}\n\nThe user has not added any documents to the knowledge base yet.`;
  }

  let section =
    `The user's knowledge base contains these files: ${ctx.names.join(', ')}.\n` +
    `Phrases like "my resume", "this document" or "the file" refer to these files.\n` +
    `If the user asks about their documents and you cannot find the answer in them, say so instead of guessing.`;

  if (ctx.excerpts) {
    section +=
      `\n\nExcerpts that may be relevant to the latest message are below. ` +
      `If the question is about the user's documents, answer from them and mention the file name. ` +
      `If the question is unrelated to them, ignore the excerpts and answer normally.\n\n` +
      `--- EXCERPTS ---\n${ctx.excerpts}\n--- END EXCERPTS ---`;
  }
  return `${BASE_PROMPT}\n\n${section}`;
}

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
    private readonly context: DocumentContextService,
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
    // Look up the user's documents for this message and put what's relevant in front of the model
    const lastUser = [...history].reverse().find((m) => m.role === 'user')?.content ?? '';
    const ctx = await this.context.build(lastUser);
    this.logger.log(
      `Document context: ${ctx.names.length} file(s), ${ctx.excerpts ? ctx.excerpts.length + ' chars of excerpts' : 'no excerpts'}`,
    );

    const messages: ChatMessage[] = [
      { role: 'system', content: buildSystemPrompt(ctx) },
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
          // Loop guard: the model sometimes repeats itself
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
