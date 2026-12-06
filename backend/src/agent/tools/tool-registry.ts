import { Injectable, Logger } from '@nestjs/common';
import { ToolSchema } from '../../llm/llm.types.js';
import { DocumentsService } from '../../documents/documents.service.js';
import { ReposService } from '../../repos/repos.service.js';
import { Tool, ToolContext } from './tool.types.js';
import { calculator, getCurrentTime, listFiles, readFileTool } from './builtin-tools.js';
import { webSearchTool } from './web-search.js';

type Mode = 'chat' | 'repo';

@Injectable()
export class ToolRegistry {
  private readonly logger = new Logger(ToolRegistry.name);
  private readonly tools = new Map<string, { tool: Tool; modes: Mode[] }>();

  constructor(
    private readonly docs: DocumentsService,
    private readonly repos: ReposService,
  ) {
    // Normal chat
    for (const t of [getCurrentTime, calculator, listFiles, readFileTool, this.searchDocumentsTool()]) {
      this.add(t, ['chat']);
    }
    // Both modes
    this.add(webSearchTool, ['chat', 'repo']);
    // Repo mode only
    for (const t of this.repoTools()) this.add(t, ['repo']);
  }

  private add(tool: Tool, modes: Mode[]) {
    this.tools.set(tool.name, { tool, modes });
  }

  private modeOf(ctx: ToolContext): Mode {
    return ctx.repoId ? 'repo' : 'chat';
  }

  private searchDocumentsTool(): Tool {
    return {
      name: 'search_documents',
      description:
        "Search the user's indexed documents (notes and files in the workspace) for passages relevant to a question. Use this for ANY question about the content of the user's files, notes, or documents. Returns the most relevant passages with their source file names.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What to look for, phrased as a short question or keywords' },
        },
        required: ['query'],
      },
      execute: async (args) => {
        const query = String(args.query ?? '').trim();
        if (!query) throw new Error('query is required');
        const hits = await this.docs.search(query);
        if (!hits.length) return 'No documents are indexed yet.';
        return hits
          .map((h, i) => `[${i + 1}] source: ${h.source} (relevance ${h.score.toFixed(2)})\n${h.content}`)
          .join('\n\n---\n\n');
      },
    };
  }

  private repoTools(): Tool[] {
    const repoId = (ctx?: ToolContext) => {
      if (!ctx?.repoId) throw new Error('No repository is selected');
      return ctx.repoId;
    };

    return [
      {
        name: 'search_code',
        description:
          'Semantic search over the selected GitHub repository. Describe what you are looking for in plain words (for example "where users are authenticated"). Returns the best matching code snippets with line numbers.',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string', description: 'What to look for, in plain words' } },
          required: ['query'],
        },
        execute: (args, ctx) => this.repos.searchFormatted(repoId(ctx), String(args.query ?? '')),
      },
      {
        name: 'grep_repo',
        description:
          'Find exact text in the repository: function names, variable names, strings, error messages. Case-insensitive. Returns matches as path:line.',
        parameters: {
          type: 'object',
          properties: { text: { type: 'string', description: 'The exact text to find' } },
          required: ['text'],
        },
        execute: (args, ctx) => this.repos.grepFormatted(repoId(ctx), String(args.text ?? '')),
      },
      {
        name: 'read_repo_file',
        description:
          'Read a file from the repository with line numbers. Optionally pass start_line and end_line to read just a section (max about 220 lines per call).',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File path, e.g. "src/auth/auth.service.ts"' },
            start_line: { type: 'number', description: 'First line to read (default 1)' },
            end_line: { type: 'number', description: 'Last line to read' },
          },
          required: ['path'],
        },
        execute: (args, ctx) =>
          this.repos.readFileFormatted(
            repoId(ctx),
            String(args.path ?? ''),
            args.start_line === undefined ? undefined : Number(args.start_line),
            args.end_line === undefined ? undefined : Number(args.end_line),
          ),
      },
      {
        name: 'list_repo_files',
        description:
          'List the files in the repository, optionally only under a folder (path_prefix, e.g. "src/auth"). Use it to understand the structure.',
        parameters: {
          type: 'object',
          properties: { path_prefix: { type: 'string', description: 'Folder to list, e.g. "src/"' } },
          required: [],
        },
        execute: (args, ctx) =>
          this.repos.listFilesFormatted(repoId(ctx), args.path_prefix === undefined ? undefined : String(args.path_prefix)),
      },
    ];
  }

  // The tools we show the model depend on the mode (normal chat or repo)
  schemas(ctx: ToolContext = {}): ToolSchema[] {
    const mode = this.modeOf(ctx);
    return [...this.tools.values()]
      .filter((e) => e.modes.includes(mode))
      .map(
        ({ tool }): ToolSchema => ({
          type: 'function',
          function: { name: tool.name, description: tool.description, parameters: tool.parameters },
        }),
      );
  }

  // Errors become text the model can read and react to
  async run(name: string, args: Record<string, unknown>, ctx: ToolContext = {}): Promise<string> {
    const mode = this.modeOf(ctx);
    const entry = this.tools.get(name);
    if (!entry || !entry.modes.includes(mode)) {
      const available = [...this.tools.entries()]
        .filter(([, e]) => e.modes.includes(mode))
        .map(([n]) => n)
        .join(', ');
      return `Error: unknown tool "${name}". Available tools: ${available}`;
    }
    try {
      return String(await entry.tool.execute(args, ctx));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Tool ${name} failed: ${msg}`);
      return `Error: ${msg}`;
    }
  }
}
