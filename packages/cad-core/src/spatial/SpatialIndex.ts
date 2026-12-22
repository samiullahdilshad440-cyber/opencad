import RBush from 'rbush';
import type { BBox } from '../math/bbox';
import type { Handle } from '../entities/types';

interface Item extends BBox { handle: Handle }

/**
 * R-tree over entity bounding boxes. Viewport culling, window/crossing
 * selection and OSNAP aperture queries are all O(log N + K).
 */
export class SpatialIndex {
  private tree = new RBush<Item>(16);
  private items = new Map<Handle, Item>();

  get size(): number { return this.items.size; }

  insert(handle: Handle, box: BBox): void {
    this.remove(handle);
    const item: Item = { ...box, handle };
    this.items.set(handle, item);
    this.tree.insert(item);
  }

  update(handle: Handle, box: BBox): void { this.insert(handle, box); }

  remove(handle: Handle): boolean {
    const item = this.items.get(handle);
    if (!item) return false;
    this.tree.remove(item);
    this.items.delete(handle);
    return true;
  }

  /** Bulk load — much faster than repeated inserts for DXF import. */
  load(entries: Iterable<[Handle, BBox]>): void {
    const batch: Item[] = [];
    for (const [handle, box] of entries) {
      this.remove(handle);
      const item = { ...box, handle };
      this.items.set(handle, item);
      batch.push(item);
    }
    this.tree.load(batch);
  }

  clear(): void { this.tree.clear(); this.items.clear(); }

  /** Handles whose bbox intersects `box` (candidates — caller does exact tests). */
  search(box: BBox): Handle[] { return this.tree.search(box).map((i) => i.handle); }

  collides(box: BBox): boolean { return this.tree.collides(box); }

  bboxOf(handle: Handle): BBox | undefined {
    const i = this.items.get(handle);
    return i && { minX: i.minX, minY: i.minY, maxX: i.maxX, maxY: i.maxY };
  }

  /**
   * Overall extents for ZOOM Extents. Like AutoCAD, unbounded construction
   * geometry (rays/xlines, whose boxes are ±INFINITE_EXTENT) is ignored. O(N).
   */
  extents(infiniteThreshold = 1e11): BBox | null {
    let out: BBox | null = null;
    for (const i of this.items.values()) {
      if (Math.max(Math.abs(i.minX), Math.abs(i.maxX), Math.abs(i.minY), Math.abs(i.maxY)) >= infiniteThreshold) continue;
      out = out
        ? { minX: Math.min(out.minX, i.minX), minY: Math.min(out.minY, i.minY), maxX: Math.max(out.maxX, i.maxX), maxY: Math.max(out.maxY, i.maxY) }
        : { minX: i.minX, minY: i.minY, maxX: i.maxX, maxY: i.maxY };
    }
    return out;
  }
}
