import type Redis from 'ioredis';
import { REDIS_CONNECTION } from './common/services/redis/redis.constants';
import { RedisThrottlerStorage } from './common/services/throttler/redis-throttler.storage';
import { positiveIntFromEnv } from './common/services/throttler/positive-int-from-env';
import { ArcjetModule, detectBot, fixedWindow, shield } from '@arcjet/nest';
import { Module } from '@nestjs/common';
import { createArcjetLoggerAdapter } from './common/utils/arcjet-logger.adapter.js';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { validateWhatsappEnv } from './modules/whatsapp/whatsapp.config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { ClientIpThrottlerGuard } from './common/guards/client-ip-throttler.guard';
import { MailerModule } from '@nestjs-modules/mailer';
import { I18nModule, AcceptLanguageResolver, QueryResolver } from 'nestjs-i18n';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PrismaModule } from './common/services/prisma/prisma.module';
import { TwilioModule } from './common/services/twilio/twilio.module';
import { AdminCacheModule } from './common/services/cache/admin-cache.module';
import { AdminArchiveModule } from './modules/admin-archive/admin-archive.module';
import { CollaborationGraphModule } from './modules/collaboration-graph/collaboration-graph.module';
import { RedisModule } from './common/services/redis/redis.module';
import { IdempotencyModule } from './common/services/idempotency/idempotency.module';
import { QueueModule } from './common/services/queue/queue.module';
import { DomainEventsModule } from './common/events/domain/domain-events.module';
import { HealthModule } from './modules/health/health.module';
import { getMailerTransportConfig } from './modules/mail/mailer-transport.config.js';
import { MailModule } from './modules/mail/mail.module';
import { AuthModule } from './modules/auth/auth.module';
import { OAuthModule } from './modules/oauth/oauth.module';
import { IdentityCheckModule } from './modules/identity-check/identity-check.module';
import { PartnerApiModule } from './modules/partner-api/partner-api.module';
import { ProfileModule } from './modules/profile/profile.module';
import { BusinessModule } from './modules/business/business.module';
import { UserModule } from './modules/user/user.module';
import { ConversationModule } from './modules/conversation/conversation.module';
import { JobOfferModule } from './modules/job-offer/job-offer.module';
import { JobCategoryModule } from './modules/job-category/job-category.module';
import { MatchingModule } from './modules/matching/matching.module';
import { RecommendationEngineModule } from './modules/recommendation-engine/recommendation-engine.module';
import { ApplicationModule } from './modules/application/application.module';
import { MobileFeedModule } from './modules/mobile-feed/mobile-feed.module';
import { AnswerFilesModule } from './modules/answer-files/answer-files.module';
import { PenaltyModule } from './modules/penalty/penalty.module';
import { PaymentRequestModule } from './modules/payment-request/payment-request.module';
import { FileModule } from './modules/file/file.module';
import { GeoModule } from './modules/geo/geo.module';
import { LogModule } from './modules/log/log.module';
import { WalletModule } from './modules/wallet/wallet.module';
import { WhatsAppModule } from './modules/whatsapp/whatsapp.module';
import { WhatsappAdminModule } from './modules/whatsapp-admin/whatsapp-admin.module';
import { WhatsAppTelemetryModule } from './modules/whatsapp/telemetry/whatsapp-telemetry.module';
import { PortfolioModule } from './modules/portfolio/portfolio.module';
import { ReferralModule } from './modules/referral/referral.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { ReminderModule } from './modules/bot/reminder/reminder.module';
import { PaymentsModule } from './modules/payments/payment.module';
import { KycModule } from './modules/kyc/kyc.module';
import { FeedbackModule } from './modules/feedback/feedback.module';
import { OnboardingAttemptAdminModule } from './modules/onboarding-attempt/onboarding-attempt-admin.module';
import { ClientErrorsModule } from './modules/client-errors/client-errors.module';
import { SystemConfigModule } from './modules/system-config/system-config.module';
import { StorageFetchModule } from './modules/file/storage-fetch.service';
import { QdrantModule } from './modules/qdrant/qdrant.module';
import { LlmModule } from './modules/rag/llm/llm.module';
import { IntentsModule } from './modules/rag/intents/intents.module';
import { RetrievalModule } from './modules/rag/retrieval/retrieval.module';
import { VovaAgentModule } from './modules/rag/agent/agent.module';
import { ClaimModule } from './modules/claim/claim.module';
import { ProfileNotificationModule } from './modules/profile-notification/profile-notification.module';
import { ProfileChatModule } from './modules/profile-chat/profile-chat.module';
import { ProfileViewsReminderModule } from './modules/profile-notification/profile-views-reminder.module';
import { BroadcastModule } from './modules/broadcast/broadcast.module';
import { DocumentModule } from './modules/document/document.module';
import { ContractModule } from './modules/contract/contract.module';
import { ResumeModule } from './modules/resume/resume.module';
import { ProfileCvModule } from './modules/profile-cv/profile-cv.module';
import { ProfileLinkedinModule } from './modules/profile-linkedin/profile-linkedin.module';
import { InvoiceModule } from './modules/invoice/invoice.module';
import { EventModule } from './modules/event/event.module';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { WsNotificationsModule } from './modules/ws-notifications/ws-notifications.module';
import { ChatModule } from './modules/chat/chat.module';
import { ContactUnlockModule } from './modules/contact-unlock/contact-unlock.module';
import { FieldAgentModule } from './modules/field-agent/field-agent.module';
import { StorageModule } from './common/services/storage/storage.module';
import { PaymentGatewayModule } from './common/services/payment/payment-gateway.module';
import { FxModule } from './common/services/fx/fx.module';
import { AdvertisementModule } from './modules/advertisement/advertisement.module';
import { ImageWatermarkModule } from './common/services/image-watermark/image-watermark.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { HttpOnlyArcjetGuard } from './common/guards/http-only-arcjet.guard';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
      cache: true,
      expandVariables: true,
      // Fails the boot naming every blank WhatsApp credential, rather than
      // letting the process start and drop messages silently.
      validate: validateWhatsappEnv,
    }),
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      // REDIS_CONNECTION comes from the global RedisModule.
      inject: [ConfigService, REDIS_CONNECTION],
      useFactory: (config: ConfigService, redis: Redis) => ({
        throttlers: [
          {
            // Environment values are strings whatever `get<number>` says. A
            // string TTL made the storage compute `Date.now() + "60000"` — a
            // block that never expired, so an IP over the limit stayed locked
            // out of that route until the next restart.
            ttl: positiveIntFromEnv(config.get('THROTTLE_TTL'), 60_000),
            limit: positiveIntFromEnv(config.get('THROTTLE_LIMIT'), 100),
          },
        ],
        // Shared across instances and restarts; see RedisThrottlerStorage.
        storage: new RedisThrottlerStorage(redis),
      }),
    }),
    ArcjetModule.forRootAsync({
      isGlobal: true,
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const isDev = config.get<string>('NODE_ENV') !== 'production';
        return {
          key: config.get<string>('ARCJET_KEY') ?? '',
          log: createArcjetLoggerAdapter(),
          rules: [
            shield({ mode: isDev ? 'DRY_RUN' : 'LIVE' }),
            detectBot({
              mode: 'DRY_RUN',
              allow: ['CATEGORY:SEARCH_ENGINE'],
            }),
            fixedWindow({
              mode: isDev ? 'DRY_RUN' : 'LIVE',
              window: '60s',
              max: 100,
            }),
          ],
        };
      },
    }),
    I18nModule.forRoot({
      fallbackLanguage: 'fr',
      loaderOptions: {
        path: (() => {
          const srcI18n = path.join(process.cwd(), 'src', 'i18n');
          const distI18n = path.join(process.cwd(), 'dist', 'i18n');
          return fs.existsSync(srcI18n) ? srcI18n : distI18n;
        })(),
        watch: true,
      },
      resolvers: [
        { use: QueryResolver, options: ['lang'] },
        AcceptLanguageResolver,
      ],
    }),
    PrismaModule,
    TwilioModule,
    RedisModule.forRoot(),
    IdempotencyModule,
    AdminCacheModule,
    AdminArchiveModule,
    CollaborationGraphModule,
    QueueModule.forRoot(),
    DomainEventsModule,
    MailerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => getMailerTransportConfig(config),
    }),
    HealthModule,
    MailModule,
    WhatsAppTelemetryModule,
    WhatsAppModule,
    WhatsappAdminModule,
    PortfolioModule,
    ReferralModule,
    ReminderModule,
    AuthModule,
    OAuthModule,
    IdentityCheckModule,
    PartnerApiModule,
    ProfileModule,
    BusinessModule,
    UserModule,
    ConversationModule,
    JobOfferModule,
    JobCategoryModule,
    MatchingModule,
    RecommendationEngineModule,
    ApplicationModule,
    MobileFeedModule,
    AnswerFilesModule,
    PenaltyModule,
    PaymentRequestModule,
    SystemConfigModule,
    StorageFetchModule,
    StorageModule,
    PaymentGatewayModule,
    FxModule,
    ImageWatermarkModule,
    FileModule,
    GeoModule,
    LogModule,
    WalletModule,
    ClaimModule,
    ProfileNotificationModule,
    ProfileChatModule,
    ProfileViewsReminderModule,
    BroadcastModule,
    DocumentModule,
    ContractModule,
    ResumeModule,
    ProfileCvModule,
    ProfileLinkedinModule,
    InvoiceModule,
    EventModule,
    DashboardModule,
    PaymentsModule,
    KycModule,
    FeedbackModule,
    OnboardingAttemptAdminModule,
    ClientErrorsModule,
    QdrantModule,
    LlmModule,
    IntentsModule,
    RetrievalModule,
    VovaAgentModule,
    EventEmitterModule.forRoot({ wildcard: true }),
    ContactUnlockModule,
    WsNotificationsModule,
    AdvertisementModule,
    ChatModule,
    FieldAgentModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: HttpOnlyArcjetGuard },
    { provide: APP_GUARD, useClass: ClientIpThrottlerGuard },
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
  ],
})
export class AppModule {}
