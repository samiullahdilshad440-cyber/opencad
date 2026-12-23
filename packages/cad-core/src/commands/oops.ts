import type { CadEntity } from '../entities/types';

const erased = new WeakMap<object, CadEntity[]>();
/** ERASE remembers what it removed so OOPS can bring it back. */
export const rememberErased = (doc: object, entities: CadEntity[]) => { if (entities.length) erased.set(doc, entities.map((e) => structuredClone(e))); };
export const takeErased = (doc: object): CadEntity[] | undefined => { const l = erased.get(doc); erased.delete(doc); return l; };
