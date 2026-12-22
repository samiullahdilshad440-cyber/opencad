import { z } from 'zod';
import { DocOpSchema, HandleSchema, Vec2Schema } from './entities';

/**
 * Real-time collaboration protocol (Phase 6). Operation-log sync:
 *  - client applies ops optimistically, sends them with a client sequence number,
 *  - server assigns a global `seq`, rebroadcasts, and the client reconciles.
 */
export const Uuid = z.string().uuid();

export const ClientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('HELLO'), projectId: Uuid, lastSeq: z.number().int().min(0) }),
  z.object({ type: z.literal('OPS'), clientSeq: z.number().int().min(0), baseSeq: z.number().int().min(0), ops: z.array(DocOpSchema).min(1).max(5_000) }),
  z.object({ type: z.literal('LOCK_ACQUIRE'), handles: z.array(HandleSchema).max(10_000) }),
  z.object({ type: z.literal('LOCK_RELEASE'), handles: z.array(HandleSchema).max(10_000) }),
  z.object({ type: z.literal('PRESENCE'), cursor: Vec2Schema.nullable(), selection: z.array(HandleSchema).max(1_000), command: z.string().max(32).nullable() }),
  z.object({ type: z.literal('PING'), t: z.number() }),
]);

export const ServerMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('WELCOME'), sessionId: z.string(), headSeq: z.number().int(), role: z.enum(['owner', 'editor', 'viewer']) }),
  z.object({ type: z.literal('OPS'), seq: z.number().int(), authorId: Uuid, clientSeq: z.number().int().optional(), ops: z.array(DocOpSchema) }),
  z.object({ type: z.literal('ACK'), clientSeq: z.number().int(), seq: z.number().int() }),
  z.object({ type: z.literal('REJECT'), clientSeq: z.number().int(), reason: z.string() }),
  z.object({ type: z.literal('LOCKS'), held: z.record(HandleSchema, Uuid) }),
  z.object({ type: z.literal('PRESENCE'), userId: Uuid, displayName: z.string(), cursor: Vec2Schema.nullable(), selection: z.array(HandleSchema), command: z.string().nullable() }),
  z.object({ type: z.literal('PONG'), t: z.number() }),
  z.object({ type: z.literal('ERROR'), code: z.string(), message: z.string() }),
]);

export type ClientMessage = z.infer<typeof ClientMessageSchema>;
export type ServerMessage = z.infer<typeof ServerMessageSchema>;
