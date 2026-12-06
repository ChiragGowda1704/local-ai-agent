import { Module } from '@nestjs/common';
import { LlmModule } from '../llm/llm.module.js';
import { ReposService } from './repos.service.js';
import { ReposController } from './repos.controller.js';

@Module({
  imports: [LlmModule],
  providers: [ReposService],
  controllers: [ReposController],
  exports: [ReposService],
})
export class ReposModule {}
