import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { AdminAuthGuard } from '../auth/guards/admin-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { canonicalPhone } from '../person/person';
import { InboundIngestService } from '../whatsapp/webhooks/inbound-ingest.service';
import {
  WhatsappSimulatorStore,
  type SimEntry,
} from '../whatsapp/simulator/simulator.store';
import { whatsappSimulatorEnabled } from '../whatsapp/simulator/simulator-flag';
import { SimulatorMessageDto } from './dto/simulator-message.dto';

type SimAccount = {
  id: string;
  name: string;
  profileType: 'WORKER' | 'EMPLOYER';
  isBusiness: boolean;
  /** The account the bot speaks for on this number. */
  active: boolean;
};

/**
 * Settings › WhatsApp simulator (develop only): the conversations the
 * platform would have sent on WhatsApp, captured, and a way to write « as »
 * a number into the real inbound pipeline — sign-in, the bot, VoVa, without
 * a phone. Off (404, except `status`) unless `whatsappSimulatorEnabled()`.
 */
@ApiTags('Admin — WhatsApp simulator')
@Controller('admin/whatsapp-simulator')
@UseGuards(AdminAuthGuard, RolesGuard)
export class WhatsappSimulatorController {
  constructor(
    private readonly store: WhatsappSimulatorStore,
    private readonly ingest: InboundIngestService,
    private readonly prisma: PrismaService,
  ) {}

  /** Whether the admin shows the section: always answered. */
  @Get('status')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Whether the WhatsApp simulator is on' })
  status(): { enabled: boolean } {
    return { enabled: whatsappSimulatorEnabled() };
  }

  @Get('numbers')
  @Roles(UserRole.ADMIN)
  async numbers(): Promise<{
    items: { phone: string; lastActivityAt: string; accounts: SimAccount[] }[];
  }> {
    this.assertEnabled();
    const numbers = await this.store.numbers();
    const people = await this.prisma.person.findMany({
      where: { phone: { in: numbers.map((n) => n.phone) } },
      select: {
        phone: true,
        active_profile_id: true,
        profiles: {
          where: { deleted_at: null },
          orderBy: { created_at: 'asc' },
          select: {
            id: true,
            first_name: true,
            last_name: true,
            profile_type: true,
            is_business: true,
          },
        },
      },
    });
    const byPhone = new Map(people.map((p) => [p.phone, p]));
    return {
      items: numbers.map((n) => {
        const person = byPhone.get(n.phone);
        const profiles = person?.profiles ?? [];
        // The one last switched to, else the first created (as the bot does).
        const activeId =
          profiles.find((p) => p.id === person?.active_profile_id)?.id ??
          profiles[0]?.id;
        return {
          ...n,
          accounts: profiles.map((p) => ({
            id: p.id,
            name: `${p.first_name} ${p.last_name}`.trim(),
            profileType: p.profile_type,
            isBusiness: p.is_business,
            active: p.id === activeId,
          })),
        };
      }),
    };
  }

  @Get('numbers/:phone/messages')
  @Roles(UserRole.ADMIN)
  async messages(
    @Param('phone') phone: string,
  ): Promise<{ items: SimEntry[] }> {
    this.assertEnabled();
    return { items: await this.store.messages(canonicalPhone(phone)) };
  }

  /**
   * A message from the number, into the same pipeline as Meta's webhook:
   * rate limit, inbound queue, bot or VoVa. The replies are captured by the
   * simulator provider and appear in `messages` a moment later.
   */
  @Post('messages')
  @Roles(UserRole.ADMIN)
  async send(@Body() dto: SimulatorMessageDto): Promise<{ ok: true }> {
    this.assertEnabled();
    const phone = canonicalPhone(dto.phone);
    await this.store.record(phone, {
      direction: 'in',
      kind: 'text',
      text: dto.text,
    });
    await this.ingest.ingest([
      {
        kind: 'message',
        from: phone,
        providerMessageId: `sim-in-${randomUUID()}`,
        timestamp: new Date(),
        content: { type: 'text', text: dto.text },
        provider: 'sim',
      },
    ]);
    return { ok: true };
  }

  @Delete('numbers/:phone')
  @Roles(UserRole.ADMIN)
  @HttpCode(204)
  async clear(@Param('phone') phone: string): Promise<void> {
    this.assertEnabled();
    await this.store.clear(canonicalPhone(phone));
  }

  private assertEnabled(): void {
    if (!whatsappSimulatorEnabled()) throw new NotFoundException();
  }
}
