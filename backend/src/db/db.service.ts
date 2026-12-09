import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import pg from 'pg';

@Injectable()
export class DbService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DbService.name);

  readonly pool = new pg.Pool({
    connectionString:
      process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5433/agent',
    max: Number(process.env.DB_POOL_MAX ?? 5),
  });

  constructor() {
    // Hosted databases (Neon) close idle connections. Without this listener Node would crash on that.
    this.pool.on('error', (err) => this.logger.warn(`Idle database connection dropped: ${err.message}`));
  }

  async onModuleInit() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS conversations (
        id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        title      TEXT NOT NULL DEFAULT 'New chat',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS messages (
        id              BIGSERIAL PRIMARY KEY,
        conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content         TEXT NOT NULL,
        steps           JSONB,
        created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages (conversation_id, id);

      -- which browser a chat belongs to (only used when SCOPE_CHATS=true)
      ALTER TABLE conversations ADD COLUMN IF NOT EXISTS owner TEXT NOT NULL DEFAULT '';
      CREATE INDEX IF NOT EXISTS idx_conversations_owner ON conversations (owner, updated_at DESC);
    `);
    this.logger.log('Database ready');
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
