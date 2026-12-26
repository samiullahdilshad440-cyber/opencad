import type { Workspace } from '../../state/store';
import type { CustomRibbon } from '../shell/shortcuts';
import { CLOUD_ENABLED } from '../../cloud/config';

/**
 * Ribbon layout as data. Tab, panel and tool grouping follows the standard
 * Drafting & Annotation / 3D Modeling workspaces so tutorial directions
 * ("Home tab → Modify panel → Trim") land in the same place.
 */
export interface RibbonTool { cmd: string; label: string; icon: string; size?: 'large' | 'small'; tip?: string }
export type RibbonPanel =
  | { title: string; tools: RibbonTool[] }
  | { title: string; custom: 'layers' | 'properties' | 'view' };
export interface RibbonTab { name: string; panels: RibbonPanel[] }

const T = (cmd: string, label: string, icon: string, size: 'large' | 'small' = 'small', tip?: string): RibbonTool => ({ cmd, label, icon, size, ...(tip && { tip }) });

const DRAW_2D: RibbonPanel = {
  title: 'Draw',
  tools: [
    T('LINE', 'Line', 'line', 'large', 'Creates straight line segments (L)'),
    T('PLINE', 'Polyline', 'polyline', 'large', 'Creates a 2D polyline (PL)'),
    T('CIRCLE', 'Circle', 'circle', 'large', 'Creates a circle (C)'),
    T('ARC', 'Arc', 'arc', 'large', 'Creates an arc (A)'),
    T('RECTANG', 'Rectangle', 'rectangle', 'small', 'REC'),
    T('POLYGON', 'Polygon', 'polygon', 'small', 'POL'),
    T('ELLIPSE', 'Ellipse', 'ellipse', 'small', 'EL'),
    T('HATCH', 'Hatch', 'hatch', 'small', 'H'),
    T('XLINE', 'Construction Line', 'xline', 'small', 'XL'),
    T('POINT', 'Point', 'point', 'small', 'PO'),
  ],
};

const MODIFY: RibbonPanel = {
  title: 'Modify',
  tools: [
    T('MOVE', 'Move', 'move', 'small', 'M'), T('ROTATE', 'Rotate', 'rotate', 'small', 'RO'), T('TRIM', 'Trim', 'trim', 'small', 'TR'),
    T('COPY', 'Copy', 'copy', 'small', 'CO'), T('MIRROR', 'Mirror', 'mirror', 'small', 'MI'), T('FILLET', 'Fillet', 'fillet', 'small', 'F'),
    T('STRETCH', 'Stretch', 'stretch', 'small', 'S'), T('SCALE', 'Scale', 'scale', 'small', 'SC'), T('ARRAY', 'Array', 'array', 'small', 'AR'),
    T('ERASE', 'Erase', 'erase', 'small', 'E'), T('EXPLODE', 'Explode', 'explode', 'small', 'X'), T('OFFSET', 'Offset', 'offset', 'small', 'O'),
    T('EXTEND', 'Extend', 'extend', 'small', 'EX'), T('CHAMFER', 'Chamfer', 'chamfer', 'small', 'CHA'), T('JOIN', 'Join', 'join', 'small', 'J'),
    T('ALIGN', 'Align', 'align', 'small', 'AL'), T('BREAK', 'Break', 'trim', 'small', 'BR'), T('OVERKILL', 'Delete Duplicates', 'cleanup', 'small'),
  ],
};

const LAYER_TOOLS: RibbonPanel = {
  title: 'Layer Tools',
  tools: [
    T('LAYISO', 'Isolate', 'layers', 'small'), T('LAYUNISO', 'Unisolate', 'layers', 'small'), T('LAYOFF', 'Off', 'layers', 'small'),
    T('LAYFRZ', 'Freeze', 'layers', 'small'), T('LAYON', 'Turn All On', 'layers', 'small'), T('LAYTHW', 'Thaw All', 'layers', 'small'),
    T('LAYMCUR', 'Make Current', 'layers', 'small'), T('LAYMCH', 'Match Layer', 'layers', 'small'), T('LAYLCK', 'Lock', 'layers', 'small'),
  ],
};

const ANNOTATION: RibbonPanel = {
  title: 'Annotation',
  tools: [
    T('MTEXT', 'Text', 'mtext', 'large', 'Multiline text (T)'),
    T('DIMLINEAR', 'Dimension', 'dimlinear', 'large', 'Linear dimension (DLI)'),
    T('MLEADER', 'Leader', 'leader', 'small', 'MLD'),
    T('TABLE', 'Table', 'table', 'small'),
  ],
};

