import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';

import { BusinessProfileGuard } from '../../auth/guards/business-profile.guard';
import { ProfileAuthGuard } from '../../auth/guards/profile-auth.guard';
import { SpreadsheetImportDto } from './dto/spreadsheet-import.dto';
import { ImportsService, type TemplateFormat } from './imports.service';
import { SHEET_MAX_BYTES } from './spreadsheet-reader';

const upload = FileInterceptor('file', {
  limits: { fileSize: SHEET_MAX_BYTES, files: 1 },
});

/**
 * « Importer un fichier Excel »: .xlsx or .csv, read on the server. Preview
 * first (nothing written), then the same file again to import.
 */
@ApiTags('Business')
@ApiBearerAuth()
@Controller('business/me/imports')
@UseGuards(ProfileAuthGuard, BusinessProfileGuard)
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  @Get('candidates/template')
  @ApiOperation({ summary: 'The file to fill in to import candidates' })
  async candidatesTemplate(
    @Query('format') format: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.imports.candidatesTemplate(formatOf(format));
    res.setHeader('Content-Type', file.contentType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.fileName}"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.end(file.body);
  }

  @Post('candidates/:offerId/preview')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseInterceptors(upload)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Read a spreadsheet of candidates for this offer: its columns, the match, each row checked. Nothing is written.',
    description:
      'Multipart: `file` (.xlsx or .csv, 5 MB, 2 000 rows), optional `mapping` (JSON: field → column index) and `keepOthers` ("true" keeps the other columns on the card).',
  })
  previewCandidates(
    @Req() req: { user: { profileId: string } },
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: SpreadsheetImportDto,
  ) {
    return this.imports.previewCandidates(
      req.user.profileId,
      offerId,
      file,
      dto.mapping,
      dto.keepOthers !== 'false',
    );
  }

  @Post('candidates/:offerId')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseInterceptors(upload)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Import the rows that passed as candidates of this offer, without a CV. Nobody is told.',
    description: 'The same fields as the preview.',
  })
  importCandidates(
    @Req() req: { user: { profileId: string } },
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: SpreadsheetImportDto,
  ) {
    return this.imports.importCandidates(
      req.user.profileId,
      offerId,
      file,
      dto.mapping,
      dto.keepOthers !== 'false',
    );
  }
}

function formatOf(format: string | undefined): TemplateFormat {
  return format === 'csv' ? 'csv' : 'xlsx';
}
