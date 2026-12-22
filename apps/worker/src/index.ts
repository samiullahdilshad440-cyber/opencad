/**
 * Phase 5: BullMQ worker for DXF/SVG/PDF export, DXF import validation and
 * DWG conversion. DWG never runs in the browser: the client uploads, this
 * worker converts via an isolated container (ODA File Converter or LibreDWG —
 * mind LibreDWG's GPLv3 if linked; run it as a separate process), and returns
 * a DXF/JSON snapshot through S3.
 */
export const QUEUES = { export: 'cad-export', import: 'cad-import', thumbnail: 'cad-thumbnail' } as const;
