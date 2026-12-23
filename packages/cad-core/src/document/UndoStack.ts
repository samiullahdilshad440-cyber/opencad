import { invertOp, opKeys, type DocOp } from './ops';

export interface UndoGroup {
  /** Command name shown in the UNDO prompt / history ("LINE", "MOVE", ...). */
  label: string;
  ops: DocOp[];
}

/**
 * Transactional undo/redo. A command opens a group, every applied op is
 * recorded, and the group is committed as one undo step — exactly like
 * AutoCAD's UNDO Begin/End wrapping a command. Nested begin() calls join the
 * outer group. LINE's in-command "Undo" option uses `popLastOp`.
 */
export class UndoStack {
  private undoList: UndoGroup[] = [];
  private redoList: UndoGroup[] = [];
  private open: UndoGroup | null = null;
  private depth = 0;

  /** Called when a group opens, and just before the outermost group closes (still inside it, so its ops join the group). */
  hooks: { begin?: () => void; commit?: () => void } = {};

  constructor(private readonly apply: (op: DocOp) => void, public limit = 500) {}

  get canUndo(): boolean { return this.undoList.length > 0; }
  get canRedo(): boolean { return this.redoList.length > 0; }
  get inGroup(): boolean { return this.open !== null; }
  peekUndoLabel(): string | undefined { return this.undoList.at(-1)?.label; }
  peekRedoLabel(): string | undefined { return this.redoList.at(-1)?.label; }

  begin(label: string): void {
    if (this.depth++ === 0) { this.open = { label, ops: [] }; this.hooks.begin?.(); }
  }

  end(): void {
    if (this.depth === 0) throw new Error('UndoStack.end() without begin()');
    if (this.depth === 1) this.hooks.commit?.();
    if (--this.depth > 0) return;
    const g = this.open!;
    this.open = null;
    if (g.ops.length === 0) return;
    this.undoList.push(g);
    if (this.undoList.length > this.limit) this.undoList.shift();
    this.redoList = [];
  }

  /** Abort the open group, reverting everything it did (ESC during a command with nothing to keep). */
  rollback(): void {
    if (!this.open) return;
    const g = this.open;
    for (let i = g.ops.length - 1; i >= 0; i--) this.apply(invertOp(g.ops[i]!));
    this.open = null;
    this.depth = 0;
  }

  /** Record an already-applied op. Outside a group it becomes its own undo step. */
  record(op: DocOp, label = 'EDIT'): void {
    if (this.open) {
      this.open.ops.push(op);
    } else {
      this.undoList.push({ label, ops: [op] });
      this.redoList = [];
    }
  }

  /** Revert the most recent op of the open group (in-command Undo, e.g. LINE → U). */
  popLastOp(): DocOp | undefined {
    const op = this.open?.ops.pop();
    if (op) this.apply(invertOp(op));
    return op;
  }

  /** Number of ops recorded so far in the open group (a mark for revertTo). */
  get openOpCount(): number { return this.open?.ops.length ?? 0; }

  /** Revert the open group back to a mark from openOpCount (in-command Undo of a multi-op step). */
  revertTo(mark: number): void {
    while (this.open && this.open.ops.length > mark) this.popLastOp();
  }

  undo(): UndoGroup | undefined {
    const g = this.undoList.pop();
    if (!g) return undefined;
    for (let i = g.ops.length - 1; i >= 0; i--) this.apply(invertOp(g.ops[i]!));
    this.redoList.push(g);
    return g;
  }

  redo(): UndoGroup | undefined {
    const g = this.redoList.pop();
    if (!g) return undefined;
    for (const op of g.ops) this.apply(op);
    this.undoList.push(g);
    return g;
  }

  /**
   * Forget history that touches `keys` (see opKeys). Collaboration calls this
   * when someone else changes those objects: replaying our old inverse ops
   * would overwrite their work. Groups that touch other objects stay undoable.
   */
  invalidate(keys: ReadonlySet<string>): number {
    if (keys.size === 0) return 0;
    const touches = (op: DocOp) => opKeys(op).some((k) => keys.has(k));
    const before = this.undoList.length + this.redoList.length;
    this.undoList = this.undoList.filter((g) => !g.ops.some(touches));
    this.redoList = this.redoList.filter((g) => !g.ops.some(touches));
    if (this.open) this.open.ops = this.open.ops.filter((op) => !touches(op));
    return before - this.undoList.length - this.redoList.length;
  }

  clear(): void { this.undoList = []; this.redoList = []; this.open = null; this.depth = 0; }
}
