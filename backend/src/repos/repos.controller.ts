import { BadRequestException, Body, Controller, Delete, Get, Headers, NotFoundException, Param, Post } from '@nestjs/common';
import { ownerFrom } from '../conversations/owner.js';
import { ReposService } from './repos.service.js';

@Controller('repos')
export class ReposController {
  constructor(private readonly repos: ReposService) {}

  @Get()
  list(@Headers('x-client-id') clientId?: string) {
    return this.repos.list(ownerFrom(clientId));
  }

  // Adds a repo, or re-indexes it if it already exists
  @Post()
  add(@Body() body: { url?: string }, @Headers('x-client-id') clientId?: string) {
    if (!body?.url?.trim()) throw new BadRequestException('`url` is required');
    return this.repos.add(body.url, ownerFrom(clientId));
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Headers('x-client-id') clientId?: string) {
    const n = Number(id);
    if (!Number.isInteger(n)) throw new NotFoundException('Repository not found');
    await this.repos.remove(n, ownerFrom(clientId));
    return { ok: true };
  }
}
