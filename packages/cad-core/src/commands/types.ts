import type { CadDocument } from '../document/CadDocument';
import type { Handle } from '../entities/types';
import type { Vec2 } from '../math/vec';

/** A command option such as "Close" in "[Arc/Close/Undo]". Capital letters form the shortcut. */
export interface Keyword {
  /** Display form, e.g. "Close", "Halfwidth", "eXit" — capitals are the shortcut. */
  display: string;
  /** Value returned to the command. Defaults to `display`. */
  value?: string;
}

interface PromptBase {
  message: string;
  keywords?: (Keyword | string)[];
  /** Keywords that are accepted but not listed in the prompt (Select objects: W, C, F, R …). */
  hiddenKeywords?: (Keyword | string)[];
  /** Value used when the user presses Enter/Space (shown as <default>). */
  defaultValue?: string | number;
  /** Enter with no default ends this prompt with {kind:'none'} instead of re-prompting. */
  allowNone?: boolean;
  /** Point prompts: text that isn't a point or keyword comes back as {kind:'string'} (ZOOM's "2x"). */
  acceptText?: boolean;
  /** String prompts: multiline text (MTEXT). Apps may show a text editor; "\\P" typed at the command line starts a new paragraph. */
  multiline?: boolean;
}

export type PromptRequest =
  | (PromptBase & { type: 'point'; base?: Vec2 })
  | (PromptBase & { type: 'distance'; base?: Vec2 })
  | (PromptBase & { type: 'angle'; base?: Vec2 })
  | (PromptBase & { type: 'integer' })
  | (PromptBase & { type: 'string' })
  | (PromptBase & { type: 'keyword' })
  | (PromptBase & { type: 'select' })
  | (PromptBase & { type: 'entity' });

export type PromptResult =
  | { kind: 'point'; point: Vec2 }
  | { kind: 'number'; value: number }
  | { kind: 'keyword'; value: string }
  | { kind: 'string'; value: string }
  | { kind: 'selection'; handles: Handle[] }
  | { kind: 'entity'; handle: Handle; point: Vec2 }
  | { kind: 'none' };

/** Commands are generators: yield a prompt, receive the user's answer. */
export type CommandGenerator = Generator<PromptRequest, void, PromptResult>;

export interface CommandContext {
  doc: CadDocument;
  /** Write a line to the command history (no prompt). */
  print(text: string): void;
  /** Entities selected before the command started (noun/verb, PICKFIRST=1). */
  preselection: Handle[];
  /** Last selection set — used by "P" (Previous) at Select objects. */
  previousSelection: Handle[];
  /** Hook for view commands handled by the UI/renderer (ZOOM, PAN, 3DORBIT…). */
  host: CommandHost;
  /** Remember a selection as "previous". */
  setPreviousSelection(h: Handle[]): void;
  /** Leave these objects selected (gripped) when the command ends: QSELECT, SELECTSIMILAR, FIND. */
  setPickfirst?(h: Handle[]): void;
}

/** Visual styles (VSCURRENT). */
export type VisualStyleName = '2dwireframe' | 'wireframe' | 'hidden' | 'shaded' | 'shadedEdges' | 'conceptual' | 'realistic' | 'xray';
export const VISUAL_STYLE_LABELS: Record<VisualStyleName, string> = {
  '2dwireframe': '2D Wireframe', wireframe: 'Wireframe', hidden: 'Hidden', shaded: 'Shaded', shadedEdges: 'Shaded with Edges',
  conceptual: 'Conceptual', realistic: 'Realistic', xray: 'X-Ray',
};

/** Preset views (-VIEW, ViewCube faces). */
export type StandardView = 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right' | 'swiso' | 'seiso' | 'neiso' | 'nwiso';

export type ViewAction =
  | { type: 'zoom'; mode: string; args?: unknown }
  | { type: 'pan' }
  | { type: 'regen' }
  | { type: 'visualStyle'; style: VisualStyleName }
  | { type: 'view'; name: StandardView }
  | { type: 'orbit'; free: boolean }
  | { type: 'perspective'; on: boolean }
  | { type: 'plan' };

export interface CommandHost {
  /** The drawing's file name (for the Filename field). */
  fileName?(): string;
  view?(action: ViewAction): void;
  /** Current view state, for prompt defaults (VSCURRENT, PERSPECTIVE). */
  viewState?(): { visualStyle: VisualStyleName; perspective: boolean };
  /** Open a palette / dialog (LAYER → Layer Properties Manager, PROPERTIES…). */
  openPanel?(name: string): void;
  /** Open the Edit Attributes dialog for a block reference (ATTEDIT); without it, values are asked at the command line. */
  editAttributes?(handle: Handle): void;
  /** Open the multiline text editor on an MTEXT object (TEXTEDIT / double-click). */
  editText?(handle: Handle): void;
  /** XREF Attach / Reload: let the user pick a drawing file and attach it (as `reload` when given). */
  attachFile?(reload?: string): void;
  /** IMAGEATTACH: let the user pick a picture, hand it to setPendingImage, then run IMAGEATTACH again. */
  pickImage?(): void;
}

export interface CommandDefinition {
  name: string;
  description?: string;
  /** Transparent commands may run inside another command with a leading apostrophe. */
  transparent?: boolean;
  /** Not recorded as an undo step (view commands, settings). */
  noUndo?: boolean;
  run(ctx: CommandContext, opts: { dash: boolean }): CommandGenerator;
}
