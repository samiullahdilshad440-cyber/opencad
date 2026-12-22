export * from './math/vec';
export * from './math/angle';
export * from './math/bbox';
export * from './math/affine';
export * from './math/primitives';
export * from './entities/types';
export * from './entities/geometry';
export * from './spatial/SpatialIndex';
export * from './document/ops';
export * from './document/UndoStack';
export * from './document/CadDocument';
export * from './modify/offset';
export * from './modify/trim';
export * from './modify/fillet';
export * from './osnap/osnap';
export * from './commands/types';
export * from './commands/aliases';
export * from './commands/coords';
export * from './commands/CommandEngine';
export * from './commands/builtins';
export * from './commands/builtins3d';
export * from './commands/annotate';
export * from './entities/style';
export * from './math/mat4';
export * from './math/ucs';
export * from './solids/mesh';
export * from './collab/messages';
export * from './collab/sync';
export * from './collab/CollabClient';

import { CadDocument } from './document/CadDocument';
import { CommandEngine } from './commands/CommandEngine';
import { BUILTIN_COMMANDS } from './commands/builtins';
import { SOLID_COMMANDS } from './commands/builtins3d';
import { ANNOTATE_COMMANDS } from './commands/annotate';
import type { CommandHost } from './commands/types';

/** Convenience: a document plus an engine with every built-in command registered. */
export const createSession = (host: CommandHost = {}) => {
  const doc = new CadDocument();
  const engine = new CommandEngine(doc, host).register(...BUILTIN_COMMANDS, ...SOLID_COMMANDS, ...ANNOTATE_COMMANDS);
  return { doc, engine };
};
