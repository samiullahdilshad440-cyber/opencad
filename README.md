# OpenCAD (working name)

A free, browser-based 2D/3D CAD app for students following AutoCAD-style tutorials: same command aliases, command-line behaviour, OSNAP, layers and DXF interop.

> Not affiliated with Autodesk. "AutoCAD" is a trademark of Autodesk, Inc.

## Layout

```
apps/
  web/        React 19 + Vite shell (Phase 3)
  api/        Fastify REST API (skeleton; full build in Phase 5)
  worker/     BullMQ export/convert worker (Phase 5)
packages/
  cad-core/   Pure-TS kernel: entities, R-tree, OSNAP, command engine, undo/redo, modify solvers
  protocol/   Zod schemas: entities, doc ops, WebSocket messages, REST contracts
  renderer/   WebGL2/three.js renderer: chunked GPU batches, View3 camera, visual styles, 3D picking (Phase 4)
infra/        docker-compose (Postgres 16, Redis 7, MinIO) + bootstrap SQL
docs/         SPEC-ADDENDUM.md: gaps found in the original brief
```

## Commands

```bash
pnpm install
pnpm test          # all unit tests (turbo builds dependencies first)
pnpm typecheck
pnpm build
pnpm infra:up      # Postgres, Redis, MinIO (needs Docker)
pnpm --filter @opencad/web dev   # http://localhost:5174 (PORT env overrides)
pnpm --filter @opencad/api dev
```

## What works now (Phase 4: renderer, 3D views, primitives)

`packages/renderer` draws the drawing with WebGL2 through three.js. The Canvas2D drawing code is gone.

- **GPU batching.** Entities are tessellated into instanced line quads: one record per segment, 7 float32 + 8 uint8. Records are grouped into spatial chunks of about 1,500 entities. An edit re-tessellates only the chunk it touches, and rebuilds are time-sliced at about 10 ms per frame. Text is drawn with a glyph atlas and instanced quads.
- **Precision.** Each chunk stores float32 offsets from its own origin. The chunk's model matrix is computed in float64 relative to the view target, so drawings at survey coordinates (500000, 4200000) don't jitter.
- **Adaptive LOD.** Curves are tessellated to a 0.25 px chord error. After 150 ms with the view idle, visible chunks that are too coarse or too dense are re-tessellated. Text smaller than 2 px draws as a baseline. Off-screen chunks are culled.
- **Linetypes and lineweights in the shader.** ISO DASHED / HIDDEN / CENTER / PHANTOM / DASHDOT / DOT / DIVIDE are scaled by LTSCALE, and patterns finer than 4 px draw solid. LWT and TRANSP toggles are shader uniforms, so changing them needs no rebuild. In layouts, ACI 7 draws black on paper.
- **Visual Styles (`VS`, or the `[2D Wireframe]` menu):** 2D Wireframe, Wireframe, Hidden, Shaded, Shaded with Edges, Conceptual, Realistic and X-Ray. Curved solids get view-dependent silhouettes in Hidden, Shaded with Edges and Conceptual.
- **ViewCube:**
  - Click any face, edge or corner (26 directions) to look from there; the view animates.
  - Drag the cube to orbit. Home goes to SW Isometric. The compass ring shows N/E/S/W.
  - Right-click menu: Parallel / Perspective and Plan View.
- **Navigation Bar:** Pan, Zoom Extents, Orbit and Free Orbit. Walk/Fly is marked as coming later.
- **Viewport label menus** `[-][Top][2D Wireframe]`: ViewCube and Navigation Bar toggles, the 10 standard views, Parallel/Perspective, and visual styles.
- **3D navigation:**
  - `3DORBIT` (`3DO`) and `3DFORBIT` (`3DF`).
  - Shift+wheel-drag orbits; Ctrl+Shift+wheel-drag is a free orbit.
  - `-VIEW` presets, `PLAN` and `PERSPECTIVE`.
  - Zoom keeps the point under the cursor fixed, in both parallel and perspective views.
- **3D primitives** with AutoCAD prompts:
  - `BOX`, `WEDGE`: Center, Cube, Length.
  - `CYLINDER` (`CYL`): 3P, 2P.
  - `CONE`: Top radius.
  - `SPHERE`.
  - `PYRAMID`: Sides, Inscribed/Circumscribed.
  - `TORUS`.
  - Height accepts 2Point. Solids move, copy, rotate, scale, mirror, erase and undo like any other object. Properties shows the solid type, position and volume.
