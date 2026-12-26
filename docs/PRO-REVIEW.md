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

1. **DWG files.** Only DXF goes in and out, and this won't change inside the browser. DWG is a closed binary format that changes with each release. There is no free reader or writer with a licence that fits this project and runs in a browser. The realistic route is a server-side converter, for example the ODA File Converter, which has its own licence terms. Until then, save as DXF from the other program.
2. **Surfaces and rendering.** There are no NURBS or procedural surfaces (SURFACE, NETWORK, PLANESURF), and no materials, lights or RENDER. Mesh editing is whole-object only: you can't pick and move single mesh faces, edges or vertices, and there is no crease or split.
3. **PDF underlays.** IMAGEATTACH covers raster pictures, but PDFATTACH doesn't exist. A workaround is to export the PDF page as a PNG or JPEG and attach that.
4. **Shaded plots.** Each layout viewport can have its own visual style on screen, but plots and PDFs of 3D viewports show 2D geometry in projection and solids as their edges, without shading or hidden-line removal.
5. **Parametric gaps.** There is no smooth (G2) constraint and no dynamic blocks. The solver applies constraints in repeated passes until they all hold. It does not solve one system of equations, so a few over-constrained or circular set-ups settle on a compromise instead of reporting a conflict.
6. **Text gaps.** MTEXT has no dynamic (auto-height) columns and no automatic renumbering when you insert a list item. Fields cover dates, the file name, the layout name, system variables and object area, length, perimeter, radius and diameter, and update with UPDATEFIELD (not automatically on save or plot). DXF export writes MTEXT as plain lines of text.
7. **Interface customisation.** You can add your own ribbon tab, but the standard ribbon tabs and menus can't be rearranged.

## Help for beginners (added after the review)

- F1, HELP, ? or the ? button in the title bar opens Help. It has a Getting started guide (running commands, typing points, snaps, selecting, viewing, layers and printing) and a searchable list of every command with its aliases, what it does and where it is on the ribbon. Pressed during a command, it opens at that command.
- A mistyped command suggests the closest ones ("Unknown command "LNIE". Did you mean LINE?").
- Wrong input explains what the prompt accepts, e.g. "Invalid point. Click in the drawing, or type x,y (10,20), @dx,dy … or @distance<angle (@100<45)", and lists the options when an option is mistyped.
- "Decide later" in Drawing Recovery no longer asks again on every start. The command line says when recovered drawings are waiting, and DRAWINGRECOVERY opens the list.

## Viewport visual styles (added after the review)

- Inside a layout viewport (MSPACE), VSCURRENT or the [visual style] menu sets that viewport's own style, so one viewport can be shaded Conceptual while another shows a 2D wireframe plan. The style is saved with the viewport.

## Clickable constraint badges (added after the review)

- Select constrained objects to see their constraint badges. Click the × on a badge to delete that constraint (undo brings it back). Click a dimensional badge (d1=80) to type a new value or formula. Click a geometric badge to select every object that constraint ties together.

## MTEXT lists and fields (added after the review)

- The text editor has Bulleted, Numbered and Lettered list buttons. Lists use a hanging indent, so wrapped lines line up with the text, and they are stored in standard MTEXT paragraph codes.
- FIELD places text that fills itself in: the date (any format), the file name, the layout name, a system variable, or an object's area, length, perimeter, radius or diameter (with a conversion factor such as 0.000001 for mm² to m²). The text editor's Field menu inserts date, file name and layout fields. UPDATEFIELD refreshes them after the drawing changes.

## Custom ribbon tab (added after the review)

- CUI → Ribbon builds your own ribbon tab: name it, then add panels and buttons for any command, alias or recorded action macro. Buttons can be reordered and removed. The tab is kept in this browser.

## 3D views in layout viewports (added after the review)

- Double-click into a viewport (or MSPACE) and use the ViewCube, -VIEW (SWiso, Front…), PLAN or 3DORBIT: the viewport keeps that view direction. The ViewCube is shown while you work inside a viewport.
- The view turns about the model point at the viewport's centre, and ZOOM Extents fits the model as seen in that direction.
- Plots and PDFs of a layout show each viewport in its own view direction. Circles and arcs become the correct ellipses in an isometric viewport.

## MTEXT columns (added after the review)

- MTEXT Columns (Static) sets the number of columns, the gutter and the column height. The first corner and opposite corner give one column's width and height.
- In the text editor, Columns, Gutter and Column height can be changed later. Text flows down the first column and then into the next; the last column takes whatever is left.

## Mesh modelling (added after the review)

