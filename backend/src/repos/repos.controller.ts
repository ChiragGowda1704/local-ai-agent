import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Post } from '@nestjs/common';
import { ReposService } from './repos.service.js';

@Controller('repos')
export class ReposController {
  constructor(private readonly repos: ReposService) {}

  @Get()
  list() {
    return this.repos.list();
  }

  // Adds a repo, or re-indexes it if it already exists
  @Post()
  add(@Body() body: { url?: string }) {
    if (!body?.url?.trim()) throw new BadRequestException('`url` is required');
    return this.repos.add(body.url);
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    const n = Number(id);
    if (!Number.isInteger(n)) throw new NotFoundException('Repository not found');
    await this.repos.remove(n);
    return { ok: true };
  }
}
