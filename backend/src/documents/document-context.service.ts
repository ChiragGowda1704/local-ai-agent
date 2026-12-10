import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service.js';
import { DocumentsService, SearchHit } from './documents.service.js';

// Tune these if answers feel off (check real scores with POST /documents/search)
const MIN_SCORE = Number(process.env.DOC_MIN_SCORE ?? 0.55); // ignore weak matches
const TOP_K = 4;
const WHOLE_DOC_MAX_CHUNKS = 12; // short docs (like a resume) can be given in full
const MAX_CONTEXT_CHARS = 6500;

export interface DocumentContext {
  names: string[];
  excerpts: string;
}

@Injectable()
export class DocumentContextService {
  private readonly logger = new Logger(DocumentContextService.name);

  constructor(
    private readonly docs: DocumentsService,
    private readonly db: DbService,
  ) {}

  async build(query: string): Promise<DocumentContext> {
    let list: { source: string; chunk_count: number }[];
    try {
      list = (await this.docs.list()) as { source: string; chunk_count: number }[];
    } catch {
      return { names: [], excerpts: '' };
    }

    const names = list.map((d) => d.source);
    if (!names.length || !query.trim()) return { names, excerpts: '' };

    let hits: SearchHit[] = [];
    try {
      hits = (await this.docs.search(query, TOP_K)).filter((h) => h.score >= MIN_SCORE);
    } catch (err) {
      this.logger.warn(`Context search failed: ${(err as Error).message}`);
    }
    if (!hits.length) return { names, excerpts: '' };

    // One short document dominates the hits (e.g. "go through this resume")? Give the model all of it.
    const counts = new Map<string, number>();
    for (const h of hits) counts.set(h.source, (counts.get(h.source) ?? 0) + 1);
    const [topSource, topCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    const topDoc = list.find((d) => d.source === topSource);

    if (topCount >= 3 && topDoc && topDoc.chunk_count <= WHOLE_DOC_MAX_CHUNKS) {
      const { rows } = await this.db.pool.query<{ content: string }>(
        `SELECT content FROM chunks WHERE source = $1 ORDER BY chunk_index`,
        [topSource],
      );
      const full = rows.map((r) => r.content).join('\n\n').slice(0, MAX_CONTEXT_CHARS);
      return { names, excerpts: `[${topSource}] (full document)\n${full}` };
    }

    const text = hits
      .map((h) => `[${h.source}]\n${h.content}`)
      .join('\n\n---\n\n')
      .slice(0, MAX_CONTEXT_CHARS);
    return { names, excerpts: text };
  }
}
