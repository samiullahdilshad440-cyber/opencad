import type { ClientMessage as CoreClientMessage, ServerMessage as CoreServerMessage } from '@opencad/cad-core';
import { z } from 'zod';
import { DocOpSchema, DocumentSnapshotSchema, HandleSchema, Vec2Schema } from './entities';

/**
 * Real-time collaboration protocol (GET /v1/projects/:id/live, WebSocket).
 * Operation-log sync with a server-assigned global order:
 *  - the client applies its ops at once and sends them tagged with a stable
 *    clientId + increasing clientSeq,
 *  - the server checks them against its copy (per-object optimistic
 *    concurrency), assigns `seq`, ACKs the author and rebroadcasts to others,
 *  - a batch that no longer fits is REJECTed and the author rolls it back.
 * The message types mirror @opencad/cad-core's collab/messages.ts.
 */
export const Uuid = z.string().uuid();
const Id = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);
const Seq = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Role = z.enum(['owner', 'editor', 'viewer']);
const Handles = z.array(HandleSchema).max(10_000);
const PeerSchema = z.object({ sessionId: Id, userId: Uuid, displayName: z.string().max(200), role: Role, color: z.string().regex(/^#[0-9a-f]{6}$/i) });

export const ClientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('HELLO'), projectId: Uuid, clientId: Id, lastSeq: Seq, wantHandles: z.boolean() }),
  z.object({ type: z.literal('OPS'), clientSeq: Seq.min(1), baseSeq: Seq, ops: z.array(DocOpSchema).min(1).max(2_000) }),
  z.object({ type: z.literal('HANDLES') }),
  z.object({ type: z.literal('LOCK_ACQUIRE'), handles: Handles }),
  z.object({ type: z.literal('LOCK_RELEASE'), handles: Handles }),
  z.object({ type: z.literal('PRESENCE'), cursor: Vec2Schema.nullable(), selection: z.array(HandleSchema).max(1_000), command: z.string().max(32).nullable() }),
  z.object({ type: z.literal('PING'), t: z.number() }),
]);

export const ServerMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('WELCOME'), sessionId: Id, userId: Uuid, role: Role, headSeq: Seq, lastClientSeq: Seq,
    handles: z.object({ start: Seq, end: Seq }).nullable(), peers: z.array(PeerSchema),
  }),
  z.object({ type: z.literal('OPS'), seq: Seq, sessionId: Id, clientId: Id, clientSeq: Seq, ops: z.array(DocOpSchema) }),
  z.object({ type: z.literal('ACK'), clientSeq: Seq, seq: Seq }),
  z.object({ type: z.literal('REJECT'), clientSeq: Seq, code: z.string(), reason: z.string() }),
  z.object({ type: z.literal('SNAPSHOT'), seq: Seq, snapshot: DocumentSnapshotSchema }),
  z.object({ type: z.literal('HANDLES'), start: Seq, end: Seq }),
  z.object({ type: z.literal('LOCKS'), held: z.record(HandleSchema, Id) }),
  z.object({ type: z.literal('PEERS'), peers: z.array(PeerSchema) }),
  z.object({ type: z.literal('PRESENCE'), sessionId: Id, cursor: Vec2Schema.nullable(), selection: z.array(HandleSchema), command: z.string().nullable() }),
  z.object({ type: z.literal('PONG'), t: z.number() }),
  z.object({ type: z.literal('ERROR'), code: z.string(), message: z.string() }),
]);

export type ClientMessage = CoreClientMessage;
export type ServerMessage = CoreServerMessage;

// Compile-time check that the schemas and cad-core's message types agree.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _clientTypesMatch: Same<z.infer<typeof ClientMessageSchema>['type'], CoreClientMessage['type']> = true;
const _serverTypesMatch: Same<z.infer<typeof ServerMessageSchema>['type'], CoreServerMessage['type']> = true;
void _clientTypesMatch; void _serverTypesMatch;
