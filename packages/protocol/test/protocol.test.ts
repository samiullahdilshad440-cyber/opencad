import { createSession } from '@opencad/cad-core';
import { describe, expect, it } from 'vitest';
import { ClientMessageSchema, DocOpSchema, DocumentSnapshotSchema, EntitySchema } from '../src';

describe('protocol schemas', () => {
  it('accepts every op produced by a real editing session', () => {
    const { doc, engine } = createSession();
    const ops: unknown[] = [];
    doc.subscribe((batch) => ops.push(...batch));
    for (const t of ['L', '0,0', '100,0', '@0,50', 'C', 'C', '50,25', '10', 'REC', '200,0', '@50,30']) engine.submitText(t);
    expect(ops.length).toBeGreaterThan(4);
    for (const op of ops) expect(DocOpSchema.safeParse(op).success).toBe(true);
    expect(DocumentSnapshotSchema.safeParse(doc.toJSON()).success).toBe(true);
  });

  it('rejects malformed / hostile entities', () => {
    const bad = { handle: '1g', type: 'CIRCLE', layer: '0', color: { kind: 'aci', index: 256 }, linetype: 'ByLayer', lineweight: -1, transparency: -1, space: 'model', center: { x: 0, y: 0 }, radius: -5 };
    expect(EntitySchema.safeParse(bad).success).toBe(false);
    expect(EntitySchema.safeParse({ ...bad, handle: '1F', radius: Infinity }).success).toBe(false);
  });

  it('validates websocket client messages', () => {
    expect(ClientMessageSchema.safeParse({ type: 'PING', t: 1 }).success).toBe(true);
    expect(ClientMessageSchema.safeParse({ type: 'OPS', clientSeq: 1, baseSeq: 0, ops: [] }).success).toBe(false);
  });
});
