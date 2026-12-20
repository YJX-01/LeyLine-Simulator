export type WorkspacePageDomain = 'account' | 'project' | 'settings';

export const workspacePageDefinitions = [
  { id: 'characters', title: '角色', domain: 'account', group: 'library', icon: 'person', keepAlive: false, scrollToTop: false, requiresAxis: false },
  { id: 'loadouts', title: '角色配置', domain: 'account', group: 'library', icon: 'equipment', keepAlive: false, scrollToTop: false, requiresAxis: false },
  { id: 'artifacts', title: '圣遗物', domain: 'account', group: 'library', icon: 'diamond', keepAlive: false, scrollToTop: false, requiresAxis: false },
  { id: 'combinations', title: '圣遗物组合', domain: 'account', group: 'library', icon: 'pieces', keepAlive: false, scrollToTop: false, requiresAxis: false },
  { id: 'team', title: '队伍', domain: 'account', group: 'library', icon: 'team', keepAlive: false, scrollToTop: false, requiresAxis: false },
  { id: 'timeline', title: '时间轴', domain: 'project', group: 'project', icon: 'timeline', keepAlive: false, scrollToTop: true, requiresAxis: true },
  { id: 'calculator', title: '伤害计算', domain: 'project', group: 'project', icon: 'calculator', keepAlive: true, scrollToTop: true, requiresAxis: false },
  { id: 'analysis', title: '伤害分析', domain: 'project', group: 'project', icon: 'chart', keepAlive: true, scrollToTop: true, requiresAxis: false },
  { id: 'optimizer', title: '圣遗物优化', domain: 'project', group: 'project', icon: 'optimizer', keepAlive: true, scrollToTop: true, requiresAxis: false },
  { id: 'projection', title: '圣遗物推演', domain: 'project', group: 'project', icon: 'projection', keepAlive: true, scrollToTop: true, requiresAxis: false },
  { id: 'reverse', title: '伤害反推', domain: 'project', group: 'project', icon: 'reverse', keepAlive: true, scrollToTop: true, requiresAxis: false },
  { id: 'account', title: '账号', domain: 'account', group: 'utility', icon: 'account', keepAlive: false, scrollToTop: false, requiresAxis: false },
  { id: 'settings', title: '设置', domain: 'settings', group: 'utility', icon: 'settings', keepAlive: false, scrollToTop: false, requiresAxis: false },
] as const;

export type WorkspacePage = typeof workspacePageDefinitions[number]['id'];

export function workspacePageDefinition(page: WorkspacePage) {
  return workspacePageDefinitions.find(item => item.id === page)!;
}

export const workspacePageTitles = Object.fromEntries(
  workspacePageDefinitions.map(page => [page.id, page.title]),
) as Record<WorkspacePage, string>;

export const workspacePageDomains = Object.fromEntries(
  workspacePageDefinitions.map(page => [page.id, page.domain]),
) as Record<WorkspacePage, WorkspacePageDomain>;

export const workspaceNavigationGroups = [
  { title: '库', domain: 'account' as const, group: 'library' as const },
  { title: '项目', domain: 'project' as const, group: 'project' as const },
].map(({ title, domain, group }) => ({
  title,
  domain,
  items: workspacePageDefinitions.filter(page => page.group === group),
}));
