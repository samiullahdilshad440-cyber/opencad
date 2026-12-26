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
  B: 'BLOCK', I: 'INSERT', BE: 'BEDIT', XR: 'XREF', IAT: 'IMAGEATTACH', ICL: 'IMAGECLIP', IAD: 'IMAGEADJUST', IM: 'IMAGE', TP: 'TOOLPALETTES', '?': 'HELP', DIV: 'DIVIDE', ME: 'MEASURE',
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

  /** Every command name the registry knows, sorted. */
  commandNames(): string[] { return [...this.commands].sort(); }

  /** The aliases that run a command (L for LINE…). */
  aliasesFor(command: string): string[] {
    const c = command.toUpperCase();
    return [...this.aliases].filter(([, v]) => v === c).map(([a]) => a).sort((a, b) => a.length - b.length || a.localeCompare(b));
  }

  /**
   * Commands that look like a mistyped name ("LNIE" → LINE): a small edit
   * distance (letters swapped, missing, extra or wrong) to a command or alias.
   */
  closest(raw: string, limit = 3): string[] {
    const s = raw.trim().toUpperCase().replace(/^['_.-]+/, '');
    if (s.length < 2) return [];
    const max = s.length <= 3 ? 1 : 2;
    const scored = new Map<string, number>();
    const consider = (name: string, command: string) => {
      if (Math.abs(name.length - s.length) > max) return;
      const d = editDistance(s, name);
      if (d <= max && d < (scored.get(command) ?? Infinity)) scored.set(command, d);
    };
    for (const c of this.commands) consider(c, c);
    for (const [a, c] of this.aliases) if (a.length >= 2) consider(a, c);
    // Only the closest matches: one letter off beats two.
    const best = Math.min(...scored.values());
    return [...scored].filter(([, d]) => d === best).sort((a, b) => a[1] - b[1] || (this.usage.get(b[0]) ?? 0) - (this.usage.get(a[0]) ?? 0) || a[0].length - b[0].length || a[0].localeCompare(b[0]))
      .slice(0, limit).map(([c]) => c);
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

/** Edit distance with swaps of neighbouring letters counted as one edit. */
export const editDistance = (a: string, b: string): number => {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[a.length]![b.length]!;
};
