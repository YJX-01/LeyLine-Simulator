import { describe, expect, it } from 'vitest';
import { projectSchema } from '../../../../src/schema/src/project/project';
const base = { calculationProfile: 'direct', id: 'contract', candidate: { id: 'candidate', actors: [] }, conditions: {}, timeline: [], objective: {} };
describe('Project effect contract', () => {
  it('validates effect revisions and rejects legacy definitions or arbitrary keys', () => {
    expect(projectSchema.safeParse(base).success).toBe(true);
    expect(projectSchema.safeParse({ ...base, effectRevisions: [] }).success).toBe(true);
    expect(projectSchema.safeParse({ ...base, calculationProfile: undefined, effectRevisions: [] }).success).toBe(true);
    expect(projectSchema.safeParse({ ...base, calculationProfile: 'dependency', effectRevisions: [] }).success).toBe(true);
    expect(projectSchema.safeParse({ ...base, rulesVersion: 'workbench-p4' }).success).toBe(false);
    expect(projectSchema.safeParse({ ...base, arbitraryScript: 'alert(1)' }).success).toBe(false);
    expect(projectSchema.safeParse({ ...base, definitions: [] }).success).toBe(false);
  });
});
