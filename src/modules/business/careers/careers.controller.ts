import {
  BadRequestException,
  Query,
  Header,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  FileFieldsInterceptor,
  FileInterceptor,
  FilesInterceptor,
} from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { sendPrivateFile } from '../../profile/send-private-file';
import { Public } from '../../auth/decorators/public.decorator';
import { BusinessProfileGuard } from '../../auth/guards/business-profile.guard';
import { KycVerifiedGuard } from '../../auth/guards/kyc-verified.guard';
import { ProfileAuthGuard } from '../../auth/guards/profile-auth.guard';
import { CareersService } from './careers.service';
import { jobsExportCsv, jobsExportYaml } from './jobs-export';
import { CandidateStatusService } from './candidate-status.service';
import { callerOf, MailboxService } from '../mailbox/mailbox.service';
import { WhatsappNumbersService } from '../whatsapp-cv/whatsapp-numbers.service';
import { MAX_PICKED_CVS } from '../whatsapp-cv/whatsapp-cv-files';
import {
  AnalyseExternalDto,
  ApplyDto,
  DeleteImportedDto,
  ImportCvsDto,
  RefuseExternalDto,
} from './dto/apply.dto';

const MAX_CV_BYTES = 10 * 1024 * 1024;
/** Per request: the site sends a batch in chunks, the plan's own limit is the service's. */
const MAX_IMPORTED_FILES = 20;

/** The public careers page of a business: no session, no contact details. */
@ApiTags('Public')
@Controller('public/careers')
export class CareersController {
  constructor(
    private readonly careers: CareersService,
    private readonly status_: CandidateStatusService,
  ) {}

  @Public()
  @Get()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({ summary: 'Verified businesses with open offers' })
  companies() {
    return this.careers.companies();
  }

  @Public()
  @Get('feed.xml')
  @Header('Content-Type', 'application/xml; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=900')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Open offers as an XML feed for job aggregators' })
  feed(@Query('for') site?: string) {
    return this.careers.feed(site ?? 'feed');
  }

  // Before `:slug`, which would take it otherwise; « sitemap » is never a slug.
  @Public()
  @Get('sitemap')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Pages search engines may list' })
  sitemap() {
    return this.careers.sitemap();
  }

  // Before `:slug`: « pool » is a reserved slug.
  @Public()
  @Post('pool/withdraw/:token')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: '« Retirer ma candidature de la liste », from the e-mail link',
    description:
      'Ends the consent to be kept for other posts: the business no longer keeps or finds the candidate; the CV goes as the offer closes.',
  })
  withdrawFromPool(@Param('token') token: string) {
    return this.careers.withdrawFromPool(token);
  }

  // Before `:slug`: « status » is a reserved slug.
  @Public()
  @Get('status/:token')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'An outside candidate’s status page, from the link in each e-mail',
  })
  status(@Param('token') token: string) {
    return this.status_.view(token);
  }

  @Public()
  @Post('status/:token/withdraw')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: '« Retirer ma candidature », while nobody has decided',
    description:
      'The team keeps it as « Retirée » and is told; upcoming interviews are cancelled.',
  })
  withdraw(@Param('token') token: string) {
    return this.status_.withdraw(token);
  }

  // Before `:slug` too; « partners » is a reserved slug.
  @Public()
  @Get('partners')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary: '« Ils recrutent avec Rabotka »: partners staff picked',
  })
  partners() {
    return this.careers.partners();
  }

  @Public()
  @Get(':slug')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({ summary: 'A business and its open offers' })
  company(@Param('slug') slug: string) {
    return this.careers.company(slug);
  }

  // A business's open offers for an integrator, in the format they ask for.
  // The same offers as its careers page; refreshed at most every 15 minutes.
  @Public()
  @Get(':slug/jobs.json')
  @Header('Cache-Control', 'public, max-age=900')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary: "A business's open offers for an integrator (JSON)",
  })
  jobsJson(@Param('slug') slug: string) {
    return this.careers.jobsExport(slug);
  }

  @Public()
  @Get(':slug/jobs.yaml')
  @Header('Content-Type', 'application/yaml; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=900')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary: "A business's open offers for an integrator (YAML)",
  })
  async jobsYaml(@Param('slug') slug: string) {
    return jobsExportYaml(await this.careers.jobsExport(slug));
  }

  @Public()
  @Get(':slug/jobs.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=900')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({ summary: "A business's open offers for an integrator (CSV)" })
  async jobsCsv(
    @Param('slug') slug: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data = await this.careers.jobsExport(slug);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${data.company.slug}-offres.csv"`,
    );
    return jobsExportCsv(data);
  }

  @Public()
  @Get(':slug/offers/:reference')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({ summary: 'One open offer, with the questions it asks' })
  offer(@Param('slug') slug: string, @Param('reference') reference: string) {
    return this.careers.offer(slug, reference);
  }

  @Public()
  @Post(':slug/offers/:reference/apply')
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'cv', maxCount: 1 },
        // « Fichier » answers: an answer `file:<i>` is the i-th of these.
        { name: 'answerFiles', maxCount: 5 },
      ],
      { limits: { fileSize: MAX_CV_BYTES, files: 6 } },
    ),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Apply with a CV, without a Rabotka account' })
  apply(
    @Param('slug') slug: string,
    @Param('reference') reference: string,
    @UploadedFiles()
    files: { cv?: Express.Multer.File[]; answerFiles?: Express.Multer.File[] },
    @Body() dto: ApplyDto,
  ) {
    return this.careers.apply(
      slug,
      reference,
      files?.cv?.[0],
      dto,
      files?.answerFiles ?? [],
    );
  }
}

