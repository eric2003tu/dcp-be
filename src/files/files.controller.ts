import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Res,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Permission, SignedIn } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { fileRefSchema, idParam } from '../common/schemas.js';
import { FilesService, type UploadedFile } from './files.service.js';
import { MAX_FILE_BYTES, MAX_FILES, UPLOAD_BODY, UploadFieldsDto } from './dto/files.dto.js';

@ApiTags('Files')
@ApiErrors()
@Controller('files')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Post()
  @Permission('general.upload')
  @UseInterceptors(FilesInterceptor('files', MAX_FILES, { limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody(UPLOAD_BODY)
  @ApiOperation({
    summary: 'Upload documents (PDF, Word, Excel, CSV, JPG, PNG; 10 MB each, 10 at a time)',
    description:
      'Returns a reference per file. Attach them to a record by sending their ids in `files.added` when saving it.',
  })
  @ApiResult(fileRefSchema, { status: 201, isArray: true })
  upload(@UploadedFiles() files: UploadedFile[] = [], @Body({ schema: UploadFieldsDto }) body: UploadFieldsDto) {
    return this.files.upload(files, body.types);
  }

  @Get(':id')
  @SignedIn()
  @ApiProduces('application/octet-stream')
  @ApiOperation({ summary: 'Open an uploaded document (only within your cooperative scope)' })
  async download(@Param('id', { schema: idParam }) id: string, @Res() response: Response) {
    const { file, bytes } = await this.files.download(id);
    const name = file.name.replace(/[^\w.\- ]+/g, '_');
    response
      .status(200)
      .set({
        'Content-Type': file.mime,
        'Content-Length': String(bytes.length),
        'Content-Disposition': `inline; filename="${name}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      .end(bytes);
  }
}
