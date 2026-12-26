/**
 * Command alias registry modelled on AutoCAD's acad.pgp, so tutorial
 * keystrokes (L ⏎, TR ⏎, 3DO ⏎ …) work unchanged. Users can add their own
 * aliases at runtime (ALIASEDIT equivalent).
 */
export const DEFAULT_ALIASES: Readonly<Record<string, string>> = {
  // Draw
  MV: 'MVIEW', MS: 'MSPACE', PS: 'PSPACE', LO: 'LAYOUT', DRE: 'DIMREASSOCIATE', DDA: 'DIMDISASSOCIATE', ATT: 'ATTDEF', ATE: 'ATTEDIT',
  L: 'LINE', XL: 'XLINE', PL: 'PLINE', '3P': '3DPOLY', POL: 'POLYGON', REC: 'RECTANG',
  A: 'ARC', C: 'CIRCLE', EL: 'ELLIPSE', SPL: 'SPLINE', PO: 'POINT', DO: 'DONUT',
  GCON: 'GEOMCONSTRAINT', DCON: 'DIMCONSTRAINT', DELCON: 'DELCONSTRAINT', PAR: 'PARAMETERS', CBAR: 'CONSTRAINTBAR',
  H: 'HATCH', GD: 'GRADIENT', REG: 'REGION', BO: 'BOUNDARY', T: 'MTEXT', MT: 'MTEXT', DT: 'TEXT',
  B: 'BLOCK', I: 'INSERT', BE: 'BEDIT', XR: 'XREF', IAT: 'IMAGEATTACH', ICL: 'IMAGECLIP', IAD: 'IMAGEADJUST', IM: 'IMAGE', TP: 'TOOLPALETTES', DIV: 'DIVIDE', ME: 'MEASURE',
  // Annotate
  DLI: 'DIMLINEAR', DAL: 'DIMALIGNED', DAN: 'DIMANGULAR', DRA: 'DIMRADIUS', DDI: 'DIMDIAMETER',
  DOR: 'DIMORDINATE', DIM: 'DIM', LE: 'QLEADER', MLD: 'MLEADER', D: 'DIMSTYLE', ST: 'STYLE',
  // Modify
  M: 'MOVE', CO: 'COPY', CP: 'COPY', RO: 'ROTATE', SC: 'SCALE', MI: 'MIRROR', TR: 'TRIM',
  EX: 'EXTEND', F: 'FILLET', CHA: 'CHAMFER', O: 'OFFSET', AR: 'ARRAY', X: 'EXPLODE', J: 'JOIN',
  S: 'STRETCH', BR: 'BREAK', LEN: 'LENGTHEN', PE: 'PEDIT', E: 'ERASE', MA: 'MATCHPROP',
  // Properties / layers / utilities
  LA: 'LAYER', PR: 'PROPERTIES', CH: 'PROPERTIES', MO: 'PROPERTIES', LT: 'LINETYPE', LW: 'LWEIGHT',
  DI: 'DIST', LI: 'LIST', AA: 'AREA', MEA: 'MEASUREGEOM', UN: 'UNITS', OS: 'OSNAP', SE: 'DSETTINGS',
  OP: 'OPTIONS', PU: 'PURGE', EXP: 'EXPORT',
  // View
  Z: 'ZOOM', P: 'PAN', RE: 'REGEN', RA: 'REDRAWALL', '3DO': '3DORBIT', ORBIT: '3DORBIT',
  VS: 'VSCURRENT', UC: 'UCSMAN', '3DF': '3DFORBIT', LTS: 'LTSCALE', V: 'VIEW',
  // 3D
  EXT: 'EXTRUDE', REV: 'REVOLVE', UNI: 'UNION', SU: 'SUBTRACT', IN: 'INTERSECT', CYL: 'CYLINDER',
  PRESSPULL: 'PRESSPULL',
  // Professional tools
  AL: 'ALIGN', COL: 'COLOR', DBA: 'DIMBASELINE', DCO: 'DIMCONTINUE', ED: 'TEXTEDIT',
  G: 'GROUP', LIM: 'LIMITS', QSE: 'QSELECT', OV: 'OVERKILL', REVC: 'REVCLOUD',
};

/**
 * Canonical command names. Present in the registry even before every command
 * is implemented so autocomplete matches AutoCAD; the engine reports
 * unimplemented ones clearly instead of failing silently.
 */
export const KNOWN_COMMANDS: readonly string[] = [
  ...new Set([
    ...Object.values(DEFAULT_ALIASES),
    'RAY', 'U', 'UNDO', 'REDO', 'ORTHO', 'SNAP', 'GRID', 'ID', 'NEW', 'OPEN', 'SAVE', 'SAVEAS', 'PLOT',
    'BOX', 'CONE', 'SPHERE', 'PYRAMID', 'WEDGE', 'TORUS', 'SWEEP', 'LOFT', 'UCS', 'DXFOUT', 'DXFIN',
    'SELECT', 'COPYCLIP', 'PASTECLIP', 'REGENALL', 'SCRIPT', 'SETVAR',
  ]),
].sort();

