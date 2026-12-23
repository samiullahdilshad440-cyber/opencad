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

1. **Layout extras.** Paper space now works (see below), but there is no per-viewport layer freeze (VPLAYER), no 3D views inside viewports, no annotative scaling, and no polygonal clipping (a non-rectangular viewport clips to its bounding box).
2. **Plot fidelity.** Plot/PDF doesn't draw wide polylines, and there are no plot style tables (CTB) or named page setups.
3. **Attributes.** There are no ATTDEF or ATTEDIT, so title blocks and door tags can't hold editable fields. BURST explodes blocks only.
4. **Parametric constraints.** Geometric and dimensional constraints are not implemented, so the Parametric tab was removed.
5. **MTEXT editor.** There is no in-place rich text editor with mixed fonts, stacking or columns. Text is edited from the command line or Properties.
6. **External references and images.** There is no XREF, IMAGEATTACH or PDF underlay.
7. **DWG files.** Only DXF goes in and out; DWG needs a converter.
8. **Surfaces, meshes and 3D rendering.** 3D covers solids and booleans only.
9. **Customisation.** Aliases can be changed for the current session only (ALIASEDIT). There is no CUI, tool palettes or macro recorder.

## Paper space layouts (added after the review)

- Layout tabs come from the drawing. **+** adds a layout; double-click a tab to rename it. LAYOUT New, Copy, Delete, Rename, Set and ? work from the command line.
- The first visit to a layout creates a border, a title block (plain lines and text you can edit) and one viewport. The viewport frames the model at the largest standard scale that fits.
- MVIEW (MV) creates viewports by corners, Fit, 2, 3 or 4, or from a closed polyline (Object). It can also turn viewports ON/OFF and Lock them. VPORTS 1/2/3/4 works on a layout.
- Double-click inside a viewport, or use MSPACE (MS), to work in model space through it. Double-click outside or PSPACE (PS) returns to paper. The status-bar MODEL/PAPER button toggles between them.
- Viewport scale comes from the status-bar list (metric or architectural, depending on UNITS), VPSCALE, or `ZOOM 1/100xp`. Zoom and pan inside a viewport are saved to it. A locked viewport zooms the whole sheet instead.
- Viewports are objects on the no-plot VIEWPORTS layer. MOVE, STRETCH, COPY and ERASE work on them; SCALE scales the view with the window.
- CHSPACE moves objects between paper and model space, rescaling them through the viewport. PAGESETUP sets each layout's paper size and orientation.
- Plot/PDF/SVG on a layout tab plots the sheet 1:1 on its paper size, with each viewport's model content clipped to the viewport.

## Associative dimensions (added after the review)

- New dimensions attach to the object snaps they were drawn on (DIMASSOC=2, the default): line and arc endpoints, midpoints and centres, polyline vertices, points, circles and arcs for radius/diameter, and the intersection of two lines for angular dimensions.
- When that geometry is moved, stretched, rotated, scaled or edited in Properties, the dimension redraws with the new value in the same undo step.
- Erasing the geometry, or moving a dimension on its own, makes it non-associative. Properties shows Associative Yes/No.
- DIMREASSOCIATE (DRE) re-attaches dimensions, DIMDISASSOCIATE (DDA) detaches them, and DIMREGEN refreshes them all. DIMASSOC=1 makes new dimensions non-associative and 0 draws them exploded.
- Leaders don't attach to objects. Moving a dimension by typing a Position in Properties doesn't move its defining points.
