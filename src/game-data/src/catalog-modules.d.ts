declare module 'virtual:leyline-catalog/list' {
  const catalog: import('./catalog').GameCatalog;
  export default catalog;
}
declare module 'virtual:leyline-catalog/loaders' {
  const loaders: {
    characters: Record<string, () => Promise<{ default: unknown }>>;
    weapons: Record<string, () => Promise<{ default: unknown }>>;
    sets: Record<string, () => Promise<{ default: unknown }>>;
    actions: Record<string, () => Promise<{ default: unknown }>>;
    reactionBundle: () => Promise<{ default: import('@leyline/schema').CalculationBundle }>;
  };
  export default loaders;
}
