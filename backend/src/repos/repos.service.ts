import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { DbService } from '../db/db.service.js';
import { EmbeddingService } from '../llm/embedding.service.js';
import { chunkCode } from './chunk-code.js';
import { downloadRepoZip, extractRepoFiles, parseRepoUrl } from './github.js';

export type RepoRow = {
  id: number;
  owner: string; // the GitHub owner, e.g. "vercel"
  name: string;
  url: string;
  status: 'indexing' | 'ready' | 'failed';
  progress: number;
  message: string;
  file_count: number;
  chunk_count: number;
  created_at: Date;
};

const COLS = 'id, owner, name, url, status, progress, message, file_count, chunk_count, created_at';
const MAX_CHUNKS = Number(process.env.MAX_REPO_CHUNKS ?? 2500);
const EMBED_BATCH = 48;
const MAX_READ_LINES = 220;
const MAX_READ_CHARS = 9000;

const toVector = (v: number[]) => `[${v.join(',')}]`;
const escapeLike = (s: string) => s.replace(/[\\%_]/g, '\\$&');
const numbered = (text: string, start: number) =>
  text
    .split('\n')
    .map((line, i) => `${start + i}| ${line}`)
    .join('\n');

@Injectable()
export class ReposService implements OnModuleInit {
  private readonly logger = new Logger(ReposService.name);
  private ready = false;
  private queue: Promise<void> = Promise.resolve(); // index one repo at a time

  constructor(
    private readonly db: DbService,
    private readonly embeddings: EmbeddingService,
  ) {}

  async onModuleInit() {
    try {
      await this.db.pool.query(`CREATE EXTENSION IF NOT EXISTS vector`);
      await this.db.pool.query(`
        CREATE TABLE IF NOT EXISTS repos (
          id          SERIAL PRIMARY KEY,
          user_id     TEXT NOT NULL DEFAULT '',
          owner       TEXT NOT NULL,
          name        TEXT NOT NULL,
          url         TEXT NOT NULL,
          status      TEXT NOT NULL DEFAULT 'indexing',
          progress    INT NOT NULL DEFAULT 0,
          message     TEXT NOT NULL DEFAULT '',
          file_count  INT NOT NULL DEFAULT 0,
          chunk_count INT NOT NULL DEFAULT 0,
          created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
        );

        -- older databases: repos used to be unique per GitHub repo for everyone, now it is unique per user
        ALTER TABLE repos DROP CONSTRAINT IF EXISTS repos_owner_name_key;
        ALTER TABLE repos ADD COLUMN IF NOT EXISTS user_id TEXT NOT NULL DEFAULT '';
        CREATE UNIQUE INDEX IF NOT EXISTS idx_repos_user_repo ON repos (user_id, lower(owner), lower(name));

        CREATE TABLE IF NOT EXISTS repo_files (
          repo_id    INT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
          path       TEXT NOT NULL,
          content    TEXT NOT NULL,
          line_count INT NOT NULL,
          PRIMARY KEY (repo_id, path)
        );

        CREATE TABLE IF NOT EXISTS repo_chunks (
          id         BIGSERIAL PRIMARY KEY,
          repo_id    INT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
          path       TEXT NOT NULL,
          start_line INT NOT NULL,
          end_line   INT NOT NULL,
          content    TEXT NOT NULL,
          embedding  vector(768) NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_repo_chunks_repo ON repo_chunks (repo_id);
      `);
      // Anything still "indexing" was interrupted by a restart
      await this.db.pool.query(
        `UPDATE repos SET status = 'failed', message = 'Interrupted by a restart, re-index to retry' WHERE status = 'indexing'`,
      );
      this.ready = true;
      this.logger.log('Repo store ready');
    } catch (err) {
      this.logger.error(`Repo store disabled: ${(err as Error).message}`);
    }
  }

  private assertReady() {
    if (!this.ready) throw new Error('Repo store is not available (is pgvector installed?)');
  }

  /* ---------------- repos (always scoped to one user) ---------------- */

