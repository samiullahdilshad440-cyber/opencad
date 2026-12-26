# OpenCAD (working name)

A free, browser-based 2D/3D CAD app for students following AutoCAD-style tutorials: same command aliases, command-line behaviour, OSNAP, layers and DXF interop.

> Not affiliated with Autodesk. "AutoCAD" is a trademark of Autodesk, Inc.

## Layout

```
apps/
  web/        React 19 + Vite shell (Phase 3)
  api/        Fastify REST API: auth, projects, versioned snapshots, RBAC, rate limits, jobs (Phase 5); live rooms over WebSockets (Phase 6)
  worker/     Export/import job processors, object storage, BullMQ worker (Phase 5)
packages/
  cad-core/   Pure-TS kernel: entities, R-tree, OSNAP, command engine, undo/redo, modify solvers
  protocol/   Zod schemas: entities, doc ops, WebSocket messages, REST contracts
  renderer/   WebGL2/three.js renderer: chunked GPU batches, View3 camera, visual styles, 3D picking (Phase 4)
  cad-io/     DXF read/write, SVG and PDF writers; pure TS, runs in the browser and the worker (Phase 5)
e2e/          Playwright end-to-end tests (Phase 6)
load/         k6 load tests and their results (Phase 6)
infra/        docker-compose (Postgres 16, Redis 7, MinIO)
docs/         SPEC-ADDENDUM.md: gaps found in the original brief
```

## Commands

```bash
pnpm install
pnpm test          # all unit tests (turbo builds dependencies first)
pnpm typecheck
pnpm build
pnpm infra:up      # Postgres, Redis, MinIO (needs Docker)
pnpm --filter @opencad/web dev     # http://localhost:5174 (PORT env overrides); proxies /v1 to the API
pnpm --filter @opencad/api dev     # http://127.0.0.1:4000; runs with no Docker at all (see below)
pnpm --filter @opencad/worker dev  # only needed when REDIS_URL is set
pnpm e2e           # Playwright: starts its own API (throwaway data) and web server, drives system Chrome
```

## Example: a 10 marla house from the command line

[`examples/`](examples/README.md) has a 40' × 68' double-storey house: two plans with dimensions in feet-inches, plus an extruded 3D model. It is made entirely from typed commands. Run it with `SCRIPT`; `packages/cad-core/test/house.test.ts` checks it.

Commands added for it:
- **Units and variables:** `UNITS` (architectural feet-inch input and output), `SETVAR` (or type a variable name such as `ELEVATION` or `DIMSCALE`).
- **Annotation:** `TEXT`, `DIMLINEAR`.
- **3D:** `EXTRUDE` for closed profiles.
- **Utilities:** `SCRIPT`, and wildcards in `-LAYER`.

## Phase 6: live collaboration, offline recovery, E2E and load tests

**Working together.** Saving a drawing to the cloud makes it live. Everyone who opens it joins one room on the API (`GET /v1/projects/:id/live`, a WebSocket opened with a one-time ticket from `POST …/live-ticket`). The room works like this:
- **Changes.** Edits are sent as the same whole-object ops undo uses. The server orders them, saves each group to `live_ops`, and only then ACKs and broadcasts. Every ~20 s, and when the last person leaves, the log becomes a normal revision, so Versions, exports and REST keep working.
- **Conflicts.** First writer wins, per object. Edits to different objects never conflict. If two people change the same object at once, the later one is undone on their screen with a message, and their undo history for that object is cleared.
- **Locks and presence.** Selecting objects locks them for others; they show a dashed box in your colour and can't be picked. Other people's cursors and current commands are drawn with their names, and the account area shows avatars.
- **Handles.** Each person draws from their own block of handles, so new objects never collide.
- **What's shared.** Units, text size and dimension variables are shared. The current layer, ORTHO, OSNAP and similar stay personal.
- **Permissions and REST.** Viewers follow along read-only. While a room is active, REST saves get `409 LIVE_SESSION`; Ctrl+S checkpoints the room instead.

**Offline.** If the connection drops you keep drawing ("Offline — N changes waiting"). On reconnect the client resends what the server hasn't confirmed; client ids and sequence numbers stop duplicates. Unconfirmed edits and unsaved local drawings are also written to IndexedDB. After a crash or closed tab, **Drawing Recovery** offers them back: *Restore & sync* replays cloud edits on top of whatever others did meanwhile. Production builds register a service worker, so the app shell loads with no network.

**Tests.**
- `pnpm e2e` runs 7 Playwright tests in real Chrome: typed drafting and undo, feet-inch input, the house script with a 3D screenshot check, two people editing one drawing (share, both directions, cursors, locks, undo), going offline and back, Drawing Recovery after closing a tab, and recovering an unsaved local drawing.
- The load scenarios and current numbers are in [`load/`](load/README.md).

Settings: `LIVE_CHECKPOINT_MS` (20000), `LIVE_CHECKPOINT_OPS` (500), `LIVE_WS_DEFLATE` (off), `RATE_LIMIT_SCALE` (1; load-test environments only). Rooms live in one API process: with several instances, route each project's socket to one of them (sticky by project id). A second writer is refused by the `live_seq` guard rather than forking the history.

