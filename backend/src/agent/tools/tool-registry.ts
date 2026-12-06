import { Injectable, Logger } from '@nestjs/common';
import { ToolSchema } from '../../llm/llm.types.js';
import { DocumentsService } from '../../documents/documents.service.js';
import { Tool } from './tool.types.js';
import { calculator, getCurrentTime, listFiles, readFileTool } from './builtin-tools.js';
import { webSearchTool } from './web-search.js';

@Injectable()
export class ToolRegistry {
  private readonly logger = new Logger(ToolRegistry.name);
  private readonly tools = new Map<string, Tool>();

  constructor(private readonly docs: DocumentsService) {
    [getCurrentTime, calculator, listFiles, readFileTool, webSearchTool, this.searchDocumentsTool()].forEach((t) =>
      this.tools.set(t.name, t),
    );
  }

  private searchDocumentsTool(): Tool {
    return {
      name: 'search_documents',
      description:
        "Search the user's indexed documents (notes and files in the workspace) for passages relevant to a question. Use this for ANY question about the content of the user's files, notes, or documents. Returns the most relevant passages with their source file names.",
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'What to look for, phrased as a short question or keywords',
          },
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

  // The list we send to the model so it knows what it can call
  schemas(): ToolSchema[] {
    return [...this.tools.values()].map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  }

  // Errors become text the model can read and react to
  async run(name: string, args: Record<string, unknown>): Promise<string> {
    const tool = this.tools.get(name);
    if (!tool) {
      return `Error: unknown tool "${name}". Available tools: ${[...this.tools.keys()].join(', ')}`;
    }
    try {
      return String(await tool.execute(args));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Tool ${name} failed: ${msg}`);
      return `Error: ${msg}`;
    }
  }
}
