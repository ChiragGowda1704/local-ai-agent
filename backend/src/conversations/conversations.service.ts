import { Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service.js';
import { ChatMessage } from '../llm/llm.types.js';

type ConversationRow = { id: string; title: string; updated_at: Date };
type MessageRow = { id: string; role: 'user' | 'assistant'; content: string; steps: object[] | null };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class ConversationsService {
  constructor(private readonly db: DbService) {}

  async create(title: string, owner: string): Promise<ConversationRow> {
    const { rows } = await this.db.pool.query<ConversationRow>(
      `INSERT INTO conversations (title, owner) VALUES ($1, $2) RETURNING id, title, updated_at`,
      [title, owner],
    );
    return rows[0];
  }

  async list(owner: string): Promise<ConversationRow[]> {
    const { rows } = await this.db.pool.query<ConversationRow>(
      `SELECT id, title, updated_at FROM conversations WHERE owner = $1 ORDER BY updated_at DESC LIMIT 100`,
      [owner],
    );
    return rows;
  }

  async assertExists(id: string, owner: string): Promise<void> {
    if (!UUID_RE.test(id)) throw new NotFoundException('Conversation not found');
    const { rowCount } = await this.db.pool.query(
      `SELECT 1 FROM conversations WHERE id = $1 AND owner = $2`,
      [id, owner],
    );
    if (!rowCount) throw new NotFoundException('Conversation not found');
  }

  async get(id: string, owner: string) {
    await this.assertExists(id, owner);
    const conv = await this.db.pool.query<ConversationRow>(
      `SELECT id, title, updated_at FROM conversations WHERE id = $1`,
      [id],
    );
    const msgs = await this.db.pool.query<MessageRow>(
      `SELECT id, role, content, steps FROM messages WHERE conversation_id = $1 ORDER BY id ASC`,
      [id],
    );
    return { ...conv.rows[0], messages: msgs.rows };
  }

  // The last N messages as plain text, which is what we feed back to the model
  async history(id: string, limit = 12): Promise<ChatMessage[]> {
    const { rows } = await this.db.pool.query<{ role: 'user' | 'assistant'; content: string }>(
      `SELECT role, content FROM (
         SELECT id, role, content FROM messages
         WHERE conversation_id = $1 ORDER BY id DESC LIMIT $2
       ) recent ORDER BY id ASC`,
      [id, limit],
    );
    return rows.map((r) => ({ role: r.role, content: r.content }));
  }

  async addMessage(id: string, role: 'user' | 'assistant', content: string, steps?: object[]) {
    await this.db.pool.query(
      `INSERT INTO messages (conversation_id, role, content, steps) VALUES ($1, $2, $3, $4)`,
      [id, role, content, steps?.length ? JSON.stringify(steps) : null],
    );
    await this.db.pool.query(`UPDATE conversations SET updated_at = now() WHERE id = $1`, [id]);
  }

  async remove(id: string, owner: string): Promise<void> {
    await this.assertExists(id, owner);
    await this.db.pool.query(`DELETE FROM conversations WHERE id = $1`, [id]);
  }
}
