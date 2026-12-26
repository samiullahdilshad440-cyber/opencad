import { ANNOTATE_COMMANDS } from './annotate';
import { ANNOTATE2_COMMANDS } from './annotate2';
import { BUILTIN_COMMANDS } from './builtins';
import { SOLID_COMMANDS } from './builtins3d';
import { BLOCK_COMMANDS, XREF_COMMANDS } from './blocks';
import { HATCH_COMMANDS } from './hatch';
import { SOLIDS2_COMMANDS } from './solids2';
import { MODIFY2_COMMANDS } from './modify2';
import { SETTINGS_COMMANDS } from './settings';
import { PRO_COMMANDS } from './pro';
import { PRO2_COMMANDS } from './pro2';
import { ATTRIBUTE_COMMANDS } from './attributes';
import { DIMASSOC_COMMANDS } from './dimassoc';
import { GRIP_COMMANDS } from './gripedit';
import { LAYOUT_COMMANDS } from './layouts';
import { CONSTRAINT_COMMANDS } from './constraints';
import { IMAGE_COMMANDS } from './images';
import { MESH_COMMANDS } from './meshes';
import { FIELD_COMMANDS } from './fields';
import { ANNOTATION_COMMANDS } from './annotation';
import type { CommandDefinition } from './types';

/** Every command the core implements (the web app adds its own UI commands on top). */
export const ALL_COMMANDS: CommandDefinition[] = [...BUILTIN_COMMANDS, ...SOLID_COMMANDS, ...ANNOTATE_COMMANDS, ...MODIFY2_COMMANDS, ...ANNOTATE2_COMMANDS, ...SETTINGS_COMMANDS, ...HATCH_COMMANDS, ...SOLIDS2_COMMANDS, ...BLOCK_COMMANDS, ...PRO_COMMANDS, ...PRO2_COMMANDS, ...LAYOUT_COMMANDS, ...DIMASSOC_COMMANDS, ...ATTRIBUTE_COMMANDS, ...GRIP_COMMANDS, ...CONSTRAINT_COMMANDS, ...XREF_COMMANDS, ...IMAGE_COMMANDS, ...ANNOTATION_COMMANDS, ...MESH_COMMANDS, ...FIELD_COMMANDS];
