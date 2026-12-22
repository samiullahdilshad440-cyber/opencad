import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { DocumentSnapshotSchema, UnitsSchema } from '@opencad/protocol';
import { decodeSnapshot, encodeSnapshot } from '@opencad/worker';
import { z } from 'zod';
import { ROLE_RANK, type ProjectRow, type Role } from '../db/repo';
import type { Deps } from '../deps';
import type { LiveHub } from '../live/hub';
import { cleanText, forbidden, HttpError, notFound, parse, requireUser } from '../http';

const Id = z.object({ id: z.string().uuid() });
const Name = z.string().max(200).transform(cleanText).pipe(z.string().min(1, 'Name is required'));
const CreateBody = z.object({ name: Name, units: UnitsSchema.default('mm') });
const PatchBody = z.object({ name: Name.optional(), units: UnitsSchema.optional() }).refine((b) => b.name !== undefined || b.units !== undefined, 'Nothing to update');
const SaveBody = z.object({ snapshot: DocumentSnapshotSchema, label: z.string().max(120).transform(cleanText).optional() });
const MemberBody = z.object({ email: z.string().trim().toLowerCase().email(), role: z.enum(['editor', 'viewer']) });

export const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;

export const projectDto = (p: ProjectRow, role: Role) => ({
  id: p.id, name: p.name, units: p.units, ownerId: p.owner_id, role, headRevision: p.head_revision,
  createdAt: p.created_at.toISOString(), updatedAt: p.updated_at.toISOString(),
});

