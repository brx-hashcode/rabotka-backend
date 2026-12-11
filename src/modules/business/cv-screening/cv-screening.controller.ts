import {
  BadRequestException,
  Body,
  Controller,
  InternalServerErrorException,
  Logger,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { ProfileAuthGuard } from '../../auth/guards/profile-auth.guard';
import { BusinessProfileGuard } from '../../auth/guards/business-profile.guard';
import { KycVerifiedGuard } from '../../auth/guards/kyc-verified.guard';
import type { ProfileAuthenticatedRequest } from '../../auth/guards/jwt-auth.guard';
import { htmlToPdf } from '../../../common/utils/puppeteer';
import { sendPrivateFile } from '../../profile/send-private-file';
import {
  buildChatReportFilename,
  buildChatReportHtml,
  type ChatReportInput,
} from './cv-chat-report';
import { CvScreeningService } from './cv-screening.service';
import { callerOf, MailboxService } from '../mailbox/mailbox.service';
import { WhatsappNumbersService } from '../whatsapp-cv/whatsapp-numbers.service';
import { MAX_PICKED_CVS } from '../whatsapp-cv/whatsapp-cv-files';
import { CvChatService, OffTopicError } from './cv-chat.service';
import {
  CvCompareService,
  MAX_COMPARED,
  MIN_COMPARED,
} from './cv-compare.service';
import {
  AddCvScreeningFilesDto,
  CreateCvScreeningDto,
  CvChatQuestionDto,
  CvCompareDto,
} from './dto/create-cv-screening.dto';

/**
 * Hard ceilings above any plan: the plan's own limits (CVs per upload, file
 * size) are checked by the service, these only stop an oversized request
 * before it is read into memory.
 */
const MAX_FILES = 100;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** « Analyse de CV »: the business's AI screenings. */
@ApiTags('Business')
@ApiBearerAuth()
@Controller('business/me/cv-screenings')
@UseGuards(ProfileAuthGuard, BusinessProfileGuard)
export class CvScreeningController {
  private readonly logger = new Logger(CvScreeningController.name);

  constructor(
    private readonly screenings: CvScreeningService,
    private readonly chat: CvChatService,
    private readonly compare: CvCompareService,
    private readonly mailboxes: MailboxService,
    private readonly whatsapp: WhatsappNumbersService,
  ) {}

  /**
   * The CVs ticked in a mailbox and in a WhatsApp number, read into files:
   * five at most, from both together.
   */
  private async picked(
    req: ProfileAuthenticatedRequest,
    dto: Pick<CreateCvScreeningDto, 'mailAttachments' | 'whatsappFiles'>,
  ) {
    const mail = dto.mailAttachments ?? [];
    const whatsapp = dto.whatsappFiles ?? [];
    if (mail.length + whatsapp.length > MAX_PICKED_CVS) {
      throw new BadRequestException(
        `${MAX_PICKED_CVS} CV au plus depuis votre messagerie et WhatsApp.`,
      );
    }
    const caller = callerOf(req.user);
    const fromMail = await this.mailboxes.download(caller, mail);
    const fromWhatsapp = await this.whatsapp.download(caller, whatsapp);
    return [...fromMail, ...fromWhatsapp];
  }

  @Post()
  // Reaches candidates or uses the plan: only once the organisation is approved.
  @UseGuards(KycVerifiedGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseInterceptors(
    FilesInterceptor('files', MAX_FILES, {
      limits: { fileSize: MAX_FILE_BYTES },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload CVs for one job; the AI reads and ranks them',
    description:
      'Multipart: `files` (PDF, DOCX, JPG, PNG, WEBP), `mailAttachments` (CVs ticked in a connected mailbox) and/or `whatsappFiles` (CVs received on a connected WhatsApp number), read here, plus `offerId` or `jobTitle` and `jobText`. Takes the CVs from the plan’s « CV inclus » at once; the ones that cannot be read are given back.',
  })
  async create(
    @Req() req: ProfileAuthenticatedRequest,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Body() dto: CreateCvScreeningDto,
  ) {
    const { mailAttachments, whatsappFiles, ...job } = dto;
    // Same checks as an upload: the plan's limits, the file types, the quota.
    const picked = await this.picked(req, { mailAttachments, whatsappFiles });
    return this.screenings.create(
      req.user.profileId,
      [...(files ?? []), ...picked],
      job,
    );
  }

  @Post(':id/files')
  // Reaches candidates or uses the plan: only once the organisation is approved.
  @UseGuards(KycVerifiedGuard)
  // A large batch arrives in several requests.
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseInterceptors(
    FilesInterceptor('files', MAX_FILES, {
      limits: { fileSize: MAX_FILE_BYTES },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Add CVs to a screening opened by hand (a batch sent in several requests)',
    description:
      'Multipart: `files`, `mailAttachments` and/or `whatsappFiles`. Charged on the plan’s « CV inclus » per request; the plan’s CVs per analysis count for the whole screening.',
  })
  async addFiles(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Body() dto: AddCvScreeningFilesDto,
  ) {
    const picked = await this.picked(req, dto);
    return this.screenings.addFiles(req.user.profileId, id, [
      ...(files ?? []),
      ...picked,
    ]);
  }

  @Get()
  @ApiOperation({ summary: 'Its screenings, newest first' })
  list(
    @Req() req: ProfileAuthenticatedRequest,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.screenings.list(
      req.user.profileId,
      Math.max(0, Number.parseInt(page ?? '0', 10) || 0),
      Math.min(50, Math.max(1, Number.parseInt(limit ?? '20', 10) || 20)),
    );
  }

  @Get(':id')
  @ApiOperation({ summary: 'One screening, its CVs best first' })
  get(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.screenings.get(req.user.profileId, id);
  }

  @Get(':id/resumes/:resumeId/file')
  @ApiOperation({ summary: 'One CV’s file, until the retention purge' })
  async file(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('resumeId', ParseUUIDPipe) resumeId: string,
    @Res() res: Response,
  ): Promise<void> {
    sendPrivateFile(
      res,
      await this.screenings.file(req.user.profileId, id, resumeId),
    );
  }

  @Get(':id/resumes/:resumeId/chat')
  @ApiOperation({
    summary: 'The conversation about one CV, and the questions left',
  })
  chatHistory(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('resumeId', ParseUUIDPipe) resumeId: string,
  ) {
    return this.chat.history(req.user.profileId, id, resumeId);
  }

  @Get(':id/resumes/:resumeId/chat.pdf')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'The conversation about one CV, as a PDF (no contact details)',
  })
  async chatPdf(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('resumeId', ParseUUIDPipe) resumeId: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.sendReport(
      res,
      await this.chat.report(req.user.profileId, id, resumeId),
    );
  }

  @Post(':id/resumes/:resumeId/chat')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Ask about one CV; the answer streams back',
    description:
      'Server-sent events: `delta` ({ text }) as the answer is written, then `done` ({ remaining }) or `error` ({ message }); a question outside the recruitment gets `off_topic` ({ message }) then `done`, and is not counted. Refusals (no plan, questions used up, CV purged) are plain HTTP errors before the stream starts.',
  })
  async ask(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('resumeId', ParseUUIDPipe) resumeId: string,
    @Body() dto: CvChatQuestionDto,
    @Res() res: Response,
  ): Promise<void> {
    const turn = await this.chat.prepare(
      req.user.profileId,
      id,
      resumeId,
      dto.question,
    );
    await streamAnswer(
      res,
      (signal) => this.chat.answer(turn, signal),
      turn.remaining,
    );
  }

  @Post(':id/comparisons')
  @ApiOperation({
    summary: 'Open (or reopen) the conversation comparing some of its CVs',
    description: `${MIN_COMPARED} to ${MAX_COMPARED} scored CVs; the same selection reopens the same conversation.`,
  })
  openComparison(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CvCompareDto,
  ) {
    return this.compare.open(req.user.profileId, id, dto.resumeIds);
  }

  @Get(':id/comparisons/:comparisonId/chat.pdf')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'The comparison’s conversation, as a PDF (no contact details)',
  })
  async comparisonPdf(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('comparisonId', ParseUUIDPipe) comparisonId: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.sendReport(
      res,
      await this.compare.report(req.user.profileId, id, comparisonId),
    );
  }

  @Post(':id/comparisons/:comparisonId/chat')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Ask about the compared CVs; the answer streams back',
    description: 'Same events as the one-CV chat: `delta`, `done`, `error`.',
  })
  async askComparison(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('comparisonId', ParseUUIDPipe) comparisonId: string,
    @Body() dto: CvChatQuestionDto,
    @Res() res: Response,
  ): Promise<void> {
    const turn = await this.compare.prepare(
      req.user.profileId,
      id,
      comparisonId,
      dto.question,
    );
    await streamAnswer(
      res,
      (signal) => this.compare.answer(turn, signal),
      turn.remaining,
    );
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a screening and its files' })
  async remove(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ deleted: true }> {
    await this.screenings.remove(req.user.profileId, id);
    return { deleted: true };
  }

  private async sendReport(res: Response, input: ChatReportInput) {
    let pdf: Buffer;
    try {
      pdf = await htmlToPdf(buildChatReportHtml(input), 'Analyse de CV');
    } catch (err) {
      // The business sees only the generic message: keep the real cause.
      this.logger.error(
        'CV chat PDF generation failed',
        err instanceof Error ? err.stack : String(err),
      );
      throw new InternalServerErrorException(
        'Le PDF n’a pas pu être créé. Réessayez dans un instant.',
      );
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${buildChatReportFilename(input)}"`,
    );
    res.send(pdf);
  }
}

/**
 * An answer as server-sent events: `delta` as it is written, then `done`
 * (questions left) or `error`. The reader leaving stops the model.
 */
async function streamAnswer(
  res: Response,
  answer: (signal: AbortSignal) => AsyncGenerator<string>,
  remaining: number,
): Promise<void> {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  // No proxy on the way may hold the answer back to compress or buffer it.
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const reader = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) reader.abort();
  });
  const send = (event: string, data: unknown) =>
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  try {
    for await (const text of answer(reader.signal)) send('delta', { text });
    if (!reader.signal.aborted) send('done', { remaining });
  } catch (err) {
    if (err instanceof OffTopicError) {
      // Said as the assistant's reply, not as a failure; the question was
      // taken back, so as many are left as before it.
      send('off_topic', { message: err.message });
      send('done', { remaining: remaining + 1 });
    } else {
      send('error', {
        message:
          'La réponse n’a pas pu être rédigée. Réessayez dans un instant : cette question n’est pas décomptée.',
      });
    }
  }
  res.end();
}
