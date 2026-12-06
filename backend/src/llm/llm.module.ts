import { Module } from '@nestjs/common';
import { LlmService } from './llm.service.js';
import { LlmController } from './llm.controller.js';
import { EmbeddingService } from './embedding.service.js';

@Module({
  providers: [LlmService, EmbeddingService],
  controllers: [LlmController],
  exports: [LlmService, EmbeddingService],
})
export class LlmModule {}