/** The business's side: who applied from its public page. */
@ApiTags('Business')
@ApiBearerAuth()
@Controller('business/me/external-applications')
@UseGuards(ProfileAuthGuard, BusinessProfileGuard)
export class ExternalApplicationsController {
  constructor(
    private readonly careers: CareersService,
    private readonly mailboxes: MailboxService,
    private readonly whatsapp: WhatsappNumbersService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Applications from the public careers page' })
  list(
    @Req() req: { user: { profileId: string } },
    @Query('offerId', new ParseUUIDPipe({ optional: true })) offerId?: string,
  ) {
    return this.careers.listForBusiness(req.user.profileId, offerId);
  }

  @Get(':id/cv')
  @ApiOperation({ summary: 'The CV, until it is deleted' })
  async cv(
    @Req() req: { user: { profileId: string } },
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ): Promise<void> {
    sendPrivateFile(res, await this.careers.cvFile(req.user.profileId, id));
  }

  @Post(':id/cv')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_CV_BYTES, files: 1 } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Add the CV of a candidate imported from a spreadsheet; read when the plan has CVs left',
    description: 'Multipart: `file` (PDF, DOCX, JPG, PNG, WEBP).',
  })
  attachCv(
    @Req() req: { user: { profileId: string } },
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return this.careers.attachCv(req.user.profileId, id, file);
  }

  @Post('analyse')
  // Reaches candidates or uses the plan: only once the organisation is approved.
  @UseGuards(KycVerifiedGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Score these CVs; each uses one of the plan’s « CV inclus »',
  })
  analyse(
    @Req() req: { user: { profileId: string } },
    @Body() dto: AnalyseExternalDto,
  ) {
    return this.careers.analyseRequested(
      req.user.profileId,
      dto.offerId,
      dto.applicationId,
      // Failed before now: the one on screen, without the automatic retry's wait.
      dto.retry ? new Date() : undefined,
    );
  }

  @Post('import')
  // Uses the plan: only once the organisation is approved.
  @UseGuards(KycVerifiedGuard)
  // A large batch arrives in several requests.
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseInterceptors(
    FilesInterceptor('files', MAX_IMPORTED_FILES, {
      limits: { fileSize: MAX_CV_BYTES },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Import CVs into an offer: they are read and ranked with its candidates',
    description:
      'Multipart: `offerId`, `files` (PDF, DOCX, JPG, PNG, WEBP), `mailAttachments` (CVs ticked in a connected mailbox) and/or `whatsappFiles` (CVs received on a connected WhatsApp number). Each uses one of the plan’s « CV inclus »; nobody is e-mailed on import.',
  })
  async import(
    @Req() req: { user: { profileId: string; memberId?: string } },
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Body() dto: ImportCvsDto,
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
    return this.careers.importCvs(req.user.profileId, dto.offerId, [
      ...(files ?? []).map((f) => ({
        ...f,
        source: 'import-device' as const,
      })),
      ...fromMail.map((f) => ({ ...f, source: 'import-gmail' as const })),
      ...fromWhatsapp.map((f) => ({
        ...f,
        source: 'import-whatsapp' as const,
      })),
    ]);
  }

  @Post('delete')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Delete imported CVs (never an application): the candidate, its analysis and files',
  })
  deleteImported(
    @Req() req: { user: { profileId: string } },
    @Body() dto: DeleteImportedDto,
  ) {
    return this.careers.deleteImported(req.user.profileId, dto.ids);
  }

  @Post(':id/retain')
  @ApiOperation({ summary: 'Retain it; the candidate is told by e-mail' })
  retain(
    @Req() req: { user: { profileId: string } },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.careers.retain(req.user.profileId, id);
  }

  @Post(':id/unretain')
  @ApiOperation({
    summary:
      'Take a retention back: the candidate waits again and is told by e-mail',
  })
  unretain(
    @Req() req: { user: { profileId: string } },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.careers.unretain(req.user.profileId, id);
  }

  @Post(':id/refuse')
  @ApiOperation({ summary: 'Refuse it; the candidate is told by e-mail' })
  refuse(
    @Req() req: { user: { profileId: string } },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RefuseExternalDto,
  ) {
    return this.careers.refuse(req.user.profileId, id, dto.message);
  }
}
