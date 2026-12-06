import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { DocumentsService } from './documents.service.js';

type UploadedFileLike = { originalname: string; buffer: Buffer; size: number };

@Controller('documents')
export class DocumentsController {
  constructor(private readonly docs: DocumentsService) {}

  @Get()
  list() {
    return this.docs.list();
  }

  @Post('reindex')
  reindex() {
    return this.docs.ingestAll();
  }

  @Post('search')
  search(@Body() body: { query?: string }) {
    if (!body?.query?.trim()) throw new BadRequestException('`query` is required');
    return this.docs.search(body.query);
  }

  @Post('upload')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 15 * 1024 * 1024 } }))
  upload(@UploadedFile() file: UploadedFileLike | undefined) {
    if (!file) throw new BadRequestException('No file received (the field name must be "file")');
    return this.docs.saveUpload(file.originalname, file.buffer);
  }

  @Delete(':source')
  remove(@Param('source') source: string) {
    return this.docs.remove(source);
  }
}
