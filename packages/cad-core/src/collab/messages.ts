import type { DocumentSnapshot } from '../document/CadDocument';
import type { DocOp } from '../document/ops';
import type { Handle } from '../entities/types';
import type { Vec2 } from '../math/vec';

/**
 * Live-collaboration wire messages. The runtime schemas (Zod) live in
 * @opencad/protocol and are checked against these types there.
 *
 * Sequencing: the server orders every accepted batch with a global `seq`.
 * Each client tags its batches with a stable `clientId` and an increasing
 * `clientSeq`, so a batch that was applied but whose ACK was lost in a
 * disconnect is recognised (not applied twice) after reconnecting.
 */
export type Role = 'owner' | 'editor' | 'viewer';

export interface PeerInfo { sessionId: string; userId: string; displayName: string; role: Role; color: string }
export interface HandleBlock { start: number; end: number }

export type ClientMessage =
  | { type: 'HELLO'; projectId: string; clientId: string; lastSeq: number; wantHandles: boolean }
  | { type: 'OPS'; clientSeq: number; baseSeq: number; ops: DocOp[] }
  | { type: 'HANDLES' }
  | { type: 'LOCK_ACQUIRE'; handles: Handle[] }
  | { type: 'LOCK_RELEASE'; handles: Handle[] }
  | { type: 'PRESENCE'; cursor: Vec2 | null; selection: Handle[]; command: string | null }
  | { type: 'PING'; t: number };

export type ServerMessage =
  | { type: 'WELCOME'; sessionId: string; userId: string; role: Role; headSeq: number; lastClientSeq: number; handles: HandleBlock | null; peers: PeerInfo[] }
  | { type: 'OPS'; seq: number; sessionId: string; clientId: string; clientSeq: number; ops: DocOp[] }
  | { type: 'ACK'; clientSeq: number; seq: number }
  | { type: 'REJECT'; clientSeq: number; code: string; reason: string }
  | { type: 'SNAPSHOT'; seq: number; snapshot: DocumentSnapshot }
  | { type: 'HANDLES'; start: number; end: number }
  | { type: 'LOCKS'; held: Record<Handle, string> }
  | { type: 'PEERS'; peers: PeerInfo[] }
  | { type: 'PRESENCE'; sessionId: string; cursor: Vec2 | null; selection: Handle[]; command: string | null }
  | { type: 'PONG'; t: number }
  | { type: 'ERROR'; code: string; message: string };

/** Size of a leased handle block. A refill is requested when half of it is used. */
export const HANDLE_BLOCK_SIZE = 0x100000;
/** Largest op batch in one OPS message; bigger local batches are split. */
export const MAX_OPS_PER_MESSAGE = 2000;