const BLOCK: RibbonPanel = { title: 'Block', tools: [T('INSERT', 'Insert', 'insert', 'large', 'I'), T('BLOCK', 'Create', 'block', 'small', 'B'), T('BEDIT', 'Edit', 'bedit', 'small', 'BE')] };
const UTIL: RibbonPanel = { title: 'Utilities', tools: [T('MEASUREGEOM', 'Measure', 'measure', 'large', 'MEA'), T('DIST', 'Distance', 'dist', 'small', 'DI'), T('AREA', 'Area', 'area', 'small', 'AA'), T('ID', 'ID Point', 'point', 'small')] };
const CLIP: RibbonPanel = { title: 'Clipboard', tools: [T('PASTECLIP', 'Paste', 'insert', 'large'), T('COPYCLIP', 'Copy Clip', 'copy', 'small')] };
const VIEW_NAV: RibbonPanel = { title: 'Navigate', tools: [T('ZOOM', 'Zoom', 'zoomWin', 'large'), T('PAN', 'Pan', 'pan', 'small'), T('3DORBIT', 'Orbit', 'orbit', 'small', '3DO')] };

const DRAFTING: RibbonTab[] = [
  { name: 'Home', panels: [DRAW_2D, MODIFY, ANNOTATION, { title: 'Layers', custom: 'layers' }, LAYER_TOOLS, BLOCK, { title: 'Properties', custom: 'properties' }, UTIL, CLIP, { title: 'View', custom: 'view' }] },
  { name: 'Insert', panels: [
    { title: 'Block', tools: [T('INSERT', 'Insert', 'insert', 'large'), T('BLOCK', 'Create Block', 'block', 'large'), T('BEDIT', 'Block Editor', 'bedit', 'small')] },
    { title: 'Reference', tools: [T('XREF', 'Attach', 'import', 'large'), T('IMAGEATTACH', 'Attach Image', 'import', 'large', 'IAT'), T('IMAGECLIP', 'Clip Image', 'boundary', 'small', 'ICL'), T('IMAGEADJUST', 'Fade', 'boundary', 'small', 'IAD'), T('IMAGEFRAME', 'Frames', 'boundary', 'small')] },
    { title: 'Import', tools: [T('DXFIN', 'Import DXF', 'import', 'large'), T('OPEN', 'PDF Import', 'import', 'small')] },
  ] },
  { name: 'Annotate', panels: [
    { title: 'Text', tools: [T('MTEXT', 'Multiline Text', 'mtext', 'large'), T('TEXT', 'Single Line', 'text', 'small'), T('STYLE', 'Text Style', 'text', 'small'), T('TEXTEDIT', 'Edit Text', 'text', 'small', 'ED'), T('FIND', 'Find & Replace', 'text', 'small'), T('SCALETEXT', 'Scale Text', 'text', 'small')] },
    { title: 'Dimensions', tools: [T('DIMLINEAR', 'Linear', 'dimlinear', 'large'), T('DIMALIGNED', 'Aligned', 'dimaligned', 'small'), T('DIMANGULAR', 'Angular', 'dimaligned', 'small'), T('DIMRADIUS', 'Radius', 'dimradius', 'small'), T('DIMDIAMETER', 'Diameter', 'dimradius', 'small'), T('DIMORDINATE', 'Ordinate', 'dimlinear', 'small'), T('DIMBASELINE', 'Baseline', 'dimlinear', 'small', 'DBA'), T('DIMCONTINUE', 'Continue', 'dimlinear', 'small', 'DCO'), T('DIMSTYLE', 'Dim Style', 'dimlinear', 'small')] },
    { title: 'Markup', tools: [T('REVCLOUD', 'Revision Cloud', 'cloud', 'large')] },
    { title: 'Leaders', tools: [T('MLEADER', 'Multileader', 'leader', 'large'), T('QLEADER', 'Quick Leader', 'leader', 'small')] },
    { title: 'Tables', tools: [T('TABLE', 'Table', 'table', 'large')] },
  ] },
  { name: 'Parametric', panels: [
    { title: 'Geometric', tools: [
      T('GEOMCONSTRAINT', 'Geometric', 'dimaligned', 'large', 'GCON'),
      T('GCCOINCIDENT', 'Coincident', 'point', 'small'), T('GCCOLLINEAR', 'Collinear', 'line', 'small'), T('GCCONCENTRIC', 'Concentric', 'circle', 'small'),
      T('GCFIX', 'Fix', 'point', 'small'), T('GCPARALLEL', 'Parallel', 'line', 'small'), T('GCPERPENDICULAR', 'Perpendicular', 'line', 'small'),
      T('GCHORIZONTAL', 'Horizontal', 'line', 'small'), T('GCVERTICAL', 'Vertical', 'line', 'small'), T('GCTANGENT', 'Tangent', 'circle', 'small'),
      T('GCSYMMETRIC', 'Symmetric', 'mirror', 'small'), T('GCEQUAL', 'Equal', 'line', 'small'),
    ] },
    { title: 'Dimensional', tools: [
      T('DCLINEAR', 'Linear', 'dimlinear', 'large'), T('DCALIGNED', 'Aligned', 'dimaligned', 'small'), T('DCHORIZONTAL', 'Horizontal', 'dimlinear', 'small'),
      T('DCVERTICAL', 'Vertical', 'dimlinear', 'small'), T('DCANGULAR', 'Angular', 'dimaligned', 'small'), T('DCRADIUS', 'Radius', 'dimradius', 'small'),
      T('DCDIAMETER', 'Diameter', 'dimradius', 'small'),
    ] },
    { title: 'Manage', tools: [
      T('PARAMETERS', 'Parameters Manager', 'table', 'large', 'PAR'), T('DELCONSTRAINT', 'Delete Constraints', 'erase', 'small'), T('CONSTRAINTBAR', 'Show Constraints', 'table', 'small', 'CBAR'),
    ] },
  ] },
  { name: 'View', panels: [
    VIEW_NAV,
    { title: 'Viewport Tools', tools: [T('UCSICON', 'UCS Icon', 'ucs', 'large'), T('NAVVCUBE', 'View Cube', 'viewcube', 'small'), T('NAVBAR', 'Navigation Bar', 'orbit', 'small')] },
    { title: 'Visual Styles', tools: [T('VSCURRENT', 'Visual Styles', 'visualstyle', 'large')] },
    { title: 'Palettes', tools: [T('PROPERTIES', 'Properties', 'props', 'large'), T('LAYER', 'Layer Properties', 'layers', 'large')] },
  ] },
  { name: 'Manage', panels: [
    { title: 'Action Recorder', tools: [T('ACTRECORD', 'Record', 'star', 'large'), T('ACTSTOP', 'Stop', 'close', 'small'), T('ACTPLAY', 'Play', 'walk', 'small'), T('ACTMANAGER', 'Manage Macros', 'settings', 'small')] },
    { title: 'Customization', tools: [T('TOOLPALETTES', 'Tool Palettes', 'table', 'large', 'TP'), T('CUI', 'Keyboard Shortcuts', 'settings', 'small'), T('ALIASEDIT', 'Edit Aliases', 'text', 'small'), T('OPTIONS', 'Options', 'settings', 'small')] },
    { title: 'Cleanup', tools: [T('PURGE', 'Purge', 'cleanup', 'large'), T('AUDIT', 'Audit', 'check', 'small'), T('OVERKILL', 'Delete Duplicates', 'cleanup', 'small')] },
    { title: 'Drawing', tools: [T('UNITS', 'Units', 'settings', 'small'), T('LIMITS', 'Limits', 'rectangle', 'small'), T('STATUS', 'Status', 'check', 'small')] },
  ] },
  { name: 'Output', panels: [
    { title: 'Plot', tools: [T('PLOT', 'Plot', 'plot', 'large'), T('PAGESETUP', 'Page Setup', 'sheet', 'small')] },
    { title: 'Export', tools: [T('EXPORT', 'Export', 'export', 'large'), T('DXFOUT', 'DXF', 'export', 'small'), T('EXPORTPDF', 'PDF', 'export', 'small')] },
  ] },
  { name: 'Collaborate', panels: [
    { title: 'Share', tools: [T('SHARE', 'Share', 'share', 'large')] },
  ] },
  { name: 'Express Tools', panels: [
    { title: 'Blocks', tools: [T('BURST', 'Explode Attributes', 'explode', 'small'), T('NCOPY', 'Copy Nested', 'copy', 'small')] },
    { title: 'Text', tools: [T('TCOUNT', 'Auto Number', 'text', 'small'), T('FIND', 'Find & Replace', 'text', 'small')] },
    { title: 'Modify', tools: [T('EXTRIM', 'Cookie Cutter Trim', 'trim', 'small'), T('MSTRETCH', 'Multiple Stretch', 'stretch', 'small'), T('OVERKILL', 'Delete Duplicates', 'cleanup', 'small')] },
    { title: 'Selection', tools: [T('QSELECT', 'Quick Select', 'select', 'small'), T('SELECTSIMILAR', 'Select Similar', 'select', 'small'), T('GROUP', 'Group', 'block', 'small', 'G'), T('UNGROUP', 'Ungroup', 'explode', 'small')] },
    { title: 'Tools', tools: [T('CAL', 'Calculator', 'measure', 'small'), T('TIME', 'Time', 'check', 'small'), T('COPYBASE', 'Copy with Base Point', 'copy', 'small'), T('PASTEBLOCK', 'Paste as Block', 'insert', 'small')] },
  ] },
];

