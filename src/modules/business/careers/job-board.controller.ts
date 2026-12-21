import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../auth/decorators/public.decorator';
import { CareersService } from './careers.service';
import { JobBoardQueryDto } from './dto/job-board.dto';

/**
 * www.rabotka.work's « Offres d'emploi »: every business's open offers in one
 * list, for visitors with no account. Its own path, so no careers slug can
 * ever take it. An offer's page and its application form use the careers
 * endpoints (`public/careers/:slug/offers/:reference`).
 */
@ApiTags('Public')
@Controller('public/job-board')
export class JobBoardController {
  constructor(private readonly careers: CareersService) {}

  @Public()
  @Get()
  @Header('Cache-Control', 'public, max-age=300')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Open offers of every business, for the public job board',
  })
  list(@Query() query: JobBoardQueryDto) {
    return this.careers.jobBoard(query);
  }
}
