import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { ClientMessageSchema } from '@opencad/protocol';
import type { ServerMessage } from '@opencad/cad-core';
import { z } from 'zod';
import type { Role } from '../db/repo';
import type { Deps } from '../deps';
import { forbidden, HttpError, parse } from '../http';
import type { LiveHub } from '../live/hub';
import { colorFor, type Room, type Session } from '../live/room';

const Id = z.object({ id: z.string().uuid() });
const TICKET_TTL_SEC = 30;
/** A slow reader whose socket buffers this much gets disconnected (it will reconnect and catch up). */
const MAX_BUFFERED = 16 * 1024 * 1024;
const HEARTBEAT_MS = 30_000;

interface Ticket { userId: string; projectId: string; role: Role; displayName: string }

/**
 * Live collaboration over WebSocket.
 *
 * Browsers cannot put an Authorization header on a WebSocket, and access
 * tokens must never go in URLs (they end up in logs). So the client first
 * asks for a one-time ticket with its normal bearer token, then opens
 * /v1/projects/:id/live?ticket=… within 30 s. The upgrade also checks Origin
 * (cross-site WebSocket hijacking).
 */
export const liveRoutes = async (app: FastifyInstance, deps: Deps, hub: LiveHub, access: (req: import('fastify').FastifyRequest, id: string, min: Role) => Promise<{ user: { id: string }; role: Role }>) => {
  const { cache, repo, config } = deps;
  const allowedOrigins = new Set([config.WEB_ORIGIN, new URL(config.API_PUBLIC_URL).origin]);

  app.post('/v1/projects/:id/live-ticket', async (req) => {
    const { id } = parse(Id, req.params, 'project id');
    const { user, role } = await access(req, id, 'viewer');
    const u = await repo.userById(user.id);
    const ticket = randomBytes(24).toString('base64url');
    await cache.set(`live:${ticket}`, { userId: user.id, projectId: id, role, displayName: u?.display_name ?? 'Someone' } satisfies Ticket, TICKET_TTL_SEC);
    return { ticket, expiresIn: TICKET_TTL_SEC, url: `/v1/projects/${id}/live?ticket=${ticket}` };
  });

  app.get('/v1/projects/:id/live', {
    websocket: true,
    preValidation: async (req) => {
      const { id } = parse(Id, req.params, 'project id');
      const origin = req.headers.origin;
      if (origin && !allowedOrigins.has(origin)) throw forbidden('Cross-origin WebSocket refused');
      if (req.headers.upgrade?.toLowerCase() !== 'websocket') throw new HttpError(426, 'UPGRADE_REQUIRED', 'This endpoint speaks WebSocket');
      const { ticket } = parse(z.object({ ticket: z.string().min(16).max(64) }), req.query, 'ticket');
      const t = await cache.get<Ticket>(`live:${ticket}`);
      await cache.del(`live:${ticket}`); // single use
      if (!t || t.projectId !== id) throw new HttpError(401, 'TICKET_INVALID', 'The live-session ticket is invalid or expired');
      (req as { liveTicket?: Ticket }).liveTicket = t;
    },
  }, (socket, req) => {
    const t = (req as { liveTicket?: Ticket }).liveTicket!;
    const projectId = t.projectId;
    let room: Room | null = null;
    let bad = 0;
    let alive = true;

    const session: Session = {
      id: randomUUID().replace(/-/g, '').slice(0, 16),
      userId: t.userId, displayName: t.displayName, role: t.role, color: colorFor(t.userId), clientId: null,
      presenceBudget: { second: 0, used: 0 },
      send(msg: ServerMessage) {
        if (socket.readyState !== socket.OPEN) return;
        if (socket.bufferedAmount > MAX_BUFFERED) { socket.close(1013, 'Connection too slow; reconnecting'); return; }
        socket.send(JSON.stringify(msg));
      },
      close(code, reason) { if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) socket.close(code, reason); },
    };
    const fail = (code: string, message: string) => session.send({ type: 'ERROR', code, message });

    const beat = setInterval(() => {
      if (!alive) { socket.terminate(); return; }
      alive = false;
      socket.ping();
    }, HEARTBEAT_MS);
    socket.on('pong', () => { alive = true; });

    /** Join, retrying if the room we found was being unloaded at that moment. */
    const join = async (hello: Extract<import('@opencad/cad-core').ClientMessage, { type: 'HELLO' }>) => {
      for (let i = 0; i < 3; i++) {
        const r = await hub.room(projectId);
        const joined = await r.run(async () => {
          if (r.closed) return false;
          await r.hello(session, hello);
          return true;
        });
        if (joined) { room = r; return; }
      }
      throw new Error('could not join the live room');
    };

    let queue: Promise<void> = Promise.resolve();
    socket.on('message', (data, isBinary) => {
      alive = true;
      queue = queue.then(async () => {
        if (isBinary) { fail('BAD_MESSAGE', 'Binary frames are not supported'); return; }
        let parsed: unknown;
        try { parsed = JSON.parse(data.toString()); } catch { parsed = undefined; }
        const r = ClientMessageSchema.safeParse(parsed);
        if (!r.success) {
          fail('BAD_MESSAGE', r.error.issues[0]?.message ?? 'Malformed message');
          if (++bad > 20) socket.close(1008, 'Too many malformed messages');
          return;
        }
        const m = r.data as import('@opencad/cad-core').ClientMessage;
        if (m.type === 'PING') { session.send({ type: 'PONG', t: m.t }); return; }
        if (!room) {
          if (m.type !== 'HELLO') { fail('HELLO_FIRST', 'Send HELLO first'); return; }
          if (m.projectId !== projectId) { socket.close(1008, 'HELLO is for a different drawing'); return; }
          await join(m);
          return;
        }
        const rm = room;
        switch (m.type) {
          case 'HELLO': fail('ALREADY_JOINED', 'HELLO was already sent'); break;
          case 'OPS': await rm.run(() => rm.ops(session, m)); break;
          case 'HANDLES': await rm.run(() => rm.handles(session)); break;
          case 'LOCK_ACQUIRE': if (session.role !== 'viewer') await rm.run(() => rm.lock(session, m.handles)); break;
          case 'LOCK_RELEASE': await rm.run(() => rm.unlock(session, m.handles)); break;
          case 'PRESENCE': rm.presence(session, m); break;
        }
      }).catch((err) => {
        req.log.error({ err, projectId }, 'live message failed');
        fail('INTERNAL', 'Something went wrong on our side');
      });
    });

    socket.on('close', () => {
      clearInterval(beat);
      void queue.then(async () => {
        const r = room;
        if (!r) return;
        await r.run(() => r.leave(session));
        if (r.empty) await hub.release(r);
      }).catch((err) => req.log.error({ err, projectId }, 'live room release failed'));
    });
  });
};
