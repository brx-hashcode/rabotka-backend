import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../common/services/prisma/prisma.module';
import { RetrievalModule } from '../rag/retrieval/retrieval.module';
import { WorkerSearchIndexService } from './worker-search-index.service';
import { WorkerSearchScheduler } from './worker-search.scheduler';
import { WorkerSearchService } from './worker-search.service';

/** « Trouver des profils » on Typesense (worker-search). */
@Module({
  imports: [ConfigModule, PrismaModule, RetrievalModule],
  providers: [
    WorkerSearchIndexService,
    WorkerSearchService,
    WorkerSearchScheduler,
  ],
  exports: [WorkerSearchService],
})
export class WorkerSearchModule {}