- **UCS:** `UCS` supports 3-point, World, Previous and Z rotation (an XY-plane UCS). Typed coordinates are read in the UCS; prefix `*` for WCS. Ortho, polar, grid snap and the coordinate readout follow the UCS. The crosshair and UCS icon are projected axes, so they also work in 3D views.
- **Picking in 3D views** uses projected chunk/entity boxes and screen-space segment distance. Plan views keep the R-tree path.
- **Benchmark:** `pnpm --filter @opencad/renderer test` tessellates 100k entities (333k segments) in about 0.4 s. In the browser, 100k entities render at about 2.6 ms of CPU per frame.

## Phase 3: web shell

`apps/web` is the browser app, a dark CAD workspace in the style of current desktop CAD tools. All icons are original.

- **Title bar:** application menu (New / Open / Save / Save As), Quick Access Toolbar and workspace switcher (Drafting & Annotation / 3D Modeling). Drawing file tabs.
- **Ribbon:** Home, Insert, Annotate, Parametric, View, Manage, Output, Collaborate and Express Tools tabs. Tooltips show the command name and its alias. Buttons for features that come later are labelled "coming soon".
- **Command line:**
  - Floating, with history; F2 expands it.
  - AutoComplete with Tab and arrow keys.
  - Prompt keywords are clickable.
  - Typing anywhere goes to the command line; Enter or Space submits, Esc cancels.
- **Dynamic Input:** a cursor tooltip shows the prompt, distance and angle, and echoes what you type.
- **Viewport:**
  - Wheel zoom, middle-drag pan and right-click as Enter.
  - Pick selection and window/crossing selection, with grips.
  - OSNAP markers with labels, polar and ortho tracking, an adaptive grid and the UCS icon.
  - Model and Layout tabs (A3 sheet, title block and viewport).
- **Status bar:** live coordinates and GRID / SNAP / ORTHO / POLAR / OSNAP / OTRACK / DYN / LWT / TRANSP toggles. The F-keys work the same way: F3, F7, F8, F9, F10, F11, F12.
- **Layer Properties Manager (`LA`):** a virtualized list. You can create, delete, rename and set the current layer, and change on/freeze/lock/plot, color, linetype, lineweight and transparency.
- **Properties palette (Ctrl+1):** type filter, editable General and Geometry rows, *VARIES* handling, and the current properties when nothing is selected.
- **Files:** save and open `.ocad` JSON (schema-validated, 200 MB limit). Unsaved-changes guard.
- **Architecture:** geometry never enters React. A single `ViewController` owns the canvas, the rAF loop and pointer handling, and writes coordinates and tooltips straight to the DOM. Zustand holds UI state plus a `docVersion` counter. In dev builds, `window.__opencad` exposes the store for E2E tests.

## Phase 1 and 2: core

`packages/cad-core` is a UI-agnostic drawing database plus a command engine. Tests drive it exactly the way a user types:

```ts
const { doc, engine } = createSession();
for (const t of ['L', '0,0', '@100,0', '@50<90', 'C']) engine.submitText(t);   // closed triangle
```

- **Commands:** LINE, XLINE, RAY, CIRCLE (center-radius / D / 2P / 3P), ARC (3P / Center), PLINE (lines, tangent arcs, Close, Length, Undo), RECTANG (incl. Dimensions), POLYGON (Inscribed / Circumscribed / Edge), POINT, ERASE, MOVE, COPY (multiple), ROTATE (Copy / Reference), SCALE (Reference), MIRROR, OFFSET (distance / Through), TRIM (Quick mode, lines/arcs/circles), EXTEND (lines), FILLET (lines, radius), UNDO / U / REDO, ORTHO / SNAP / GRID, -LAYER, DIST, ID, ZOOM / PAN / REGEN (handed off to the view host).
- **Aliases:** the full acad.pgp-style alias set, plus `_`, `-` and `'` prefixes. AutoComplete learns from usage. Aliases without an implementation yet say so clearly.
- **Input:** `x,y`, `@dx,dy`, `d<a`, `@d<a`, `#x,y`, `@`, direct distance entry, Enter repeats the last command, ESC keeps finished work, keyword shortcuts, ORTHO.
- **OSNAP:** END, MID, CEN, GCE, NOD, QUA, INT, APP, EXT, INS, PER, TAN, NEA, PAR, with OSMODE bit values, typed overrides and ranked candidates for Tab cycling. Polar tracking and grid snap helpers.
- **Document:** invertible ops (the same vocabulary used for undo, WebSocket sync and the revision log), transactional undo groups, batched change events, R-tree index, layer rules (locked, frozen, current, layer 0), JSON snapshots.
