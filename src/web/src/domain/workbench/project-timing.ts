import { DEFAULT_PROJECT_TIMING, type Project, type ProjectTimingSettings } from '@leyline/schema';

export function withoutAutoExpand(project: Project): Project {
  if (!project.timing?.autoExpand) return project;
  return { ...project, timing: { ...project.timing, autoExpand: false } };
}

export function newAxisTiming(template?: ProjectTimingSettings): ProjectTimingSettings {
  const timing = template ?? DEFAULT_PROJECT_TIMING;
  return { ...timing, delaysMs: { ...timing.delaysMs }, autoExpand: template?.autoExpand ?? true };
}
