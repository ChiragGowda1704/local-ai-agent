import { BadGatewayException, Injectable, ServiceUnavailableException } from '@nestjs/common';

@Injectable()
export class EmbeddingService {
  private readonly baseUrl = process.env.OLLAMA_URL ?? 'http://localhost:11434';
  private readonly model = process.env.OLLAMA_EMBED_MODEL ?? 'nomic-embed-text';

  async embed(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];

    // Small batches keep memory use low on a laptop
    for (let i = 0; i < texts.length; i += 16) {
      const batch = texts.slice(i, i + 16);
      let res: Response;
      try {
        res = await fetch(`${this.baseUrl}/api/embed`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: this.model, input: batch }),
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
}
