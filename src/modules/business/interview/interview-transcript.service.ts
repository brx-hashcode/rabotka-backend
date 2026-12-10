import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InterviewMode, InterviewStatus } from '@prisma/client';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { BusinessSubscriptionService } from '../subscription/business-subscription.service';
import { frWhen } from './interview-emails';
import { hashToken } from './interview.service';
import { visioUrls } from './interview-visio.service';
import { businessPersonName } from './interview-people';
import { assertVideoPlan } from './interview-plan';
import {
  INTERVIEW_TRANSCRIPT_LINES,
  type InterviewTranscriptLines,
} from './interview-transcript.events';

/** A sentence, as one recognition result: never a speech. */
export const MAX_LINE_CHARS = 500;
/** Lines sent at once: the browser sends every few seconds. */
export const MAX_LINES_PER_POST = 20;
/** About three hours of conversation: past it, the call is not an interview. */
export const MAX_LINES_PER_INTERVIEW = 4000;
/** What the report reads of the transcript. */
export const MAX_TRANSCRIPT_CHARS = 20_000;

const ROOM = /^Rabotka-[A-Za-z0-9]{6,32}$/;
const EARLY_MS = 24 * 60 * 60 * 1000;
const LATE_MS = 2 * 60 * 60 * 1000;

export type TranscriptRole = 'HOST' | 'CANDIDATE' | 'GUEST';
export type TranscriptConsent = 'ACCEPTED' | 'DECLINED';
export type LineInput = { text: string; at?: string };
/**
 * A sentence of the call's captions (our Jitsi transcribes everyone on the
 * server), relayed by the business's call page: who said it, and whether it
 * was the business itself.
 */
export type CallLineInput = LineInput & { speaker?: string; self?: boolean };

type Actor = { profileId: string; memberId?: string };

export type TranscriptView = {
  transcribe: boolean;
  consent: TranscriptConsent | null;
  lines: { at: string; speaker: string; role: TranscriptRole; text: string }[];
};

/**
 * The interview's transcript, the « Compte rendu » is written from.
 *
 * In a Rabotka visio our Jitsi transcribes the call on the server (the
 * « Sous-titres » everyone sees), and the business's call page relays each
 * finished sentence here (`addCallLines`). Nothing of the sound is kept.
 *
 * The older flow, each browser transcribing its own voice after the
 * candidate's consent (`setTranscribe`, `addHostLines`, `addGuestLines`), is
 * kept for pages still open on it.
 */