const MODELING_3D: RibbonTab[] = [
  { name: 'Home', panels: [
    { title: 'Modeling', tools: [
      T('BOX', 'Box', 'box', 'large'), T('EXTRUDE', 'Extrude', 'extrude', 'large', 'EXT'),
      T('CYLINDER', 'Cylinder', 'cylinder', 'small', 'CYL'), T('CONE', 'Cone', 'cone', 'small'), T('SPHERE', 'Sphere', 'sphere', 'small'),
      T('PYRAMID', 'Pyramid', 'pyramid', 'small'), T('WEDGE', 'Wedge', 'wedge', 'small'), T('TORUS', 'Torus', 'torus', 'small'),
      T('REVOLVE', 'Revolve', 'revolve', 'small', 'REV'), T('SWEEP', 'Sweep', 'sweep', 'small'), T('LOFT', 'Loft', 'loft', 'small'),
      T('PRESSPULL', 'Presspull', 'presspull', 'small'),
    ] },
    { title: 'Solid Editing', tools: [T('UNION', 'Union', 'union', 'small', 'UNI'), T('SUBTRACT', 'Subtract', 'subtract', 'small', 'SU'), T('INTERSECT', 'Intersect', 'intersect', 'small', 'IN')] },
    { ...DRAW_2D, tools: DRAW_2D.tools.slice(0, 6) },
    { ...MODIFY, tools: MODIFY.tools.slice(0, 9) },
    { title: 'Coordinates', tools: [T('UCS', 'UCS', 'ucs', 'large'), T('UCS', 'World', 'ucs', 'small')] },
    { title: 'Layers', custom: 'layers' },
    { title: 'View', custom: 'view' },
  ] },
  { name: 'Solid', panels: [
    { title: 'Primitive', tools: [T('BOX', 'Box', 'box', 'large'), T('CYLINDER', 'Cylinder', 'cylinder', 'large'), T('SPHERE', 'Sphere', 'sphere', 'small'), T('CONE', 'Cone', 'cone', 'small'), T('TORUS', 'Torus', 'torus', 'small')] },
    { title: 'Solid', tools: [T('EXTRUDE', 'Extrude', 'extrude', 'large'), T('PRESSPULL', 'Presspull', 'presspull', 'large'), T('SWEEP', 'Sweep', 'sweep', 'small'), T('REVOLVE', 'Revolve', 'revolve', 'small'), T('LOFT', 'Loft', 'loft', 'small')] },
    { title: 'Boolean', tools: [T('UNION', 'Union', 'union', 'large'), T('SUBTRACT', 'Subtract', 'subtract', 'small'), T('INTERSECT', 'Intersect', 'intersect', 'small')] },
  ] },
  { name: 'Mesh', panels: [
    { title: 'Primitives', tools: [
      T('MESH', 'Mesh Box', 'box', 'large'), T('MESHSMOOTH', 'Smooth Object', 'sphere', 'large'), T('REVSURF', 'Revolved Surface', 'revolve', 'small'),
    ] },
    { title: 'Mesh', tools: [
      T('MESHSMOOTHMORE', 'Smooth More', 'sphere', 'large'), T('MESHSMOOTHLESS', 'Smooth Less', 'box', 'small'), T('MESHREFINE', 'Refine Mesh', 'array', 'small'),
    ] },
    { title: 'Convert Mesh', tools: [T('CONVTOSOLID', 'Convert to Solid', 'union', 'large')] },
  ] },
  { name: 'Visualize', panels: [{ title: 'Visual Styles', tools: [T('VSCURRENT', 'Visual Styles', 'visualstyle', 'large')] }, VIEW_NAV] },
  ...DRAFTING.filter((t) => ['Annotate', 'View', 'Manage', 'Output'].includes(t.name)),
];

/** The workspace's tabs, plus the user's own tab (CUI → Ribbon) when it has buttons. */
export const ribbonFor = (w: Workspace, custom?: CustomRibbon): RibbonTab[] => {
  const all = w === '3D Modeling' ? MODELING_3D : DRAFTING;
  // Sharing needs the server.
  const tabs = CLOUD_ENABLED ? all : all.filter((t) => t.name !== 'Collaborate');
  const panels = custom?.panels.filter((p) => p.tools.length) ?? [];
  if (!panels.length) return tabs;
  // A button for a command that the standard ribbon has takes that button's icon.
  const icons = new Map<string, string>();
  for (const t of [...DRAFTING, ...MODELING_3D]) for (const p of t.panels) if ('tools' in p) for (const x of p.tools) if (!icons.has(x.cmd)) icons.set(x.cmd, x.icon);
  return [...tabs, { name: custom!.name, panels: panels.map((p) => ({ title: p.title, tools: p.tools.map((x) => T(x.cmd, x.label, icons.get(x.cmd.toUpperCase()) ?? 'settings', 'large')) })) }];
};
