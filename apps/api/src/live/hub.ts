import type { Deps } from '../deps';
import { Room, type RoomOptions } from './room';

/**
 * All live rooms on this API instance. Rooms load on first join and are
 * checkpointed and dropped when the last person leaves.
 */
export class LiveHub {
  private rooms = new Map<string, Room>();
  private loading = new Map<string, Promise<Room>>();
  private stopping = false;

  constructor(private readonly deps: Deps, readonly opts: RoomOptions) {}

  /** A live room exists here for this project (REST saves are refused while it does). */
  isLive(projectId: string): boolean { return this.rooms.has(projectId) || this.loading.has(projectId); }
  get roomCount() { return this.rooms.size; }
  get sessionCount() { let n = 0; for (const r of this.rooms.values()) n += r.sessions.size; return n; }

  async room(projectId: string): Promise<Room> {
    if (this.stopping) throw new Error('server is shutting down');
    const open = this.rooms.get(projectId);
    if (open && !open.closed) return open;
    let p = this.loading.get(projectId);
    if (!p) {
      p = Room.load(this.deps, projectId, this.opts).then((r) => { this.rooms.set(projectId, r); return r; }).finally(() => this.loading.delete(projectId));
      this.loading.set(projectId, p);
    }
    return p;
  }

  /** Save the live room (if any) as a revision now, optionally labelled. Returns false when the drawing isn't live here. */
  async flush(projectId: string, label?: string): Promise<boolean> {
    const r = this.rooms.get(projectId);
    if (!r || r.closed) return false;
    await r.run(() => r.checkpoint(label));
    return true;
  }

  /** Called after someone leaves: save and unload an empty room. */
  async release(room: Room) {
    await room.run(async () => {
      if (!room.empty || room.closed) return;
      try { await room.checkpoint(); } finally {
        if (room.empty) { room.closed = true; if (this.rooms.get(room.projectId) === room) this.rooms.delete(room.projectId); }
      }
    });
  }

  /** Membership changed: disconnect that user's sessions so they rejoin with their new role (or not at all). */
  kick(projectId: string, userId: string, code = 4403, reason = 'Your access to this drawing changed') {
    const r = this.rooms.get(projectId);
    if (r) void r.run(() => { r.kick(userId, code, reason); }).then(() => { if (r.empty) return this.release(r); });
  }

  /** The project was deleted. */
  async drop(projectId: string) {
    const r = this.rooms.get(projectId);
    if (!r) return;
    r.closed = true;
    this.rooms.delete(projectId);
    for (const s of [...r.sessions.values()]) { r.sessions.delete(s.id); s.close(4404, 'This drawing was deleted'); }
  }

  /** On boot: fold live ops left behind by a crash into revisions, so REST readers see them. */
  async recover(log: { warn(o: object, m: string): void }) {
    for (const id of await this.deps.repo.projectsWithUnsavedLiveOps()) {
      try {
        const r = await this.room(id);
        await this.release(r);
      } catch (err) { log.warn({ err, projectId: id }, 'could not recover live ops'); }
    }
  }

  async shutdown() {
    this.stopping = true;
    await Promise.allSettled([...this.loading.values()]);
    await Promise.allSettled([...this.rooms.values()].map((r) => r.shutdown()));
    this.rooms.clear();
  }
}
