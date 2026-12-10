import './load-env.js';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { AppModule } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.set('trust proxy', 1); // behind a hosting proxy, so req.ip is the visitor's address

  // CORS_ORIGIN=https://my-app.vercel.app (comma separated). Unset = allow everything (local dev).
  const origins = (process.env.CORS_ORIGIN ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  app.enableCors({ origin: origins.length ? origins : true });

  const passcode = process.env.APP_PASSCODE?.trim(); // optional: leave unset for a public demo
  const demo = process.env.DEMO_MODE === 'true';
  const chatLimit = Number(process.env.CHAT_LIMIT ?? 0); // messages per visitor per window
  const windowMs = Number(process.env.CHAT_WINDOW_MIN ?? 10) * 60_000;
  const repoLimit = Number(process.env.REPO_LIMIT ?? 0); // repo indexing requests per visitor per hour
  const dailyLimit = Number(process.env.GLOBAL_CHAT_LIMIT ?? 0); // messages for everyone per 24h

  const buckets = new Map<string, number[]>();
  // true = allowed (and counted), false = over the limit
  const take = (key: string, max: number, window: number) => {
    if (max <= 0) return true;
    const now = Date.now();
    if (buckets.size > 5000) buckets.clear();
    const recent = (buckets.get(key) ?? []).filter((t) => now - t < window);
    if (recent.length >= max) {
      buckets.set(key, recent);
      return false;
    }
    recent.push(now);
    buckets.set(key, recent);
    return true;
  };

  const reply = (res: ServerResponse, status: number, body: unknown) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
  };
  const same = (a: string, b: string) => {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
  };

  app.use((req: IncomingMessage & { ip?: string }, res: ServerResponse, next: () => void) => {
    const path = (req.url ?? '').split('?')[0];
    const method = req.method ?? 'GET';
    const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';

    // 1. Optional passcode (everything except the health check at "/")
    if (passcode && !(method === 'GET' && path === '/')) {
      const given = String(req.headers['x-passcode'] ?? '');
      if (!same(given, passcode)) return reply(res, 401, { message: 'Passcode required' });
    }
    if (method === 'GET' && path === '/auth/check') return reply(res, 200, { ok: true });

    // 2. Demo mode: visitors cannot change shared data or use debug endpoints
    if (
      demo &&
      ((method === 'POST' && ['/documents/upload', '/documents/reindex', '/documents/search', '/llm/chat'].includes(path)) ||
        (method === 'DELETE' && (path.startsWith('/documents/') || path.startsWith('/repos/'))))
    ) {
      return reply(res, 403, { message: 'This is disabled in the public demo' });
    }

    // 3. Chat limits: per visitor, then for everyone (protects the free AI quota)
    if (method === 'POST' && path.startsWith('/agent/chat')) {
      if (!take(`chat:${ip}`, chatLimit, windowMs)) {
        return reply(res, 429, {
          message: `Demo limit reached: ${chatLimit} messages per ${Math.round(windowMs / 60000)} minutes. Please try again in a bit.`,
        });
      }
      if (!take('chat:all', dailyLimit, 24 * 60 * 60_000)) {
        return reply(res, 429, {
          message: "The demo has reached today's message limit (it runs on a free AI quota). Please come back tomorrow.",
        });
      }
    }

    // 4. Indexing a repo uses embedding quota
    if (method === 'POST' && path === '/repos' && !take(`repo:${ip}`, repoLimit, 60 * 60_000)) {
      return reply(res, 429, { message: 'Repo limit reached for this hour. Please try again later.' });
    }

    next();
  });

  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3001, '0.0.0.0');
}
bootstrap();