export interface AliasMatch { input: string; command: string; isAlias: boolean }

export class AliasRegistry {
  private aliases = new Map<string, string>();
  private commands = new Set<string>();
  /** Usage counts drive AutoComplete ordering, like AutoCAD's adaptive suggestions. */
  private usage = new Map<string, number>();

  constructor(aliases: Record<string, string> = DEFAULT_ALIASES, commands: readonly string[] = KNOWN_COMMANDS) {
    for (const c of commands) this.commands.add(c.toUpperCase());
    for (const [a, c] of Object.entries(aliases)) this.setAlias(a, c);
  }

  removeAlias(alias: string): void { this.aliases.delete(alias.toUpperCase()); }

  /** User changes made with ALIASEDIT: alias → command, or '' for a removed alias. Apps persist these. */
  private user = new Map<string, string>();
  /** Called after ALIASEDIT changes an alias (apps save `userAliases()`). */
  onUserChange: (() => void) | null = null;

  /** Add, change (command) or remove (null) an alias as a user customisation. */
  customize(alias: string, command: string | null): void {
    const a = alias.toUpperCase();
    if (command) this.setAlias(a, command); else this.removeAlias(a);
    this.user.set(a, command ? command.toUpperCase() : '');
    this.onUserChange?.();
  }

  userAliases(): Record<string, string> { return Object.fromEntries(this.user); }

  /** Undo every user customisation; returns how many there were. */
  resetUserAliases(): number {
    const n = this.user.size;
    for (const a of this.user.keys()) { const d = DEFAULT_ALIASES[a]; if (d) this.setAlias(a, d); else this.removeAlias(a); }
    this.user.clear();
    this.onUserChange?.();
    return n;
  }

  /** Re-apply saved customisations (on start-up). */
  applyUserAliases(map: Record<string, string>): void {
    for (const [a, c] of Object.entries(map)) {
      if (typeof c !== 'string' || !/^[A-Z0-9_.-]{1,32}$/i.test(a)) continue;
      if (c) this.setAlias(a, c); else this.removeAlias(a);
      this.user.set(a.toUpperCase(), c.toUpperCase());
    }
  }

  /** All aliases, sorted (ALIASEDIT List). */
  list(): [string, string][] { return [...this.aliases.entries()].sort((a, b) => a[0].localeCompare(b[0])); }

  setAlias(alias: string, command: string): void {
    const c = command.toUpperCase();
    this.aliases.set(alias.toUpperCase(), c);
    this.commands.add(c);
  }

  registerCommand(name: string): void { this.commands.add(name.toUpperCase()); }

  hasCommand(name: string): boolean { return this.commands.has(name.toUpperCase()); }

  /**
   * Resolve raw command-line input to a canonical command.
   *   "l" → LINE, "_line" → LINE (international prefix), "-layer" → -LAYER kept as LAYER with dash flag,
   *   "'zoom" → ZOOM (transparent).
   */
  resolve(raw: string): { command: string; transparent: boolean; dash: boolean } | null {
    let s = raw.trim().toUpperCase();
    if (!s) return null;
    let transparent = false, dash = false;
    if (s.startsWith("'")) { transparent = true; s = s.slice(1); }
    while (s.startsWith('_') || s.startsWith('.')) s = s.slice(1);
    if (s.startsWith('-')) { dash = true; s = s.slice(1); }
    const command = this.aliases.get(s) ?? (this.commands.has(s) ? s : null);
    return command ? { command, transparent, dash } : null;
  }

  noteUsage(command: string): void { this.usage.set(command, (this.usage.get(command) ?? 0) + 1); }

  /** AutoComplete suggestions: exact alias first, then prefix matches by usage then alphabetically. */
  suggest(prefix: string, limit = 12): AliasMatch[] {
    const p = prefix.trim().toUpperCase();
    if (!p) return [];
    const out: AliasMatch[] = [];
    const seen = new Set<string>();
    const exact = this.aliases.get(p);
    if (exact) { out.push({ input: p, command: exact, isAlias: true }); seen.add(exact); }
    const matches = [...this.commands].filter((c) => c.startsWith(p) && !seen.has(c));
    matches.sort((a, b) => (this.usage.get(b) ?? 0) - (this.usage.get(a) ?? 0) || a.length - b.length || a.localeCompare(b));
    for (const c of matches) out.push({ input: c, command: c, isAlias: false });
    // Mid-string matches (AutoCAD "search inside" option) at the end.
    for (const c of this.commands) {
      if (out.length >= limit * 2) break;
      if (!c.startsWith(p) && c.includes(p) && !seen.has(c)) out.push({ input: c, command: c, isAlias: false });
    }
    return out.slice(0, limit);
  }
}