@Injectable()
export class InterviewTranscriptService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptions: BusinessSubscriptionService,
    private readonly events: EventEmitter2,
  ) {}

  // ── The business ─────────────────────────────────────────────────────

  async get(actor: Actor, interviewId: string): Promise<TranscriptView> {
    const interview = await this.owned(actor, interviewId);
    const lines = await this.prisma.interviewTranscriptLine.findMany({
      where: { interview_id: interview.id },
      orderBy: { spoken_at: 'asc' },
      take: MAX_LINES_PER_INTERVIEW,
    });
    return {
      transcribe: interview.transcribe,
      consent: consentOf(interview.transcript_consent),
      lines: lines.map((l) => ({
        at: l.spoken_at.toISOString(),
        speaker: l.speaker,
        role: l.role as TranscriptRole,
        text: l.text,
      })),
    };
  }

  /** Switched on or off by the business, before or during the call. */
  async setTranscribe(actor: Actor, interviewId: string, on: boolean) {
    const interview = await this.owned(actor, interviewId);
    if (on) await assertVideoPlan(this.subscriptions, interview.business_id);
    if (on && !isRabotkaVisio(interview)) {
      throw new BadRequestException(
        'La transcription se fait dans une visio Rabotka : créez un lien de visio pour cet entretien.',
      );
    }
    await this.prisma.interview.update({
      where: { id: interview.id },
      data: { transcribe: on },
    });
    return this.get(actor, interviewId);
  }

  /** The organiser's own sentences, from the business call page. */
  async addHostLines(actor: Actor, interviewId: string, lines: LineInput[]) {
    const interview = await this.owned(actor, interviewId);
    this.open(interview);
    const who = await businessPersonName(
      this.prisma,
      interview.business_id,
      actor.memberId,
      interview.business.name,
    );
    return this.store(interview, who.name, 'HOST', lines);
  }

  /**
   * The call's captions, relayed by the business's call page: the business's
   * own sentences (`self`) under its member's name, the candidate's under
   * theirs, anyone else's as a guest. Available with the plan's « Visio dans
   * Rabotka », in a Rabotka visio, around the interview's time.
   */
  async addCallLines(
    actor: Actor,
    interviewId: string,
    lines: CallLineInput[],
  ) {
    const interview = await this.owned(actor, interviewId);
    await assertVideoPlan(this.subscriptions, interview.business_id);
    if (!isRabotkaVisio(interview)) {
      throw new BadRequestException(
        'La transcription se fait dans une visio Rabotka.',
      );
    }
    this.during(interview);
    // Marks the interview as transcribed: its « Compte rendu » follows live.
    if (!interview.transcribe) {
      await this.prisma.interview.update({
        where: { id: interview.id },
        data: { transcribe: true },
      });
    }
    const host = await businessPersonName(
      this.prisma,
      interview.business_id,
      actor.memberId,
      interview.business.name,
    );
    const candidate = sameName(interview.candidate_name);
    return this.storeRows(
      interview,
      (Array.isArray(lines) ? lines : []).map((l) => {
        if (l?.self) return { ...l, speaker: host.name, role: 'HOST' as const };
        const name =
          String(l?.speaker ?? '')
            .replace(/\s+/g, ' ')
            .trim() || interview.candidate_name;
        return {
          ...l,
          speaker: name,
          role:
            sameName(name) === candidate
              ? ('CANDIDATE' as const)
              : ('GUEST' as const),
        };
      }),
    );
  }

  // ── The guests, by their link ─────────────────────────────────────────

  /** Whether the call is transcribed: the guest page asks while in the call. */
  async status(room: string) {
    const interview = await this.byRoom(room);
    return {
      transcribe: interview.transcribe,
      consent: consentOf(interview.transcript_consent),
    };
  }

  /**
   * The candidate's answer, from their call page. An invited person answers
   * for themselves on their page only: nothing to keep for them.
   */
  async answer(room: string, accepted: boolean, guestToken?: string) {
    const interview = await this.byRoom(room);
    if (!guestToken) {
      await this.prisma.interview.update({
        where: { id: interview.id },
        data: { transcript_consent: accepted ? 'ACCEPTED' : 'DECLINED' },
      });
    }
    return { transcribe: interview.transcribe, accepted };
  }

  /** The sentences of the candidate, or of an invited person (`guestToken`). */
  async addGuestLines(room: string, lines: LineInput[], guestToken?: string) {
    const interview = await this.byRoom(room);
    this.open(interview);
    if (guestToken) {
      const guest = await this.prisma.interviewGuest.findFirst({
        where: {
          token_hash: hashToken(guestToken),
          interview_id: interview.id,
        },
        select: { name: true },
      });
      if (!guest) throw new NotFoundException('Invitation introuvable.');
      return this.store(interview, guest.name, 'GUEST', lines);
    }
    if (interview.transcript_consent !== 'ACCEPTED') {
      throw new ForbiddenException(
        'Vous n’avez pas accepté la transcription de l’entretien.',
      );
    }
    return this.store(interview, interview.candidate_name, 'CANDIDATE', lines);
  }

  // ── For the « Compte rendu » ──────────────────────────────────────────

  /** The first and last sentence spoken: when the conversation really ran. */
  async span(
    interviewId: string,
  ): Promise<{ first: Date | null; last: Date | null }> {
    const r = await this.prisma.interviewTranscriptLine.aggregate({
      where: { interview_id: interviewId },
      _min: { spoken_at: true },
      _max: { spoken_at: true },
    });
    return { first: r._min.spoken_at ?? null, last: r._max.spoken_at ?? null };
  }

  /** Both sides merged by time, as the report reads them; "" when none. */
  async merged(interviewId: string): Promise<string> {
    const lines = await this.prisma.interviewTranscriptLine.findMany({
      where: { interview_id: interviewId },
      orderBy: { spoken_at: 'asc' },
      take: MAX_LINES_PER_INTERVIEW,
    });
    return mergeTranscript(lines);
  }

  // ── Inside ───────────────────────────────────────────────────────────

  private store(
    interview: { id: string; business_id: string },
    speaker: string,
    role: TranscriptRole,
    input: LineInput[],
  ) {
    return this.storeRows(
      interview,
      (Array.isArray(input) ? input : []).map((l) => ({ ...l, speaker, role })),
    );
  }

  private async storeRows(
    interview: { id: string; business_id: string },
    input: (LineInput & { speaker: string; role: TranscriptRole })[],
  ) {
    const interviewId = interview.id;
    const now = Date.now();
    const rows = input
      .slice(0, MAX_LINES_PER_POST)
      .map((l) => ({
        text: String(l?.text ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, MAX_LINE_CHARS),
        at: spokenAt(l?.at, now),
        speaker: l.speaker,
        role: l.role,
      }))
      .filter((l) => l.text.length > 0);
    if (rows.length === 0) return { added: 0 };
    const count = await this.prisma.interviewTranscriptLine.count({
      where: { interview_id: interviewId },
    });
    const room = Math.max(0, MAX_LINES_PER_INTERVIEW - count);
    if (room === 0) return { added: 0 };
    const kept = rows.slice(0, room);
    await this.prisma.interviewTranscriptLine.createMany({
      data: kept.map((l) => ({
        interview_id: interviewId,
        spoken_at: l.at,
        speaker: l.speaker.slice(0, 80),
        role: l.role,
        text: l.text,
      })),
    });
    await this.announce(interview);
    return { added: kept.length };
  }

  /** The business's open « Compte rendu » picks the new sentences up at once. */
  private async announce(interview: { id: string; business_id: string }) {
    const business = await this.prisma.business.findUnique({
      where: { id: interview.business_id },
      select: { profile_id: true },
    });
    if (!business) return;
    this.events.emit(INTERVIEW_TRANSCRIPT_LINES, {
      profileId: business.profile_id,
      interviewId: interview.id,
    } satisfies InterviewTranscriptLines);
  }

  /** Transcribed only when switched on, and around the interview's time. */
  private open(i: {
    transcribe: boolean;
    ended_at: Date | null;
    status: InterviewStatus;
    starts_at: Date;
    duration_minutes: number;
  }) {
    if (!i.transcribe) {
      throw new BadRequestException(
        'La transcription n’est pas activée pour cet entretien.',
      );
    }
    this.during(i);
  }

  /** Still taking place, and around its time. */
  private during(i: {
    ended_at: Date | null;
    status: InterviewStatus;
    starts_at: Date;
    duration_minutes: number;
  }) {
    if (
      i.status === InterviewStatus.CANCELLED ||
      i.status === InterviewStatus.DECLINED
    ) {
      throw new BadRequestException('Cet entretien n’a plus lieu.');
    }
    if (i.ended_at) {
      throw new BadRequestException('Cet entretien est terminé.');
    }
    const now = Date.now();
    const end = i.starts_at.getTime() + i.duration_minutes * 60_000;
    if (now < i.starts_at.getTime() - EARLY_MS || now > end + LATE_MS) {
      throw new BadRequestException(
        'La transcription se fait pendant l’entretien.',
      );
    }
  }

  private async byRoom(room: string) {
    if (!ROOM.test(room)) throw new NotFoundException('Visio introuvable.');
    const interview = await this.prisma.interview.findFirst({
      where: { location: { in: visioUrls(room) }, mode: InterviewMode.VIDEO },
      orderBy: { starts_at: 'desc' },
    });
    if (!interview) throw new NotFoundException('Visio introuvable.');
    return interview;
  }

  private async owned(actor: Actor, interviewId: string) {
    const businessId = await this.subscriptions.businessOf(actor.profileId);
    if (!businessId)
      throw new ForbiddenException('Espace réservé aux comptes entreprise.');
    const interview = await this.prisma.interview.findFirst({
      where: { id: interviewId, business_id: businessId },
      include: { business: { select: { name: true } } },
    });
    if (!interview) throw new NotFoundException('Entretien introuvable.');
    return interview;
  }
}

