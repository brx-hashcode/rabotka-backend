import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import Redis from 'ioredis';
import { REDIS_CONNECTION } from '../../common/services/redis/redis.constants';
import { memberRoom, socketProfile } from '../auth/socket-session';
import { Logger, Inject, OnModuleDestroy } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Server, Socket } from 'socket.io';
import type { JwtPayload } from '../auth/guards/jwt-auth.guard';
import type { ProfileNotificationDto } from './profile-notification.service';
import { socketCorsOrigin } from '../../common/utils/allowed-origins';
import {
  SESSION_ENDED,
  type SessionEndedEvent,
} from '../../common/events/session-ended.events';
import { OnEvent } from '@nestjs/event-emitter';
import {
  CV_SCREENING_PROGRESS,
  type CvScreeningProgress,
} from '../business/cv-screening/cv-screening.events';
import {
  INTERVIEW_TRANSCRIPT_LINES,
  type InterviewTranscriptLines,
} from '../business/interview/interview-transcript.events';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { PresenceService } from '../../common/services/presence/presence.service';

/** How often this instance pushes out the TTL of its on-screen sockets. */
const SCREEN_REFRESH_MS = 45_000;

/**
 * Pushes a new notification to the recipient's open tabs, so the bell updates
 * without waiting for the poll.
 *
 * Same contract as `JobEventsGateway`: the room comes from the handshake JWT,
 * never from the client, and the socket is only an optimisation — a client that
 * never connects still sees the notification on its next fetch.
 */
@WebSocketGateway({
  namespace: '/notifications',
  cors: {
    origin: socketCorsOrigin,
    credentials: true,
  },
})
export class ProfileNotificationsGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  private readonly logger = new Logger(ProfileNotificationsGateway.name);

  /** Socket id → profile id, for the sockets this instance holds. */
  private readonly local = new Map<string, string>();
  /** The ones whose tab is on screen right now. */
  private readonly onScreen = new Set<string>();
  private refreshTimer?: ReturnType<typeof setInterval>;

  @WebSocketServer()
  server?: Server;

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    @Inject(REDIS_CONNECTION) private readonly redis: Redis,
    private readonly prisma: PrismaService,
    private readonly presence: PresenceService,
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    const profileId = await this.resolveProfileId(client);

    if (!profileId) {
      this.logger.debug(`Notifications client ${client.id} rejected`);
      client.disconnect(true);
      return;
    }

    void client.join(`profile:${profileId}`);
    this.local.set(client.id, profileId);
    // The app says in the handshake whether its tab is showing, then sends
    // `visibility` each time that changes. Anything but `true` is "hidden": an
    // app that never says (the business space) is never on screen.
    const auth = client.handshake.auth as { visible?: unknown } | undefined;
    if (auth?.visible === true) this.setScreen(client.id, profileId, true);
  }

  handleDisconnect(client: Socket): void {
    const profileId = this.local.get(client.id);
    if (!profileId) return;
    this.local.delete(client.id);
    if (this.onScreen.has(client.id)) {
      this.setScreen(client.id, profileId, false);
    }
  }

  onModuleDestroy(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
  }

  /**
   * The tab was shown or hidden. Only for a socket this instance accepted, and
   * only a real boolean: the room and the profile come from the handshake,
   * never from what the client sends here.
   */
  @SubscribeMessage('visibility')
  onVisibility(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ): void {
    const visible = (body as { visible?: unknown } | null)?.visible;
    if (typeof visible !== 'boolean') return;
    const profileId = this.local.get(client.id);
    if (!profileId) return;
    if (visible === this.onScreen.has(client.id)) return;
    this.setScreen(client.id, profileId, visible);
  }

  private setScreen(
    socketId: string,
    profileId: string,
    visible: boolean,
  ): void {
    if (visible) {
      this.onScreen.add(socketId);
      this.startRefresh();
    } else {
      this.onScreen.delete(socketId);
    }
    void this.presence.screen(profileId, socketId, visible);
  }

  /**
   * Started on the first on-screen socket and never stopped, as in
   * `ProfileChatGateway`: a timer created at boot would run in the queue
   * worker and in every spec that builds this class.
   */
  private startRefresh(): void {
    if (this.refreshTimer) return;
    this.refreshTimer = setInterval(() => {
      const ids = new Set<string>();
      for (const socketId of this.onScreen) {
        const profileId = this.local.get(socketId);
        if (profileId) ids.add(profileId);
      }
      void this.presence.refreshScreen([...ids]);
    }, SCREEN_REFRESH_MS);
    this.refreshTimer.unref?.();
  }

  emitNew(profileId: string, notification: ProfileNotificationDto): void {
    // No server outside the HTTP app (the queue worker, specs).
    this.server
      ?.to(`profile:${profileId}`)
      .emit('notification:new', notification);
  }

  /** A business's CV screening moved on: its open pages refresh the ranking. */
  @OnEvent(CV_SCREENING_PROGRESS)
  emitCvProgress(event: CvScreeningProgress): void {
    this.server
      ?.to(`profile:${event.profileId}`)
      .emit('cv-screening:progress', {
        screeningId: event.screeningId,
        done: event.done,
        total: event.total,
      });
  }

  /** New sentences in an interview's transcription: its open « Compte rendu » shows them. */
  @OnEvent(INTERVIEW_TRANSCRIPT_LINES)
  emitTranscriptLines(event: InterviewTranscriptLines): void {
    this.server
      ?.to(`profile:${event.profileId}`)
      .emit('interview:transcript', { interviewId: event.interviewId });
  }

  private async resolveProfileId(client: Socket): Promise<string | null> {
    const token = this.extractToken(client);
    if (!token) return null;

    try {
      const payload = this.jwtService.verify<JwtPayload>(token, {
        secret: this.configService.get<string>('JWT_SECRET'),
      });

      // The same questions as the HTTP guards: see socket-session.ts.
      const profileId = await socketProfile(this.redis, this.prisma, payload);
      if (profileId && payload.mid) void client.join(memberRoom(payload.mid));
      return profileId;
    } catch {
      return null;
    }
  }

  private extractToken(client: Socket): string | undefined {
    const authToken = client.handshake.auth?.token;
    if (typeof authToken === 'string' && authToken.length > 0) {
      return authToken;
    }

    // The business space's server proxies the long-polling transport and
    // turns its own httpOnly session cookie into this header, as it does for
    // the HTTP API: its pages never hold the token.
    const authHeader = client.handshake.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      return authHeader.substring(7) || undefined;
    }

    const cookieName = this.configService.get<string>('AUTH_COOKIE_NAME');
    const cookieHeader = client.handshake.headers.cookie;
    if (!cookieName || !cookieHeader) return undefined;

    for (const part of cookieHeader.split(';')) {
      const [name, ...rest] = part.trim().split('=');
      if (name === cookieName) {
        return decodeURIComponent(rest.join('='));
      }
    }

    return undefined;
  }
  /** Disconnects the sockets of a session that just ended (#864). */
  @OnEvent(SESSION_ENDED)
  evictEndedSession(event: SessionEndedEvent): void {
    if (event.kind === 'member') {
      // A removed team member: only their sockets, not the holder's.
      this.server?.in(memberRoom(event.id)).disconnectSockets(true);
      return;
    }
    if (event.kind !== 'profile') return;
    this.server?.in(`profile:${event.id}`).disconnectSockets(true);
  }
}
