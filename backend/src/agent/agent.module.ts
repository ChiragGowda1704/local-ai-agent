import { Module } from '@nestjs/common';
import { LlmModule } from '../llm/llm.module.js';
import { ConversationsModule } from '../conversations/conversations.module.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { ReposModule } from '../repos/repos.module.js';
import { AgentController } from './agent.controller.js';
import { AgentService } from './agent.service.js';
import { ToolRegistry } from './tools/tool-registry.js';

@Module({
  imports: [LlmModule, ConversationsModule, DocumentsModule, ReposModule],
  controllers: [AgentController],
  providers: [AgentService, ToolRegistry],
})
export class AgentModule {}
