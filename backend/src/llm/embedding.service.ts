import {
  BadGatewayException,
  HttpException,
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';

const DIMENSIONS = 768; // must match the vector(768) columns in the database
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

@Injectable()
export class EmbeddingService implements OnModuleInit {
  private readonly logger = new Logger(EmbeddingService.name);
  private readonly gemini = process.env.EMBED_PROVIDER === 'gemini';
  private readonly baseUrl = process.env.OLLAMA_URL ?? 'http://localhost:11434';
  private readonly model = process.env.OLLAMA_EMBED_MODEL ?? 'nomic-embed-text';
  private readonly geminiModel = process.env.GEMINI_EMBED_MODEL ?? 'gemini-embedding-001';

  onModuleInit() {
    if (this.gemini) {
      this.logger.log(`Embeddings: ${this.geminiModel} (Gemini)`);
      return;
    }
    // Load the Ollama embedding model at startup so the first search isn't slow
    this.embed(['warm up']).catch((e) => this.logger.warn(`Embedding warm-up skipped: ${e.message}`));
  }

  async embed(texts: string[]): Promise<number[][]> {
    const vectors = this.gemini ? await this.embedGemini(texts) : await this.embedOllama(texts);
    for (const v of vectors) {
      if (v.length !== DIMENSIONS) {
        throw new BadGatewayException(`Embedding size ${v.length} does not match the database (${DIMENSIONS})`);
      }
    }
    return vectors;
  }

  private async embedOllama(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];

    // Small batches keep memory use low on a laptop
    for (let i = 0; i < texts.length; i += 16) {
      const batch = texts.slice(i, i + 16);
      let res: Response;
      try {
        res = await fetch(`${this.baseUrl}/api/embed`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: this.model, input: batch, keep_alive: '30m' }),
        });
      } catch {
        throw new ServiceUnavailableException('Cannot reach Ollama for embeddings');
      }

      if (!res.ok) {
        const text = await res.text();
        throw new BadGatewayException(`Embedding error ${res.status}: ${text}`);
      }
      const data = (await res.json()) as { embeddings: number[][] };
      out.push(...data.embeddings);
    }
    return out;
  }

  // Gemini: the search_query / search_document prefixes we use for Ollama become task types
  private async embedGemini(texts: string[]): Promise<number[][]> {
    const key = process.env.GEMINI_API_KEY?.trim();
    if (!key) throw new ServiceUnavailableException('GEMINI_API_KEY is not set');

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.geminiModel}:batchEmbedContents`;
    const out: number[][] = [];

    try {
      for (let i = 0; i < texts.length; i += 50) {
        const batch = texts.slice(i, i + 50);
        const body = JSON.stringify({
          requests: batch.map((t) => ({
            model: `models/${this.geminiModel}`,
            content: { parts: [{ text: t.replace(/^search_(query|document): /, '') }] },
            taskType: t.startsWith('search_query: ') ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT',
            outputDimensionality: DIMENSIONS,
          })),
        });

        let data: { embeddings?: { values: number[] }[] } | undefined;
        for (let attempt = 0; attempt < 5; attempt++) {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
            body,
            signal: AbortSignal.timeout(60_000),
          });
          if (res.ok) {
            data = await res.json();
            break;
          }
          // free tiers rate limit: wait and retry
          if ((res.status === 429 || res.status >= 500) && attempt < 4) {
            await sleep(2000 * 2 ** attempt);
            continue;
          }
          throw new BadGatewayException(`Embedding error ${res.status}: ${(await res.text()).slice(0, 300)}`);
        }

        if (!data?.embeddings || data.embeddings.length !== batch.length) {
          throw new BadGatewayException('Unexpected response from the embedding service');
        }
        out.push(...data.embeddings.map((e) => e.values));
      }
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new ServiceUnavailableException('Cannot reach the embedding service');
    }
    return out;
  }
}
