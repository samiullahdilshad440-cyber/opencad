import { z } from 'zod';

/** REST contracts shared by apps/api and apps/web. */
export const RoleSchema = z.enum(['owner', 'editor', 'viewer']);
export const UnitsSchema = z.enum(['mm', 'cm', 'm', 'in', 'ft']);

export const ProjectSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(200),
  units: UnitsSchema,
  ownerId: z.string().uuid(),
  role: RoleSchema,
  headRevision: z.number().int().min(0),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export const CreateProjectSchema = z.object({
  name: z.string().trim().min(1).max(200),
  units: UnitsSchema.default('mm'),
  template: z.enum(['blank', 'acad-metric', 'acad-imperial', 'mechanical-a3', 'architectural-a1']).default('blank'),
});

export const ExportJobRequestSchema = z.object({
  projectId: z.string().uuid(),
  format: z.enum(['dxf', 'svg', 'pdf', 'dwg']),
  layout: z.string().max(255).default('Model'),
  dxfVersion: z.enum(['R12', 'AC1015', 'AC1018', 'AC1024', 'AC1027', 'AC1032']).optional(),
});
export const JobStatusSchema = z.object({
  id: z.string(),
  state: z.enum(['queued', 'active', 'completed', 'failed']),
  progress: z.number().min(0).max(100),
  resultUrl: z.string().url().optional(),
  error: z.string().optional(),
});

export const ApiErrorSchema = z.object({ error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }) });

export type Project = z.infer<typeof ProjectSchema>;
export type CreateProject = z.infer<typeof CreateProjectSchema>;
export type ExportJobRequest = z.infer<typeof ExportJobRequestSchema>;
export type JobStatus = z.infer<typeof JobStatusSchema>;
