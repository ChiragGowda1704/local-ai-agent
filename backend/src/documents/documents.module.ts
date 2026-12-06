import { Module } from '@nestjs/common';
import { LlmModule } from '../llm/llm.module.js';
import { DocumentsService } from './documents.service.js';
import { DocumentContextService } from './document-context.service.js';
import { DocumentsController } from './documents.controller.js';

@Module({
  imports: [LlmModule],
  providers: [DocumentsService, DocumentContextService],
  controllers: [DocumentsController],
  exports: [DocumentsService, DocumentContextService],
})
export class DocumentsModule {}
