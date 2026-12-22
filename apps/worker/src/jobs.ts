/** Job contracts shared by apps/api (producer) and apps/worker (consumer). */
export const QUEUE_NAME = 'cad-jobs';

export type ExportFormat = 'dxf' | 'svg' | 'pdf' | 'dwg';

export interface ExportJobData {
  kind: 'export';
  userId: string;
  projectId: string;
  /** Object key of the gzip snapshot to export. */
  snapshotKey: string;
  format: ExportFormat;
  title: string;
  paper?: 'A4' | 'A3' | 'A2' | 'A1' | 'A0' | 'LETTER' | 'TABLOID';
  monochrome?: boolean;
}

export interface ImportJobData {
  kind: 'import';
  userId: string;
  projectId: string;
  uploadKey: string;
  filename: string;
  format: 'dxf' | 'dwg';
  /** Where the resulting snapshot is written. */
  outKey: string;
}

export type JobData = ExportJobData | ImportJobData;

export interface JobResult {
  /** Result object key (export file or imported snapshot). */
  key: string;
  filename: string;
  contentType: string;
  bytes: number;
  warnings: string[];
  stats?: Record<string, number>;
}

export type JobState = 'queued' | 'active' | 'completed' | 'failed';

export interface JobRecord {
  id: string;
  data: JobData;
  state: JobState;
  progress: number;
  attempts: number;
  result?: JobResult;
  error?: string;
  createdAt: number;
  finishedAt?: number;
}

/** An error that retrying cannot fix (bad input, unsupported format). */
export class PermanentJobError extends Error {
  readonly permanent = true;
}
export const isPermanent = (e: unknown): boolean => !!(e && typeof e === 'object' && 'permanent' in e && (e as PermanentJobError).permanent);
