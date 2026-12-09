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

  const passcode = process.env.APP_PASSCODE?.trim();
  const demo = process.env.DEMO_MODE === 'true';
  const chatLimit = Number(process.env.CHAT_LIMIT ?? 0);
  const windowMs = Number(process.env.CHAT_WINDOW_MIN ?? 10) * 60_000;
  const hits = new Map<string, number[]>();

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

    // 1. Passcode for everything except the health check at "/"
    if (passcode && !(method === 'GET' && path === '/')) {
      const given = String(req.headers['x-passcode'] ?? '');
      if (!same(given, passcode)) return reply(res, 401, { message: 'Passcode required' });
    }
    if (method === 'GET' && path === '/auth/check') return reply(res, 200, { ok: true });

    // 2. Demo mode: visitors cannot change the shared documents
    if (
      demo &&
      ((method === 'POST' && (path === '/documents/upload' || path === '/documents/reindex')) ||
        (method === 'DELETE' && path.startsWith('/documents/')))
    ) {
      return reply(res, 403, { message: 'This is disabled in the public demo' });
    }

    // 3. Limit chat messages per visitor
    if (chatLimit > 0 && method === 'POST' && path.startsWith('/agent/chat')) {
      const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
      const now = Date.now();
      if (hits.size > 5000) hits.clear();
      const recent = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
      if (recent.length >= chatLimit) {
        return reply(res, 429, {
          message: `Demo limit reached: ${chatLimit} messages per ${Math.round(windowMs / 60000)} minutes. Please try again later.`,
        });
      }
      recent.push(now);
      hits.set(ip, recent);
    }
    next();
  });

  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3001, '0.0.0.0');
}
bootstrap();
