import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { DbModule } from './db/db.module.js';
import { LlmModule } from './llm/llm.module.js';
import { AgentModule } from './agent/agent.module.js';
import { ConversationsModule } from './conversations/conversations.module.js';
import { DocumentsModule } from './documents/documents.module.js';
import { ReposModule } from './repos/repos.module.js';

@Module({
  imports: [DbModule, LlmModule, AgentModule, ConversationsModule, DocumentsModule, ReposModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