/** Strong ETag for a project's head snapshot. */
const etagFor = (id: string, seq: number) => `"${id}.${seq}"`;
const matches = (header: string | undefined, tag: string) => !!header && header.split(',').some((t) => t.trim().replace(/^W\//, '') === tag || t.trim() === '*');

export const projectRoutes = async (app: FastifyInstance, deps: Deps, hub?: LiveHub) => {
  const { repo, cache, store } = deps;

  /** RBAC: resolves the caller's role (cached) and enforces a minimum. 404 when not a member, so ids don't leak. */
  const access = async (req: FastifyRequest, projectId: string, min: Role) => {
    const user = requireUser(req);
    const key = `role:${projectId}:${user.id}`;
    let role = await cache.get<Role | 'none'>(key);
    if (!role) { role = (await repo.role(projectId, user.id)) ?? 'none'; await cache.set(key, role, 60); }
    if (role === 'none') throw notFound('Project');
    if (ROLE_RANK[role] < ROLE_RANK[min]) throw forbidden(`This needs ${min} access; you are a ${role}`);
    return { user, role };
  };
  const loadProject = async (id: string) => {
    let p = await cache.get<ProjectRow>(`project:${id}`);
    if (p) return { ...p, created_at: new Date(p.created_at), updated_at: new Date(p.updated_at) };
    p = await repo.project(id);
    if (!p) throw notFound('Project');
    await cache.set(`project:${id}`, p, 60);
    return p;
  };
  const invalidate = (id: string) => cache.del(`project:${id}`);

  app.get('/v1/projects', async (req) => {
    const rows = await repo.listProjects(requireUser(req).id);
    return { items: rows.map((r) => projectDto(r, r.role)) };
  });

  app.post('/v1/projects', async (req, reply) => {
    const user = requireUser(req);
    const body = parse(CreateBody, req.body, 'project');
    const p = await repo.createProject(user.id, body.name, body.units);
    await repo.audit(user.id, 'project.create', p.id, { name: p.name }, req.ip);
    return reply.code(201).header('Location', `/v1/projects/${p.id}`).send(projectDto(p, 'owner'));
  });

  app.get('/v1/projects/:id', async (req, reply) => {
    const { id } = parse(Id, req.params, 'project id');
    const { role } = await access(req, id, 'viewer');
    const p = await loadProject(id);
    const tag = `W/"${id}.${p.head_revision}.${p.updated_at.getTime()}"`;
    reply.header('ETag', tag).header('Cache-Control', 'private, no-cache');
    if (req.headers['if-none-match'] === tag) return reply.code(304).send();
    return projectDto(p, role);
  });

  app.patch('/v1/projects/:id', async (req) => {
    const { id } = parse(Id, req.params, 'project id');
    const { user, role } = await access(req, id, 'editor');
    const body = parse(PatchBody, req.body, 'project update');
    const p = await repo.updateProject(id, body);
    if (!p) throw notFound('Project');
    await invalidate(id);
    await repo.audit(user.id, 'project.update', id, body, req.ip);
    return projectDto(p, role);
  });

  app.delete('/v1/projects/:id', async (req, reply) => {
    const { id } = parse(Id, req.params, 'project id');
    const { user } = await access(req, id, 'owner');
    const keys = await repo.deleteProject(id);
    await invalidate(id);
    await hub?.drop(id);
    await Promise.allSettled(keys.map((k) => store.delete(k)));
    await repo.audit(user.id, 'project.delete', id, { objects: keys.length }, req.ip);
    return reply.code(204).send();
  });

  // ── Snapshots (cloud save) ──

  /** X-Live-Seq: the live-collaboration op the snapshot includes; a live client catches up from there. */
  const sendSnapshot = async (req: FastifyRequest, reply: import('fastify').FastifyReply, key: string, tag: string, liveSeq: number) => {
    const gz = await store.get(key);
    if (!gz) throw new HttpError(410, 'GONE', 'Snapshot data is missing');
    reply.header('X-Live-Seq', String(liveSeq)).header('ETag', tag).header('Cache-Control', 'private, no-cache').header('Content-Type', 'application/json; charset=utf-8');
    if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) return reply.header('Content-Encoding', 'gzip').header('Vary', 'Accept-Encoding').send(Buffer.from(gz));
    return reply.send(JSON.stringify(decodeSnapshot(gz)));
  };

  app.get('/v1/projects/:id/snapshot', async (req, reply) => {
    const { id } = parse(Id, req.params, 'project id');
    await access(req, id, 'viewer');
    const p = await loadProject(id);
    if (p.head_revision === 0) throw new HttpError(404, 'EMPTY', 'This project has not been saved yet');
    const tag = etagFor(id, p.head_revision);
    if (matches(req.headers['if-none-match'], tag)) return reply.header('ETag', tag).code(304).send();
    const rev = await repo.revision(id, p.head_revision);
    if (!rev?.snapshot_key) throw new HttpError(410, 'GONE', 'Snapshot data is missing');
    return sendSnapshot(req, reply, rev.snapshot_key, tag, rev.live_seq);
  });

  /**
   * Save = new immutable revision. `If-Match` must carry the ETag of the
   * revision the client last loaded (or `"<id>.0"` for the first save), so
   * two tabs can never silently overwrite each other.
   */
  app.put('/v1/projects/:id/snapshot', { config: { rateLimit: 'autosave' }, bodyLimit: MAX_SNAPSHOT_BYTES }, async (req, reply) => {
    const { id } = parse(Id, req.params, 'project id');
    const { user } = await access(req, id, 'editor');
    const ifMatch = req.headers['if-match'];
    if (!ifMatch) throw new HttpError(428, 'PRECONDITION_REQUIRED', 'Send If-Match with the ETag of the revision you edited');
    const m = /^"([0-9a-f-]{36})\.(\d+)"$/.exec(ifMatch.trim());
    if (!m || m[1] !== id) throw new HttpError(412, 'CONFLICT', 'If-Match does not refer to this project');
    const expected = Number(m[2]);
    const body = parse(SaveBody, req.body, 'drawing');
    const live = await repo.liveState(id);
    if (hub?.isLive(id) || (live && live.live_seq > live.head_live_seq)) {
      throw new HttpError(409, 'LIVE_SESSION', 'This drawing is open for live editing; changes sync through the live session');
    }
    const p = await loadProject(id);
    if (p.head_revision !== expected) {
      return reply.code(412).header('ETag', etagFor(id, p.head_revision)).send({ error: { code: 'CONFLICT', message: 'The drawing was saved elsewhere since you opened it', details: { headRevision: p.head_revision } } });
    }
    const gz = encodeSnapshot(body.snapshot);
    const key = `projects/${id}/r${expected + 1}-${randomBytes(4).toString('hex')}.json.gz`;
    await store.put(key, gz, 'application/gzip');
    const seq = await repo.commitRevision(id, expected, user.id, key, gz.length, body.snapshot.entities.length, body.label || null);
    await invalidate(id);
    if (seq === null) {
      await store.delete(key).catch(() => {});
      const now = await repo.project(id);
      return reply.code(412).header('ETag', etagFor(id, now?.head_revision ?? 0)).send({ error: { code: 'CONFLICT', message: 'The drawing was saved elsewhere since you opened it', details: { headRevision: now?.head_revision } } });
    }
    if (body.label) await repo.audit(user.id, 'project.checkpoint', id, { seq, label: body.label }, req.ip);
    return reply.header('ETag', etagFor(id, seq)).send({ headRevision: seq, bytes: gz.length });
  });

  /** During a live session, save a (named) version now. Outside one, clients save with PUT …/snapshot. */
  app.post('/v1/projects/:id/checkpoint', async (req) => {
    const { id } = parse(Id, req.params, 'project id');
    const { user } = await access(req, id, 'editor');
    const body = parse(z.object({ label: z.string().max(120).transform(cleanText).optional() }), req.body ?? {}, 'checkpoint');
    if (!hub || !(await hub.flush(id, body.label || undefined))) throw new HttpError(409, 'NOT_LIVE', 'This drawing is not in a live session; save it with PUT /snapshot');
    const p = await repo.project(id);
    if (body.label) await repo.audit(user.id, 'project.checkpoint', id, { seq: p?.head_revision, label: body.label }, req.ip);
    return { headRevision: p?.head_revision ?? 0 };
  });

  app.get('/v1/projects/:id/revisions', async (req) => {
    const { id } = parse(Id, req.params, 'project id');
    await access(req, id, 'viewer');
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), before: z.coerce.number().int().positive().optional() }), req.query, 'query');
    const rows = await repo.revisions(id, q.limit, q.before);
    return {
      items: rows.map((r) => ({ seq: r.seq, label: r.label, author: r.author_name, bytes: r.snapshot_bytes, entities: r.entity_count, createdAt: r.created_at.toISOString() })),
    };
  });

  app.get('/v1/projects/:id/revisions/:seq/snapshot', async (req, reply) => {
    const { id, seq } = parse(z.object({ id: z.string().uuid(), seq: z.coerce.number().int().positive() }), req.params, 'revision');
    await access(req, id, 'viewer');
    const rev = await repo.revision(id, seq);
    if (!rev?.snapshot_key) throw notFound('Revision');
    const tag = etagFor(id, seq);
    if (matches(req.headers['if-none-match'], tag)) return reply.header('ETag', tag).code(304).send();
    return sendSnapshot(req, reply, rev.snapshot_key, tag, rev.live_seq);
  });

  // ── Members ──

  app.get('/v1/projects/:id/members', async (req) => {
    const { id } = parse(Id, req.params, 'project id');
    await access(req, id, 'viewer');
    return { items: (await repo.members(id)).map((m) => ({ userId: m.user_id, email: m.email, displayName: m.display_name, role: m.role })) };
  });

  app.put('/v1/projects/:id/members', async (req) => {
    const { id } = parse(Id, req.params, 'project id');
    const { user } = await access(req, id, 'owner');
    const body = parse(MemberBody, req.body, 'member');
    const target = await repo.userByEmail(body.email);
    // Same response whether or not the address has an account would hide
    // existence, but sharing needs a clear answer; we only reveal it to owners.
    if (!target) throw new HttpError(404, 'NO_SUCH_USER', 'No account uses that e-mail. Ask them to sign up first.');
    if (target.id === user.id) throw new HttpError(400, 'VALIDATION', 'You already own this project');
    await repo.setMember(id, target.id, body.role);
    await cache.del(`role:${id}:${target.id}`);
    hub?.kick(id, target.id);
    await repo.audit(user.id, 'member.set', id, { userId: target.id, role: body.role }, req.ip);
    return { userId: target.id, email: target.email, displayName: target.display_name, role: body.role };
  });

  app.delete('/v1/projects/:id/members/:userId', async (req, reply) => {
    const { id, userId } = parse(z.object({ id: z.string().uuid(), userId: z.string().uuid() }), req.params, 'member');
    const { user } = await access(req, id, userId === req.user?.id ? 'viewer' : 'owner'); // anyone may leave
    if (!(await repo.removeMember(id, userId))) throw notFound('Member');
    await cache.del(`role:${id}:${userId}`);
    hub?.kick(id, userId);
    await repo.audit(user.id, 'member.remove', id, { userId }, req.ip);
    return reply.code(204).send();
  });

  return { access, loadProject, invalidate };
};