- MESH draws Box, Cone, Cylinder, Pyramid, Sphere, Wedge or Torus mesh objects with the same prompts as the solid primitives.
- MESHSMOOTH turns 3D solids into meshes. MESHSMOOTHMORE and MESHSMOOTHLESS change the smoothness level (0–4); smoothing uses Catmull–Clark subdivision, so a box mesh rounds into a pillow shape.
- MESHREFINE makes the smoothed faces the new editable faces. CONVTOSOLID turns a closed mesh back into a 3D solid, which then works with UNION, SUBTRACT and INTERSECT.
- REVSURF revolves a line, arc, circle or polyline about an axis line into a mesh, with SURFTAB1 divisions around and SURFTAB2 along arcs. Open surfaces are shaded on both sides.
- The 3D Modeling workspace has a Mesh ribbon tab. Properties shows the face count and the smoothness level.

## Keyboard shortcuts (added after the review)

- CUI (Manage tab → Keyboard Shortcuts) assigns any key combination with Ctrl, Alt or Shift, or F1–F12, to a command, alias or action macro. Press "Press keys", press the combination, type the command and click Assign.
- Your shortcuts take precedence over the built-in ones, and the dialog warns when one replaces a built-in shortcut. They are kept in this browser.

## Annotative scaling (added after the review)

- Text styles and dimension styles can be **Annotative** (STYLE / -STYLE Annotative, DIMSTYLE ANnotative, or the checkboxes in their dialogs). Annotative text is given at its paper height, for example 2.5 mm.
- The status bar has the annotation scale list (CANNOSCALE) and an **A** button that shows objects at every scale or only at the current one (ANNOALLVISIBLE).
- An annotative object keeps one version per scale. Each layout viewport shows the version for its own scale, so the same note reads 2.5 mm on paper in a 1:50 and a 1:100 viewport. Plots match the screen.
- OBJECTSCALE adds or removes scales on chosen objects, and makes ordinary text and dimensions annotative. ANNOAUTOSCALE adds the new scale to annotative objects when you change scale. ANNOSTATUS lists what is set.

## Rich MTEXT (added after the review)

- The text editor has a formatting bar: **B**, *I*, underline, overline, colour, height, stacked fraction and symbols. Each one wraps the selected text, and a preview shows the result.
- The codes are AutoCAD's, so text typed at the command line or read from DXF works too: `{\f…|b1|i1;…}`, `\L…\l`, `\O…\o`, `\C1;`, `\H1.5x;`, `\S1/2;` (also `^` for tolerances and `#` for diagonal fractions), `\P`, `\~`.
- Bold, italic, colour, height changes and stacks can be mixed inside one MTEXT object. Words wrap using the real width of each glyph. Screen, PDF and SVG show the same thing.

## Images (added after the review)

- IMAGEATTACH (IAT) attaches a PNG, JPEG, GIF, WebP or BMP picture. You place it with an insertion point, a width and a rotation. The picture is stored inside the drawing (re-encoded as JPEG, at most 4096 px), so it goes wherever the file goes.
- IMAGECLIP (ICL) clips an image to a rectangle or polygon, and Delete removes the clip. IMAGEADJUST (IAD) sets the fade. IMAGEFRAME 0/1/2 hides the frames, shows and plots them, or shows them without plotting them. IMAGE (IM) lists, attaches and detaches pictures.
- MOVE, ROTATE, SCALE, MIRROR, COPY and grips work on images. Images plot to PDF and SVG with their clip and fade.

## More parametric tools (added after the review)

- New geometric constraints: GCTANGENT (line–circle, circle–circle, arcs), GCCOLLINEAR and GCSYMMETRIC (two points mirrored about a line).
- New dimensional constraints: DCHORIZONTAL, DCVERTICAL, DCLINEAR (pick the direction) and DCANGULAR (between two lines, in degrees).
- **Formulas.** Any constraint value can be an expression of other parameters, for example `d2 = d1/2` or `ang1 = width/4 + 10`. You can use + − × ÷, ^, brackets, pi and the functions sin, cos, tan (in degrees), sqrt, abs, round, min, max and more. PARAMETERS New adds a user parameter, Edit changes any value or formula, Delete removes one, and List shows them all. When you change one parameter, every formula that uses it updates and the drawing re-solves in one undo step.
- A **Parametric** ribbon tab holds all the constraint tools. Badges show formulas as `fx:d2=35`.

## Action recorder and tool palettes (added after the review)

