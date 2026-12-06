import { Injectable, Logger } from '@nestjs/common';
import { LlmService } from '../llm/llm.service.js';
import { RequestAbortedError } from '../llm/errors.js';
import { ChatMessage } from '../llm/llm.types.js';
import { DocumentContextService } from '../documents/document-context.service.js';
import { RepoRow, ReposService } from '../repos/repos.service.js';
import { ToolContext } from './tools/tool.types.js';
import { ToolRegistry } from './tools/tool-registry.js';

const MAX_ITERATIONS = 5;
const MAX_ITERATIONS_REPO = 8; // reading code takes more steps

const BASE_PROMPT = `You are Clank, a friendly and capable AI assistant that runs locally on the user's machine. Your tagline is "Less typing. More doing."

You can talk about anything. Answer general knowledge questions, explain concepts, write and debug code, brainstorm, draft emails, summarize text and give advice, just like ChatGPT or Claude. For these, answer directly and helpfully. Never say you cannot answer just because a question is not about the user's documents.

You also have tools. Use them when they help:
- calculator: for exact arithmetic. Never do arithmetic in your head.
- get_current_time: for the current date or time. Never guess it.
- search_documents: to look something up in the user's documents.
- list_files / read_file: to list files or read a whole file.
- web_search: for anything recent or that may have changed: news, sports results and winners, prices, elections, "latest" or "current" anything. Your built-in knowledge has a cutoff and is out of date, so search first instead of guessing, and mention the source names in your answer.

You cannot open links or browse web pages yourself. If the user pastes a link, never pretend you have read it: say you cannot open it, and use web_search only if a search could help.

Style: be clear and concise. Use Markdown (lists, code blocks) when it helps. If you are not sure about something, say so instead of making it up.

If a tool returns an error, explain it or try another approach. Never repeat the exact same tool call.`;

const today = () =>
  new Date().toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

// Kept identical between messages so Ollama can cache the start of the prompt
function buildSystemPrompt(names: string[]): string {
  if (!names.length) {
    return `${BASE_PROMPT}\n\nToday's date is ${today()}.\n\nThe user has not added any documents to the knowledge base yet.`;
  }
  return (
    `${BASE_PROMPT}\n\nToday's date is ${today()}.\n\n` +
    `The user's knowledge base contains these files: ${names.join(', ')}.\n` +
    `Phrases like "my resume", "this document" or "the file" refer to these files.\n` +
    `If the user asks about their documents and you cannot find the answer in them, say so instead of guessing.`
  );
}

function buildRepoPrompt(repo: RepoRow, overview: string): string {
  return `You are Clank, an expert code assistant that runs locally on the user's machine. Your tagline is "Less typing. More doing."

The user selected the GitHub repository "${repo.owner}/${repo.name}" (${repo.file_count} files indexed) and wants to understand its code. Top level: ${overview}.

How to work:
- The first message may already include relevant code snippets. Use them, and use your tools when you need more.
- search_code finds code by meaning, grep_repo finds exact identifiers or strings, list_repo_files shows the structure, read_repo_file reads a file or a line range.
- Always look at the real code before answering. Never guess what a file contains and never invent files, functions or line numbers.
- Read the specific files you need, step by step. Never repeat the exact same tool call.
- Cite your sources. After each claim, write the location as inline code in the form \`path/to/file.ts:42-80\` (or \`path/to/file.ts:42\` for one line). Only cite lines you have actually seen.
- If the code does not answer the question, say so.
- Explain how the pieces connect, in clear and concise Markdown. Use short code blocks only when they help.
- web_search is available for questions about outside libraries or concepts.

Today's date is ${today()}.`;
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
    private readonly repos: ReposService,
  ) {}

  // Non-streaming version (used by POST /agent/chat)
  run(history: ChatMessage[], model?: string, repoId?: number): Promise<AgentResult> {
    return this.execute(history, () => undefined, undefined, model, repoId);
  }

  async execute(
    history: ChatMessage[],
    emit: (event: AgentEvent) => void,
    signal?: AbortSignal,
    model?: string,
    repoId?: number,
  ): Promise<AgentResult> {
    const steps: AgentStep[] = [];
    const seen = new Set<string>();

    const lastUser = [...history].reverse().find((m) => m.role === 'user')?.content ?? '';
    const convo: ChatMessage[] = history.filter((m) => m.role !== 'system').map((m) => ({ ...m }));
    const last = convo[convo.length - 1];

    let system: string;
    let toolCtx: ToolContext = {};
    let maxIterations = MAX_ITERATIONS;

    const repo = repoId ? await this.repos.get(repoId) : null;

    if (repo) {
      /* ----- repo mode ----- */
      toolCtx = { repoId: repo.id };
      maxIterations = MAX_ITERATIONS_REPO;
      system = buildRepoPrompt(repo, await this.repos.overview(repo.id));

      // Search the repo for the question up front, so even a small model starts with the right code
      if (last?.role === 'user' && lastUser.trim()) {
        const args = { query: lastUser.slice(0, 300) };
        emit({ type: 'tool_start', tool: 'search_code', args });
        let result: string;
        try {
          result = await this.repos.searchFormatted(repo.id, args.query);
          last.content =
            `${last.content}\n\n---\n` +
            `Code from the repository that may be relevant (each block is path:startLine-endLine). Use it, and call your tools if you need more:\n` +
            `${result}\n---`;
        } catch (err) {
          result = `Error: ${(err as Error).message}`;
        }
        steps.push({ tool: 'search_code', args, result });
        seen.add(`search_code:${JSON.stringify(args)}`);
        emit({ type: 'tool_end', tool: 'search_code', result });
      }
    } else {
      /* ----- normal chat ----- */
      const ctx = await this.context.build(lastUser);
      this.logger.log(
        `Document context: ${ctx.names.length} file(s), ${ctx.excerpts ? ctx.excerpts.length + ' chars of excerpts' : 'no excerpts'}`,
      );
      system = buildSystemPrompt(ctx.names);

      // Excerpts go next to the question (for the model only, they are not saved in the chat history)
      if (ctx.excerpts && last?.role === 'user') {
        last.content =
          `${last.content}\n\n---\n` +
          `Excerpts from the user's documents. Use them only if they are relevant to the question above, and mention the file name when you do:\n` +
          `${ctx.excerpts}\n---`;
      }
    }

    const messages: ChatMessage[] = [{ role: 'system', content: system }, ...convo];

    for (let i = 1; i <= maxIterations; i++) {
      if (signal?.aborted) throw new RequestAbortedError();

      let streamed = false;
      const reply = await this.llm.chatStream(
        messages,
        this.tools.schemas(toolCtx),
        (text) => {
          streamed = true;
          emit({ type: 'token', text });
        },
        signal,
        model,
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
          result = await this.tools.run(name, args, toolCtx);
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
      iterations: maxIterations,
    };
  }
}
