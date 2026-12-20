import { describe, expect, it } from 'vitest';
import {
  workspaceNavigationGroups,
  workspacePageDefinitions,
  workspacePageDomains,
  workspacePageTitles,
} from '../../../../src/web/src/pages/workspace/workspace-pages';

describe('workspace page registry', () => {
  it('keeps page identity, labels, domains, and navigation in one complete registry', () => {
    const ids = workspacePageDefinitions.map(page => page.id);

    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.keys(workspacePageTitles).sort()).toEqual([...ids].sort());
    expect(Object.keys(workspacePageDomains).sort()).toEqual([...ids].sort());
    expect(workspacePageDefinitions.every(page => typeof page.keepAlive === 'boolean')).toBe(true);
    expect(workspaceNavigationGroups.flatMap(group => group.items.map(page => page.id))).toEqual([
      'characters',
      'loadouts',
      'artifacts',
      'combinations',
      'team',
      'timeline',
      'calculator',
      'analysis',
      'optimizer',
      'projection',
      'reverse',
    ]);
  });
});
