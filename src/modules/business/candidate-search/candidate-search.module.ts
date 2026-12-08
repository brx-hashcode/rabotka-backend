import { Module } from '@nestjs/common';
import { QdrantModule } from '../../qdrant/qdrant.module';
import { RetrievalModule } from '../../rag/retrieval/retrieval.module';
import { CandidateIndexService } from './candidate-index.service';
import { CandidateSearchScheduler } from './candidate-search.scheduler';

/** « Mes profils » search in plain words (ATS plan, item 12). */
@Module({
  imports: [QdrantModule, RetrievalModule],
  providers: [CandidateIndexService, CandidateSearchScheduler],
  exports: [CandidateIndexService],
})
export class CandidateSearchModule {}
