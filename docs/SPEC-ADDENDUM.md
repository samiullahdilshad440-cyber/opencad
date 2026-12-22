# Spec addendum — gaps found in the original brief

The original brief is solid on UI parity and infrastructure. These items were
missing or under-specified; they are now part of the plan.

## Correctness & precision
- **Large-coordinate precision.** Real drawings sit at survey coordinates (e.g. 500000,4200000). GPU floats are 32-bit, so the renderer must use *relative-to-eye* (RTE) rendering: subtract the view origin in float64 on the CPU before upload. Without it, lines jitter at zoom. *(Done: per-chunk origins + float64 view-target offset in `CadRenderer`)*
- **Global tolerance policy.** One `EPS` (cad-core `math/vec.ts`), used consistently by intersection, trim and snap code.
- **Real 3D solids need a B-rep kernel.** Three.js meshes cannot do accurate UNION/SUBTRACT/FILLET on solids. Plan: **OpenCascade.js (WASM)** in a Web Worker for BOX…TORUS, EXTRUDE, REVOLVE, SWEEP, LOFT, PRESSPULL and booleans. Use mesh CSG only for previews. *(Phase 4 ships parametric primitives (`3DSOLID` = shape + 4×4 matrix) tessellated by `cad-core/solids/mesh.ts`. B-rep booleans are still to do.)*
- **Extrusions.** `EXTRUDE` makes a `PRISM` solid: a closed profile, ear-clip triangulated, any winding. Profiles with holes, and making openings by `SUBTRACT`, wait for the B-rep kernel. Until then, walls with openings are pieced together (see examples/README.md).
- **Dimensions and text.** `DIMLINEAR` currently creates exploded geometry, and `TEXT` is left-justified only. Associative DIMENSION entities, DIMSTYLE and text justification come next.
- **Tilted UCS.** Phase 4's UCS is restricted to the XY plane (origin + Z rotation). Full 3D UCS (ZA, X/Y rotation, Face, Object) needs 3D entity coordinates, which are planned together with the B-rep kernel.
- **Entity handles = DXF hex handles**, so DXF round-trips keep references stable.

## AutoCAD behaviours students will notice
- **Coordinate grammar:** `@x,y`, `@d<a`, `#x,y`, `*x,y`, `@`, direct distance entry, and the Dynamic Input relative default. *(Done: `commands/coords.ts`)*
- **Command semantics:** Enter/Space repeats the last command. ESC keeps the segments already drawn. In-command `Undo`. Keyword capitals as shortcuts (`eXit`). `_` / `-` / `'` prefixes. *(Done: `CommandEngine`)*
- **Selection model:** pickfirst (noun/verb), window vs crossing (left→right vs right→left drag), fence and lasso, `ALL`/`L`/`P`, Shift+click to remove, selection cycling, grips with multifunction menus.
- **Typed OSNAP overrides** at point prompts (`END`, `MID`, `NON`…), plus Tab cycling. *(Done)*
- **Tables:** text styles, dim styles, linetypes (`acad.lin` / `acadiso.lin` definitions, LTSCALE/PSLTSCALE), plot styles (CTB/STB), units (`UNITS`, architectural feet-inch input `5'6-1/2"`).
- **Templates:** `acad.dwt` / `acadiso.dwt` equivalents (default layers, styles, units), because tutorials start from them.
- **Paper space:** MVIEW, viewport scale lock, annotative scaling.

## Interop & legal
- **DWG:** reading and writing DWG needs the ODA SDK (commercial licence) or LibreDWG (GPLv3: run it only as a separate worker process, never bundled into the client). DXF is an open spec and is the primary interchange format. *(Phase 5: the worker talks to a converter service over HTTP (`DWG_CONVERTER_URL`). No converter ships in this repo, and DWG requests return 501 until one is configured.)*
- **DXF scope:** blocks/INSERT, dimensions, hatches and paper-space layouts are reported as skipped on import (with counts), because cad-core doesn't model them yet. DXF export is R12, the most widely readable version; newer AC10xx versions need those entity types first.
- **Trademark:** don't use "AutoCAD" in the product name or branding. Say "AutoCAD-style" or "compatible with AutoCAD tutorials" in descriptions.
- **Fonts:** SHX fonts are Autodesk assets. Ship open fonts (e.g. Hershey or LibreCAD's fonts) and map SHX names to them.

## Product & ops
- **Accessibility:** keyboard-only operation is natural for a CAD app, so make sure the ribbon and palettes are reachable. Add a high-contrast theme and screen-reader labels on panels.
- **i18n:** command names stay English (with the `_` prefix). The UI chrome is localisable.
- **Observability:** OpenTelemetry traces across api, worker and ws. Error reporting with drawing context scrubbed.
- **Data safety:** per-user quotas are still to do. IndexedDB recovery and snapshot-plus-op-log compaction were done in Phase 6 (see below).
- **Scripting (later):** a command-macro/script runner (`.scr` files) is cheap to add on top of `CommandEngine.submitText`, and tutorials use it.
- **Teaching aids:** a "tutorial mode" overlay that shows the typed command sequence. Shareable read-only embeds.

## Live collaboration: decisions and limits (Phase 6)
- **Merge model.** Conflicts are resolved per object with optimistic concurrency, not OT/CRDT inside an object. Two people changing different properties of the same line still conflict, and the later edit is undone. This is predictable and matches how CAD users think about objects. The selection locks make real clashes rare.
- **Scaling.** One process owns a room. Horizontal scaling needs sticky routing by project id (e.g. consistent hashing at the load balancer). Moving rooms between processes (hand-off on deploy) isn't built: a restart checkpoints and closes sockets with 1012, and clients reconnect.
- **Throughput.** Changes are saved by group commit, one transaction per batch of waiting changes per drawing. Measured numbers so far come only from the embedded dev database (see `load/README.md`). Postgres numbers are still to be measured.
- **Compression.** WebSocket permessage-deflate is off by default because it serialises sends under load. Big payloads (catch-up snapshots) go uncompressed; REST snapshot downloads are still gzipped.
- **Offline limits.**
  - Work started before the first connection draws handles in sequence, which can collide with a collaborator's. The server rejects such edits as conflicts instead of corrupting the drawing.
  - Very long offline sessions that touch objects others changed lose those edits, and the person is told.
  - Recovery records are per browser profile.
- **Not yet:** comments/markups, follow-mode (jump to someone's view), per-layer permissions, an activity feed, and sharing a live session via link.
