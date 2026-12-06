import { Controller, Delete, Get, Param } from '@nestjs/common';
import { ConversationsService } from './conversations.service.js';

@Controller('conversations')
export class ConversationsController {
  constructor(private readonly conversations: ConversationsService) {}

  @Get()
  list() {
    return this.conversations.list();
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.conversations.get(id);
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    await this.conversations.remove(id);
    return { ok: true };
  }
}
