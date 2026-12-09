import { Controller, Delete, Get, Headers, Param } from '@nestjs/common';
import { ConversationsService } from './conversations.service.js';
import { ownerFrom } from './owner.js';

@Controller('conversations')
export class ConversationsController {
  constructor(private readonly conversations: ConversationsService) {}

  @Get()
  list(@Headers('x-client-id') clientId?: string) {
    return this.conversations.list(ownerFrom(clientId));
  }

  @Get(':id')
  get(@Param('id') id: string, @Headers('x-client-id') clientId?: string) {
    return this.conversations.get(id, ownerFrom(clientId));
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Headers('x-client-id') clientId?: string) {
    await this.conversations.remove(id, ownerFrom(clientId));
    return { ok: true };
  }
}
