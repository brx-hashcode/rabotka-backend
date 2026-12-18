import {
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { answerSnippet } from '../cv-screening/lenient-answer';
import {
  AIMessage,
  HumanMessage,
  type BaseMessage,
} from '@langchain/core/messages';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { GeoService } from '../../geo/geo.service';
import { LlmService } from '../../rag/llm/llm.service';
import {
  BUSINESS_CATEGORY_LABELS,
  BUSINESS_COUNTRY_NAMES,
  isKnownBusinessCountry,
} from '../business-catalog';
import { BusinessSubscriptionService } from '../subscription/business-subscription.service';
import type { OfferDraftDto } from './dto/offer-draft.dto';
import {
  draftMessages,
  problems,
  problemsReminder,
  JSON_REMINDER,
  parseDraft,
  type OfferBrief,
  type OfferDraft,
} from './offer-writer';

/** Longest wait for one answer before the next model gets its turn. */
// A full offer (six sections, up to 2 200 characters) takes longer to write.
const LLM_TIMEOUT_MS = 60_000;

/**
 * « Rédiger avec l'IA »: writes an offer from a few words, within the plan's
 * « offres rédigées par l'IA ». A draft that could not be written is given
 * back: it does not count.
 */
@Injectable()
export class OfferWriterService {
  private readonly logger = new Logger(OfferWriterService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
    private readonly subscriptions: BusinessSubscriptionService,
    private readonly geo: GeoService,
  ) {}

  async draft(profileId: string, dto: OfferDraftDto) {
    const businessId = await this.subscriptions.businessOf(profileId);
    if (!businessId) {
      throw new ForbiddenException('Espace réservé aux comptes entreprise.');
    }
    const [business, trades] = await Promise.all([
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: {
          name: true,
          category: true,
          country_code: true,
          description: true,
        },
      }),
      this.prisma.jobCategory.findMany({
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
    ]);
    const { subscriptionId } =
      await this.subscriptions.consumeOfferDraft(businessId);

    const names = trades.map((t) => t.name);
    const input: OfferBrief = {
      brief: dto.brief.trim(),
      title: dto.title?.trim() || null,
      employmentType: dto.employmentType ?? null,
      city: dto.city?.trim() || null,
      isRemote: dto.isRemote ?? false,
      quantity: dto.quantity ?? null,
      businessName: business?.name ?? '',
      countryName: isKnownBusinessCountry(business?.country_code)
        ? BUSINESS_COUNTRY_NAMES[
            business.country_code.toUpperCase() as keyof typeof BUSINESS_COUNTRY_NAMES
          ]
        : null,
      businessCategory: business
        ? BUSINESS_CATEGORY_LABELS[business.category]
        : null,
      businessDescription: business?.description?.trim() || null,
    };
    const messages = draftMessages(input, names);

    let draft: OfferDraft | null = null;
    try {
      const options = {
        tier: 'writing' as const,
        timeoutMs: LLM_TIMEOUT_MS,
        correlationId: `offer-draft:${businessId}`,
      };
      const ask = async (more: BaseMessage[] = []) =>
        text(
          (await this.llm.invoke([...messages, ...more], options)).output
            .content,
        );
      const first = await ask();
      draft = parseDraft(first, names, input);
      const missing = draft ? problems(draft, input.brief) : [];
      if (!draft || missing.length > 0) {
        // Once more: the answer could not be read, forgot what was asked, or says too little.
        const again = await ask([
          new AIMessage(first),
          new HumanMessage(draft ? problemsReminder(missing) : JSON_REMINDER),
        ]).catch((err: unknown) => {
          // A draft with a gap is better than none.
          if (draft) return '';
          throw err;
        });
        const second = parseDraft(again, names, input);
        if (!draft) {
          draft = second;
          if (!draft) {
            this.logger.warn(
              `Offer draft unreadable for business ${businessId}: ${answerSnippet(again)}`,
            );
          }
        } else if (
          second &&
          problems(second, input.brief).length < missing.length
        ) {
          draft = second;
        }
      }
    } catch (err) {
      this.logger.warn(
        `Offer draft failed for business ${businessId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!draft) {
      await this.subscriptions.releaseOfferDraft(subscriptionId);
      throw new ServiceUnavailableException(
        'La rédaction n’a pas abouti. Réessayez dans un instant : elle n’est pas décomptée.',
      );
    }

    const e = await this.subscriptions.entitlements(businessId);
    const place = draft.place;
    return {
      ...draft,
      // As the form's own lists have it; without a code, the business picks.
      place: place && {
        remote: place.remote,
        ...(place.city
          ? this.geo.findPlace(place.city, {
              country: place.country,
              text: dto.brief,
              near: business?.country_code ?? null,
            })
          : { city: null, countryCode: null }),
      },
      categoryId: trades.find((t) => t.name === draft.categoryName)?.id ?? null,
      remaining: e.offerDraftsRemaining,
    };
  }
}

function text(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part: unknown) =>
        typeof part === 'string'
          ? part
          : part &&
              typeof part === 'object' &&
              'text' in part &&
              typeof part.text === 'string'
            ? part.text
            : '',
      )
      .join('');
  }
  return '';
}