## Phase 5: API, storage, jobs

Run the web app and the API side by side and the **Sign in** button in the title bar works. Every backing service has a production adapter and a local fallback, so the API runs on a laptop with nothing installed:

| Concern | Production (env set) | Local fallback |
|---|---|---|
| Database | Postgres (`DATABASE_URL`) | Embedded Postgres via PGlite in `apps/api/.data/pg` |
| Rate limits + cache | Redis (`REDIS_URL`) | In memory, same token-bucket algorithm |
| Objects (snapshots, exports, uploads) | S3/MinIO (`S3_BUCKET`, presigned URLs) | `apps/api/.data/objects`, HMAC-signed `/v1/files` links |
| Jobs | BullMQ + `apps/worker` processes (`REDIS_URL`) | Same processors, run in the API process |

Production refuses to start without `DATABASE_URL`, `REDIS_URL`, `S3_BUCKET` and 32+ character secrets.

- **Auth.** E-mail + password (scrypt). The access JWT lasts 15 minutes and lives only in memory. The refresh token is an HttpOnly, SameSite=Strict cookie scoped to `/v1/auth`, rotated on every use. Replaying an old refresh token revokes the whole session family. Google sign-in uses OIDC with PKCE, `state` and `nonce`, checked against Google's keys; it turns on when `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` are set.
- **CSRF.** API calls authenticate with the bearer header only, so cookies never authorize them. The two cookie endpoints (refresh, logout) also require `X-Requested-With: opencad` and a same-site `Origin`.
- **RBAC.** Roles are owner, editor and viewer. Non-members get 404, so project ids don't leak. Viewers can read and export; editors can also save and rename; only owners can share and delete.
- **Versioned saves.** `PUT /v1/projects/:id/snapshot` needs `If-Match: "<id>.<rev>"`. A stale tag gets 412, so two tabs can't overwrite each other. Every save is an immutable gzip snapshot. `GET` supports `If-None-Match`/304 and serves the stored gzip as-is. Restoring an old version saves it as a new one.
- **Rate limits.** Token buckets, per IP for auth and per user (×3 for the pro tier) elsewhere:
  - auth: 10/min
  - autosave: burst 30, 120/min
  - export and import: burst 5, 20/h
  - default: 300/min

  Over the limit, the API returns `429` with `Retry-After` and `RateLimit-*` headers.
- **Jobs.** `POST /v1/exports` (DXF/SVG/PDF) and `POST /v1/imports` (DXF upload) return 202 with a job id. Follow a job with `GET /v1/jobs/:id` or as Server-Sent Events from `/v1/jobs/:id/events`. Transient failures retry with exponential backoff; bad input fails at once.
- **Upload safety.** The file type comes from the content, not the extension or MIME type. Uploads are capped at 50 MB, binary DXF is rejected, and decompression is capped at 256 MB, which stops zip bombs. The DWG reader/writer sits behind an HTTP boundary (`DWG_CONVERTER_URL`) and returns 501 when that isn't configured.
- **Headers.** API responses send `default-src 'none'` CSP, `nosniff`, `DENY` framing, `no-referrer`, `no-store`, and HSTS in production. File downloads are `attachment` with a `sandbox` CSP.
- **Web app.**
  - Sign in/up, cloud drawings list, Save to cloud.
  - Autosave 2.5 s after the last edit, with a status in the title bar.
  - Conflict banner when another tab saved first.
  - Version history with restore, sharing by e-mail, and an export dialog for in-browser or queued server export.
  - The last cloud drawing reopens after a reload.
  - `DXFIN`, `DXFOUT`, `EXPORTPDF`, `EXPORTSVG` work offline in the browser through cad-io. `EXPORT`/`PLOT` open the dialog; `CLOUDOPEN`, `VERSIONS` and `SHARE` open the cloud dialogs.
- **cad-io.**
  - The DXF reader handles R12 to 2018 ASCII: LINE, CIRCLE, ARC, POINT, TEXT, MTEXT, LWPOLYLINE, POLYLINE, ELLIPSE, SPLINE (as a polyline), RAY, XLINE, the LAYER table, true color, transparency, and OCS-mirrored arcs. Anything unsupported is counted and reported, never dropped silently.
  - The DXF writer produces R12.
  - The SVG writer exports at 1:1 in mm.
  - The PDF writer is hand-written: vector output, Bézier arcs, dashes, and lineweights in mm, fit to A4–A0/Letter/Tabloid.
- **Tests.** 34 API tests (auth, rotation and reuse, CSRF, OIDC with a local key set, RBAC matrix, ETag/412/304, rate limits, export/import jobs, upload sniffing, zip bomb), 7 worker tests and 5 cad-io tests.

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

## Licence

OpenCAD is free and open source under the [MIT License](LICENSE): anyone may use, copy, change and share it, including for school and commercial work. The libraries it uses are MIT or Apache-2.0 licensed.
