import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  Logger,
  NotFoundException,
  Post,
  Res,
} from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { AgentService } from './agent.service.js';
import type { AgentEvent, AgentResult } from './agent.service.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { ownerFrom } from '../conversations/owner.js';
import { ReposService } from '../repos/repos.service.js';
import { RequestAbortedError } from '../llm/errors.js';

const MAX_MESSAGE_CHARS = 4000;

type ChatBody = { conversationId?: string; message?: string; model?: string; repoId?: number };

@Controller('agent')
export class AgentController {
  private readonly logger = new Logger(AgentController.name);

  constructor(
    private readonly agent: AgentService,
    private readonly conversations: ConversationsService,
    private readonly repos: ReposService,
  ) {}

  private async prepare(body: ChatBody, owner: string) {
    const message = body?.message?.trim();
    if (!message) throw new BadRequestException('`message` must be a non-empty string');
    if (message.length > MAX_MESSAGE_CHARS) {
      throw new BadRequestException(`Message is too long (max ${MAX_MESSAGE_CHARS} characters)`);
    }

    // Repo mode: the repo must exist and be fully indexed
    let repoId: number | undefined;
    if (body.repoId !== undefined && body.repoId !== null) {
      const repo = await this.repos.get(Number(body.repoId), owner);
      if (!repo) throw new NotFoundException('Repository not found');
      if (repo.status !== 'ready') throw new BadRequestException('That repository is not ready yet');
      repoId = repo.id;
    }

    let conversationId = body.conversationId;
    let created = false;
    if (conversationId) {
      await this.conversations.assertExists(conversationId, owner);
    } else {
      const title = message.length > 40 ? message.slice(0, 40) + '…' : message;
      conversationId = (await this.conversations.create(title, owner)).id;
      created = true;
    }

    const history = await this.conversations.history(conversationId);
    return { conversationId, message, history, created, repoId };
  }

  private async save(
    conversationId: string,
    message: string,
    result: Pick<AgentResult, 'reply' | 'steps'>,
  ) {
    await this.conversations.addMessage(conversationId, 'user', message);
    await this.conversations.addMessage(conversationId, 'assistant', result.reply, result.steps);
  }

  // Plain JSON version (handy for curl)
  @Post('chat')
  async chat(@Body() body: ChatBody, @Headers('x-client-id') clientId?: string) {
    const owner = ownerFrom(clientId);
    const { conversationId, message, history, created, repoId } = await this.prepare(body, owner);
    try {
      const result = await this.agent.run(
        [...history, { role: 'user', content: message }],
        body.model,
        repoId,
      );
      await this.save(conversationId, message, result);
      return { conversationId, ...result };
    } catch (err) {
      if (created) await this.conversations.remove(conversationId, owner).catch(() => undefined);
      throw err;
    }
  }

  // Server-Sent Events version (used by the React app)
  @Post('chat/stream')
  async chatStream(
    @Body() body: ChatBody,
    @Res() res: ServerResponse,
    @Headers('x-client-id') clientId?: string,
  ) {
    const owner = ownerFrom(clientId);
    const { conversationId, message, history, created, repoId } = await this.prepare(body, owner);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    // If the browser disconnects (Stop button), cancel the model request too
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });

    let partial = '';
    const send = (event: AgentEvent) => {
      if (event.type === 'token') partial += event.text;
      else if (event.type === 'reset') partial = '';
      if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    send({ type: 'start', conversationId });

    try {
      const result = await this.agent.execute(
        [...history, { role: 'user', content: message }],
        send,
        abort.signal,
        body.model,
        repoId,
      );
      await this.save(conversationId, message, result);
      send({ type: 'done', conversationId, ...result });
    } catch (err) {
      if (err instanceof RequestAbortedError) {
        // Keep what was generated so far, so the history matches what the user saw
        const reply = partial.trim() ? `${partial.trim()}\n\n*(stopped)*` : '*(stopped)*';
        await this.save(conversationId, message, { reply, steps: [] }).catch(() => undefined);
      } else {
        this.logger.error(`Stream failed: ${err instanceof Error ? err.message : String(err)}`);
        if (created) await this.conversations.remove(conversationId, owner).catch(() => undefined);
        send({ type: 'error', message: err instanceof Error ? err.message : 'Something went wrong' });
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
  }
}
