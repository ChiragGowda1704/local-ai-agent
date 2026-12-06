import { Body, Controller, Post, BadRequestException } from '@nestjs/common';
import { LlmService } from './llm.service.js';
import { ChatMessage } from './llm.types.js';

@Controller('llm')
export class LlmController {
  constructor(private readonly llm: LlmService) {}

  @Post('chat')
  async chat(@Body() body: { messages: ChatMessage[] }) {
    if (!Array.isArray(body?.messages) || body.messages.length === 0) {
      throw new BadRequestException('`messages` must be a non-empty array');
    }
    const reply = await this.llm.chat(body.messages);
    return { reply };
  }
}
