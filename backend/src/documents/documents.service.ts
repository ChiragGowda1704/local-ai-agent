import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, extname, resolve, sep } from 'node:path';
import { DbService } from '../db/db.service.js';
import { EmbeddingService } from '../llm/embedding.service.js';
import { chunkText } from './chunker.js';
import { readDocumentText } from './extract.js';

const WORKSPACE = resolve(process.cwd(), 'workspace');
const SUPPORTED = new Set(['.txt', '.md', '.pdf']);

export type SearchHit = { source: string; chunk_index: number; content: string; score: number };

const toVector = (v: number[]) => `[${v.join(',')}]`;

const sanitize = (name: string) => {
  const cleaned = basename(name)
    .replace(/[^\w.\- ]+/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return cleaned || 'upload';
};

@Injectable()
export class DocumentsService implements OnModuleInit {
  private readonly logger = new Logger(DocumentsService.name);
  private ready = false;

  constructor(
    private readonly db: DbService,
    private readonly embeddings: EmbeddingService,
  ) {}

  async onModuleInit() {
    try {
      await mkdir(WORKSPACE, { recursive: true });
      await this.db.pool.query(`CREATE EXTENSION IF NOT EXISTS vector`);
      await this.db.pool.query(`
        CREATE TABLE IF NOT EXISTS documents (
          source      TEXT PRIMARY KEY,
          hash        TEXT NOT NULL,
          chunk_count INT NOT NULL,
          ingested_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS chunks (
          id          BIGSERIAL PRIMARY KEY,
          source      TEXT NOT NULL REFERENCES documents(source) ON DELETE CASCADE,
          chunk_index INT NOT NULL,
          content     TEXT NOT NULL,
          embedding   vector(768) NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_chunks_embedding
          ON chunks USING hnsw (embedding vector_cosine_ops);
      `);
      this.ready = true;
      this.logger.log('Document store ready');
    } catch (err) {
      // Chat keeps working even if pgvector is missing
      this.logger.error(`Document store disabled: ${(err as Error).message}`);
      return;
    }

    // Index in the background so startup is not blocked
    void this.ingestAll().catch((e) => this.logger.error(`Initial ingest failed: ${e.message}`));
  }

  async ingestAll(): Promise<{ source: string; status: string }[]> {
    this.assertReady();
    const files = (await readdir(WORKSPACE)).filter((f) => SUPPORTED.has(extname(f).toLowerCase()));

    // Forget documents whose files were deleted
    await this.db.pool.query(`DELETE FROM documents WHERE NOT (source = ANY($1::text[]))`, [files]);

    const results: { source: string; status: string }[] = [];
    for (const file of files) {
      try {
        const status = await this.ingestFile(file);
        this.logger.log(`${file}: ${status}`);
        results.push({ source: file, status });
      } catch (err) {
        const status = `failed: ${(err as Error).message}`;
        this.logger.warn(`${file}: ${status}`);
        results.push({ source: file, status });
      }
    }
    return results;
  }

  private async ingestFile(name: string): Promise<string> {
    const data = await readFile(resolve(WORKSPACE, name));
    const hash = createHash('sha256').update(data).digest('hex');

    const existing = await this.db.pool.query<{ hash: string }>(
      `SELECT hash FROM documents WHERE source = $1`,
      [name],
    );
    if (existing.rows[0]?.hash === hash) return 'unchanged, skipped';

    const text = await readDocumentText(name, data);
    const chunks = chunkText(text);
    if (!chunks.length) {
      throw new Error('no readable text found (is it a scanned PDF?)');
    }

    // nomic-embed-text works best with these task prefixes
    const vectors = await this.embeddings.embed(chunks.map((c) => `search_document: ${c}`));

    const client = await this.db.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM documents WHERE source = $1`, [name]);
      await client.query(`INSERT INTO documents (source, hash, chunk_count) VALUES ($1, $2, $3)`, [
        name,
        hash,
        chunks.length,
      ]);
      for (let i = 0; i < chunks.length; i++) {
        await client.query(
          `INSERT INTO chunks (source, chunk_index, content, embedding) VALUES ($1, $2, $3, $4::vector)`,
          [name, i, chunks[i], toVector(vectors[i])],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    return `indexed ${chunks.length} chunk(s)`;
  }

  // Saves an uploaded file into workspace/ and indexes it right away
  async saveUpload(originalName: string, data: Buffer): Promise<{ source: string; status: string }> {
    this.assertReady();
    const ext = extname(originalName).toLowerCase();
    if (!SUPPORTED.has(ext)) {
      throw new BadRequestException(`Unsupported file type "${ext || 'unknown'}". Use .txt, .md or .pdf`);
    }

    const source = sanitize(originalName);
    const target = resolve(WORKSPACE, source);
    await writeFile(target, data);

    try {
      const status = await this.ingestFile(source);
      return { source, status };
    } catch (err) {
      await rm(target, { force: true });
      throw new BadRequestException(`Could not index ${source}: ${(err as Error).message}`);
    }
  }

  async remove(source: string): Promise<{ ok: true }> {
    this.assertReady();
    const full = resolve(WORKSPACE, source);
    if (source !== basename(source) || !full.startsWith(WORKSPACE + sep)) {
      throw new BadRequestException('Invalid file name');
    }
    await rm(full, { force: true });
    await this.db.pool.query(`DELETE FROM documents WHERE source = $1`, [source]);
    return { ok: true };
  }

  async search(query: string, k = 4): Promise<SearchHit[]> {
    this.assertReady();
    const [vec] = await this.embeddings.embed([`search_query: ${query}`]);
    const { rows } = await this.db.pool.query<SearchHit>(
      `SELECT source, chunk_index, content, 1 - (embedding <=> $1::vector) AS score
       FROM chunks
       ORDER BY embedding <=> $1::vector
       LIMIT $2`,
      [toVector(vec), k],
    );
    return rows;
  }

  async list() {
    this.assertReady();
    const { rows } = await this.db.pool.query(
      `SELECT source, chunk_count, ingested_at FROM documents ORDER BY source`,
    );
    return rows;
  }

  private assertReady() {
    if (!this.ready) throw new Error('Document store is not available (is pgvector installed?)');
  }
}
