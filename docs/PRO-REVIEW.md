# OpenCAD: professional user review

I reviewed OpenCAD as a working draftsperson would use it every day: drawing, editing, dimensioning, managing layers, and cleaning up and handing over drawings. This page lists what was missing, what has been added, and what is still left.

## Fixed in this round

| Area | Problem | Now |
|---|---|---|
| Dimensions | Each dimension came apart into loose lines and text, so one click could not move, erase or edit it | A dimension is one object (anonymous `*D` block that keeps its measurement). EXPLODE splits it; `DIMASSOC 0` keeps the old behaviour |
| Dimension chains | No baseline or continued dimensions | DIMBASELINE (DBA) and DIMCONTINUE (DCO); spacing comes from DIMDLI |
| Editing annotation | No way to change existing text or dimension text | TEXTEDIT / DDEDIT (ED). Double-click text or a dimension to edit it; `<>` is the measured value. The Properties palette shows "Dimension", the measurement and a text override |
| Selection | Only picks, windows, ALL, Last and Previous | Window, Crossing, Fence, WPolygon, CPolygon, BOX, Remove, Add, Undo, Group, SIngle, Multiple. Shift+pick removes an object from the set |
| Bulk selection | — | QSELECT (by type, layer, colour or linetype, with wildcards), SELECTSIMILAR, FIND (find and replace) |
| Groups | — | GROUP and UNGROUP (G); picking one member selects the whole group (PICKSTYLE) |
| Layer tools | Only the layer dialog | LAYISO/LAYUNISO, LAYOFF, LAYFRZ, LAYLCK/LAYULK, LAYON, LAYTHW, LAYMCUR, LAYMCH, LAYCUR, LAYDEL, plus a Layer Tools ribbon panel |
| Everyday edits | — | OOPS, ALIGN (AL), COLOR, CHPROP, CHANGE, SCALETEXT, OVERKILL (delete duplicates), REVCLOUD |
| Express tools | Ribbon buttons answered "Unknown command" | BURST, NCOPY, EXTRIM (cookie-cutter trim), MSTRETCH, TCOUNT (auto-number) |
| Tables | TABLE button did nothing | TABLE builds a grouped title, header and cell grid; double-click a cell to type in it |
| Drawing health | — | AUDIT (finds and fixes bad layers, degenerate objects, missing blocks and stale groups), STATUS, LIMITS, TIME, CAL |
| Clipboard | — | COPYBASE and PASTEBLOCK |
| Interface | Ribbon buttons for features that don't exist (constraints, surfaces, mesh, CUI, action recorder, DWG compare) | Those buttons are removed. Every ribbon button now runs a working command. UCSICON on/off, ALIASEDIT and PAGESETUP were added |

## Still missing (ranked by how much a professional would miss it)

1. **Real paper-space layouts.** The layout tabs show a static paper preview. There are no scaled viewports, VPORTS/MVIEW, or per-viewport layer freeze. This is the biggest remaining gap for drawings that go to print.
2. **Plot fidelity.** Plot/PDF doesn't draw wide polylines, and there are no plot style tables (CTB) or named page setups.
3. **Associative dimensions.** Dimensions keep their measurement, but they don't update when the geometry they measure moves (stretching both together works).
4. **Attributes.** There are no ATTDEF or ATTEDIT, so title blocks and door tags can't hold editable fields. BURST explodes blocks only.
5. **Parametric constraints.** Geometric and dimensional constraints are not implemented, so the Parametric tab was removed.
6. **MTEXT editor.** There is no in-place rich text editor with mixed fonts, stacking or columns. Text is edited from the command line or Properties.
7. **External references and images.** There is no XREF, IMAGEATTACH or PDF underlay.
8. **DWG files.** Only DXF goes in and out; DWG needs a converter.
9. **Surfaces, meshes and 3D rendering.** 3D covers solids and booleans only.
10. **Customisation.** Aliases can be changed for the current session only (ALIASEDIT). There is no CUI, tool palettes or macro recorder.