- ACTRECORD starts recording commands, typed answers, picks and selections. ACTSTOP saves them as a named macro, which plays when you type its name or use ACTPLAY. Each replayed command is its own undo step. ACTMANAGER lists, renames and deletes macros. Macros are saved in the drawing.
- TOOLPALETTES (TP, Ctrl+3) opens a palette with these tabs:
  - **Draw**, **Modify** and **Annotate** tools.
  - **Blocks**: the drawing's blocks; click one to insert it.
  - **Actions**: Record and Stop buttons and your macros.
  - **My Tools**: any commands or macros you add. They are kept in this browser.
- The Manage tab has an Action Recorder panel.

## ViewCube fix

- The ViewCube no longer shows upside down after switching layouts or reopening a drawing. It redraws whenever its canvas is replaced.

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

## Attributes (added after the review)

- ATTDEF (ATT) creates attribute definitions with Invisible, Constant and Preset modes, a tag, a prompt and a default value. A standalone definition shows its tag.
- BLOCK keeps the definitions. INSERT asks for each value ("Enter attribute values"), unless ATTREQ is 0, in which case it uses the defaults.
- Double-click a block reference, or run ATTEDIT (ATE) or EATTEDIT, to change the values in a dialog. OK applies every change as one undo step. -ATTEDIT edits from the command line one at a time, or does a global find-and-replace filtered by block, tag and value with wildcards.
- ATTDISP Normal/ON/OFF (ATTMODE) controls visibility. ATTSYNC brings references up to date after a block definition changes, keeping their values.
- The Properties palette shows one editable row per tag for a reference, and Tag/Prompt/Default for a definition. TEXTEDIT edits definitions too.
- EXPLODE keeps the definitions; BURST turns the values into plain text. DXF export writes the values as text.

## Grip editing (added after the review)

- Click a grip on a selected object to make it hot (red). The object stretches with a live preview; click or type a point to place it.
- Press Enter (or Space) to cycle STRETCH → MOVE → ROTATE → SCALE → MIRROR. The options are Base point, Copy (keeps the original, repeatable), Undo and eXit.
- Grips follow AutoCAD's: line ends and midpoint; circle centre and quadrants (a quadrant sets the radius); arc ends, midpoint and centre; polyline vertices and segment midpoints; ellipse centre and axis ends; dimension definition points and text.
- Each grip edit is one undo step, and the selection stays after it.

## Plot fidelity (added after the review)

- Wide polylines (PLINE Width/Halfwidth, tapered segments, donuts) plot as filled outlines in PDF and SVG, matching the screen.
- Plot style tables: acad.ctb (object colours), monochrome.ctb, grayscale.ctb and screening 50%.ctb. Choose one in the Export dialog, or per layout with PAGESETUP STyle; a layout plots with its own table by default.
- Named page setups: PAGESETUP SAve stores a layout's paper, orientation and plot style under a name; Restore applies it to another layout; Delete and ? manage the list.

## Layout extras (added after the review)

- VPLAYER freezes or thaws layers in chosen viewports only (All, Select, Current, eXcept current), so one sheet can show the same model with different layers. Plots honour it, and frozen layers can't be picked through that viewport.
- Polygonal viewports: MVIEW Polygonal draws one, VPCLIP clips an existing viewport to a picked polygon or a closed polyline, and VPCLIP Delete restores the rectangle. Screen, PDF and SVG all clip to the shape, and the model stays put on the sheet.

## Also added

- **MTEXT editor.** MTEXT is now one object with paragraphs, wrapping to its frame. A text editor opens while you place it and when you double-click it, with Height, Width, Justify and Line spacing. At the command line, `\P` starts a new paragraph.
- **Parametric constraints.** Geometric: GCHORIZONTAL, GCVERTICAL, GCPARALLEL, GCPERPENDICULAR, GCCOINCIDENT, GCCONCENTRIC, GCEQUAL and GCFIX (or GEOMCONSTRAINT, GCON). Dimensional: DCALIGNED, DCRADIUS and DCDIAMETER (or DIMCONSTRAINT, DCON), named d1, rad1, dia1, and edited with PARAMETERS or by re-running the command. Constraints are kept in the drawing and re-applied after every edit in the same undo step; associative dimensions then follow. Selected objects show small badges (H, V, ∥, ⊥, =, d1=70 …). CONSTRAINTBAR lists constraints and DELCONSTRAINT removes them.
- **External references.** XATTACH attaches a .dxf or .ocad drawing as a reference that remembers its file. XREF ? lists references, Reload re-reads the file (every copy updates), Detach removes it and Bind makes it an ordinary block. BEDIT refuses to edit a reference. The browser can't watch files, so Reload asks you to pick the file again.
- **Customisation.** ALIASEDIT changes are saved in the browser and come back next time. ALIASEDIT Custom lists your changes and Reset restores the built-in aliases.