  async list(userId: string): Promise<RepoRow[]> {
    this.assertReady();
    const { rows } = await this.db.pool.query<RepoRow>(
      `SELECT ${COLS} FROM repos WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    return rows;
  }

  // Pass userId to make sure the repo belongs to that user. Omit it only for trusted internal calls.
  async get(id: number, userId?: string): Promise<RepoRow | null> {
    this.assertReady();
    if (!Number.isInteger(id)) return null;
    const { rows } =
      userId === undefined
        ? await this.db.pool.query<RepoRow>(`SELECT ${COLS} FROM repos WHERE id = $1`, [id])
        : await this.db.pool.query<RepoRow>(`SELECT ${COLS} FROM repos WHERE id = $1 AND user_id = $2`, [id, userId]);
    return rows[0] ?? null;
  }

  // Adds a repo (or re-indexes an existing one) and starts indexing in the background
  async add(url: string, userId: string): Promise<RepoRow> {
    this.assertReady();
    const ref = parseRepoUrl(url);

    const existing = await this.db.pool.query<RepoRow>(
      `SELECT ${COLS} FROM repos WHERE user_id = $1 AND lower(owner) = lower($2) AND lower(name) = lower($3)`,
      [userId, ref.owner, ref.name],
    );
    if (existing.rows[0]?.status === 'indexing') return existing.rows[0];

    if (!existing.rows[0]) {
      const max = Number(process.env.MAX_REPOS ?? 0); // repos per user
      if (max > 0) {
        const { rows: counted } = await this.db.pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM repos WHERE user_id = $1`,
          [userId],
        );
        if (counted[0].n >= max) {
          // make room: drop this user's oldest repo that is not being indexed
          const dropped = await this.db.pool.query(
            `DELETE FROM repos WHERE id = (
               SELECT id FROM repos WHERE user_id = $1 AND status <> 'indexing' ORDER BY created_at ASC LIMIT 1
             )`,
            [userId],
          );
          if (!dropped.rowCount) {
            throw new BadRequestException('You are already indexing other repositories. Please try again in a minute.');
          }
        }
      }
    }

    const { rows } = existing.rows[0]
      ? await this.db.pool.query<RepoRow>(
          `UPDATE repos SET status = 'indexing', progress = 0, message = 'Queued' WHERE id = $1 RETURNING ${COLS}`,
          [existing.rows[0].id],
        )
      : await this.db.pool.query<RepoRow>(
          `INSERT INTO repos (user_id, owner, name, url, status, progress, message)
           VALUES ($1, $2, $3, $4, 'indexing', 0, 'Queued') RETURNING ${COLS}`,
          [userId, ref.owner, ref.name, `https://github.com/${ref.owner}/${ref.name}`],
        );

    const repo = rows[0];
    this.queue = this.queue.then(() => this.index(repo));
    return repo;
  }

  async remove(id: number, userId: string): Promise<void> {
    this.assertReady();
    const repo = await this.get(id, userId);
    if (!repo) throw new NotFoundException('Repository not found');
    await this.db.pool.query(`DELETE FROM repos WHERE id = $1`, [id]);
  }

  private async update(id: number, fields: Record<string, string | number>) {
    const keys = Object.keys(fields); // internal constants only, never user input
    const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
    await this.db.pool.query(`UPDATE repos SET ${sets} WHERE id = $1`, [id, ...Object.values(fields)]);
  }

  /* ---------------- indexing ---------------- */

  private async index(repo: RepoRow): Promise<void> {
    const label = `${repo.owner}/${repo.name}`;
    try {
      await this.update(repo.id, { progress: 3, message: 'Downloading from GitHub…' });
      const zip = await downloadRepoZip({ owner: repo.owner, name: repo.name });

      await this.update(repo.id, { progress: 12, message: 'Reading files…' });
      const { files, skipped } = extractRepoFiles(zip);
      if (!files.length) throw new Error('No readable source files found in this repository');

      await this.db.pool.query(`DELETE FROM repo_chunks WHERE repo_id = $1`, [repo.id]);
      await this.db.pool.query(`DELETE FROM repo_files WHERE repo_id = $1`, [repo.id]);

      for (let i = 0; i < files.length; i += 100) {
        const batch = files.slice(i, i + 100);
        await this.db.pool.query(
          `INSERT INTO repo_files (repo_id, path, content, line_count)
           SELECT $1::int, p, c, l FROM unnest($2::text[], $3::text[], $4::int[]) AS t(p, c, l)`,
          [
            repo.id,
            batch.map((f) => f.path),
            batch.map((f) => f.content),
            batch.map((f) => f.content.split('\n').length),
          ],
        );
      }

      const all: { path: string; start: number; end: number; content: string }[] = [];
      for (const f of files) {
        for (const c of chunkCode(f.content)) all.push({ path: f.path, start: c.start, end: c.end, content: c.content });
      }
      const chunks = all.slice(0, MAX_CHUNKS); // files are already ordered by importance
      const truncated = all.length > chunks.length;

      for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
        const batch = chunks.slice(i, i + EMBED_BATCH);
        const vectors = await this.embeddings.embed(
          batch.map((c) => `search_document: ${c.path}\n${c.content}`),
        );
        await this.db.pool.query(
          `INSERT INTO repo_chunks (repo_id, path, start_line, end_line, content, embedding)
           SELECT $1::int, p, s, e, c, v::vector
           FROM unnest($2::text[], $3::int[], $4::int[], $5::text[], $6::text[]) AS t(p, s, e, c, v)`,
          [
            repo.id,
            batch.map((c) => c.path),
            batch.map((c) => c.start),
            batch.map((c) => c.end),
            batch.map((c) => c.content),
            vectors.map(toVector),
          ],
        );
        const done = Math.min(i + EMBED_BATCH, chunks.length);
        await this.update(repo.id, {
          progress: 18 + Math.floor((80 * done) / chunks.length),
          message: `Understanding the code… ${done}/${chunks.length}`,
        });
      }

      const note = [
        skipped ? `${skipped} files skipped` : '',
        truncated ? 'large repo, kept the most important code' : '',
      ]
        .filter(Boolean)
        .join(', ');
      await this.update(repo.id, {
        status: 'ready',
        progress: 100,
        message: note || 'Ready',
        file_count: files.length,
        chunk_count: chunks.length,
      });
      this.logger.log(`Indexed ${label}: ${files.length} files, ${chunks.length} chunks`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Indexing ${label} failed: ${msg}`);
      await this.db.pool.query(`DELETE FROM repo_chunks WHERE repo_id = $1`, [repo.id]).catch(() => undefined);
      await this.update(repo.id, { status: 'failed', progress: 0, message: msg.slice(0, 200) }).catch(() => undefined);
    }
  }

  /* ---------------- what the agent's tools call ---------------- */

  // "src/ (12 files), package.json, README.md ..." (gives the model a map of the repo)
  async overview(repoId: number): Promise<string> {
    const { rows } = await this.db.pool.query<{ top: string; n: number; is_file: boolean }>(
      `SELECT split_part(path, '/', 1) AS top, count(*)::int AS n, bool_or(position('/' in path) = 0) AS is_file
       FROM repo_files WHERE repo_id = $1 GROUP BY 1 ORDER BY n DESC LIMIT 40`,
      [repoId],
    );
    return rows.map((r) => (r.is_file ? r.top : `${r.top}/ (${r.n} files)`)).join(', ');
  }

  async searchFormatted(repoId: number, query: string, k = 5): Promise<string> {
    const q = query.trim();
    if (!q) throw new Error('query is required');
    const [vec] = await this.embeddings.embed([`search_query: ${q}`]);
    // Exact scan within one repo (a few thousand rows), so results never depend on an approximate index
    const { rows } = await this.db.pool.query<{
      path: string;
      start_line: number;
      end_line: number;
      content: string;
      score: number;
    }>(
      `SELECT path, start_line, end_line, content, 1 - (embedding <=> $2::vector) AS score
       FROM repo_chunks WHERE repo_id = $1
       ORDER BY embedding <=> $2::vector LIMIT $3`,
      [repoId, toVector(vec), k],
    );
    if (!rows.length) return 'No code has been indexed for this repository.';
    return (
      `Top matches for "${q}":\n\n` +
      rows
        .map(
          (r) =>
            `### ${r.path}:${r.start_line}-${r.end_line} (relevance ${Number(r.score).toFixed(2)})\n${numbered(r.content, r.start_line)}`,
        )
        .join('\n\n')
    );
  }

  async grepFormatted(repoId: number, text: string, limit = 15): Promise<string> {
    const needle = text.trim();
    if (!needle) throw new Error('text is required');
    const { rows } = await this.db.pool.query<{ path: string; content: string }>(
      `SELECT path, content FROM repo_files WHERE repo_id = $1 AND content ILIKE $2 ORDER BY path LIMIT 60`,
      [repoId, `%${escapeLike(needle)}%`],
    );

    const lower = needle.toLowerCase();
    const out: string[] = [];
    for (const r of rows) {
      const lines = r.content.split('\n');
      let perFile = 0;
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].toLowerCase().includes(lower)) continue;
        out.push(`${r.path}:${i + 1}| ${lines[i].trim().slice(0, 200)}`);
        if (++perFile >= 3 || out.length >= limit) break;
      }
      if (out.length >= limit) break;
    }
    return out.length ? out.join('\n') : `No matches for "${needle}".`;
  }

  async readFileFormatted(repoId: number, path: string, startLine?: number, endLine?: number): Promise<string> {
    const clean = path.trim().replace(/^\.?\//, '');
    const { rows } = await this.db.pool.query<{ content: string }>(
      `SELECT content FROM repo_files WHERE repo_id = $1 AND path = $2`,
      [repoId, clean],
    );

    if (!rows[0]) {
      const base = clean.split('/').pop() ?? clean;
      const similar = await this.db.pool.query<{ path: string }>(
        `SELECT path FROM repo_files WHERE repo_id = $1 AND path ILIKE $2 ORDER BY path LIMIT 8`,
        [repoId, `%${escapeLike(base)}%`],
      );
      return similar.rows.length
        ? `File not found: ${clean}. Did you mean one of:\n${similar.rows.map((r) => r.path).join('\n')}`
        : `File not found: ${clean}. Use list_repo_files or search_code to find the right path.`;
    }

    const lines = rows[0].content.split('\n');
    const total = lines.length;
    const start = Math.max(1, Math.floor(Number(startLine) || 1));
    if (start > total) return `start_line is past the end of the file (it has ${total} lines).`;
    let end = Math.floor(Number(endLine) || start + MAX_READ_LINES - 1);
    end = Math.min(total, end, start + MAX_READ_LINES - 1);

    let text = numbered(lines.slice(start - 1, end).join('\n'), start);
    if (text.length > MAX_READ_CHARS) text = text.slice(0, MAX_READ_CHARS) + '\n...[truncated]';
    const more = end < total ? `\n\nThere are more lines. Call read_repo_file again with start_line=${end + 1}.` : '';
    return `${clean} (lines ${start}-${end} of ${total})\n${text}${more}`;
  }

  async listFilesFormatted(repoId: number, prefix?: string): Promise<string> {
    const p = (prefix ?? '').trim().replace(/^\.?\//, '');
    const { rows } = await this.db.pool.query<{ path: string }>(
      `SELECT path FROM repo_files WHERE repo_id = $1 AND path LIKE $2 ORDER BY path LIMIT 300`,
      [repoId, `${escapeLike(p)}%`],
    );
    if (!rows.length) return p ? `No files under "${p}".` : 'No files indexed.';
    return rows.map((r) => r.path).join('\n') + (rows.length === 300 ? '\n...(more files, narrow it with path_prefix)' : '');
  }
}