function isRabotkaVisio(i: { mode: InterviewMode; location: string | null }) {
  return (
    i.mode === InterviewMode.VIDEO &&
    !!i.location &&
    /\/vi(?:deo|sio)\/Rabotka-[A-Za-z0-9]{6,32}$/.test(i.location)
  );
}

/** Names compared as people write them: case, accents and spaces aside. */
function sameName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function consentOf(v: string | null): TranscriptConsent | null {
  return v === 'ACCEPTED' || v === 'DECLINED' ? v : null;
}

/** The browser's time of the sentence, unless it is far from ours. */
function spokenAt(at: string | undefined, now: number): Date {
  const t = at ? Date.parse(at) : NaN;
  return Number.isFinite(t) && t > now - 5 * 60_000 && t < now + 60_000
    ? new Date(t)
    : new Date(now);
}

/**
 * « [10:03] Antoine Levassor : … », one line per sentence, in the order they
 * were spoken. A speaker's sentences in a row join up to a minute, so the
 * report reads turns, not fragments.
 */
export function mergeTranscript(
  lines: { spoken_at: Date; speaker: string; text: string }[],
): string {
  const turns: { at: Date; speaker: string; text: string }[] = [];
  for (const l of [...lines].sort(
    (a, b) => a.spoken_at.getTime() - b.spoken_at.getTime(),
  )) {
    const last = turns.at(-1);
    if (
      last &&
      last.speaker === l.speaker &&
      l.spoken_at.getTime() - last.at.getTime() < 60_000
    ) {
      last.text = `${last.text} ${l.text}`;
    } else {
      turns.push({ at: l.spoken_at, speaker: l.speaker, text: l.text });
    }
  }
  const out = turns
    .map(
      (t) => `[${frWhen(t.at).split(' à ')[1] ?? ''}] ${t.speaker} : ${t.text}`,
    )
    .join('\n');
  return out.slice(0, MAX_TRANSCRIPT_CHARS);
}
