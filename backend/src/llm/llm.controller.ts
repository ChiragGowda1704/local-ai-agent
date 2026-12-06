import { BadRequestException, Body, Controller, Get, Post } from '@nestjs/common';
import { LlmService } from './llm.service.js';
import { ChatMessage } from './llm.types.js';

@Controller('llm')
export class LlmController {
  constructor(private readonly llm: LlmService) {}

  @Get('models')
  models() {
    return this.llm.listModels();
  }

  @Post('chat')
  async chat(@Body() body: { messages: ChatMessage[] }) {
    if (!Array.isArray(body?.messages) || body.messages.length === 0) {
      throw new BadRequestException('`messages` must be a non-empty array');
    }
    const reply = await this.llm.chat(body.messages);
    return { reply };
  }
}
