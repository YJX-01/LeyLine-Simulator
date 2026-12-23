import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT } from './repo.mjs';

const DEFAULT_MODULE_PATH = '/src/schema/src/index.ts';
const webRequire = createRequire(new URL('../../../src/web/package.json', import.meta.url));

/**
 * Create a lazy, reusable Vite SSR module loader for workspace TypeScript modules.
 * Concurrent `load`/`loadMany` calls share a single server startup promise.
 */
export function createModuleLoader({ plugins = [] } = {}) {
  let serverPromise = null;
  let activeServer = null;
  let startCount = 0;

  function ensureServer() {
    if (!serverPromise) {
      startCount++;
      serverPromise = (async () => {
        const require = webRequire;
        const { createServer } = await import(pathToFileURL(require.resolve('vite')).href);
        const server = await createServer({
          root: REPO_ROOT,
          configFile: false,
          logLevel: 'silent',
          plugins,
          optimizeDeps: { noDiscovery: true },
          server: { middlewareMode: true, watch: null },
        });
        activeServer = server;
        return server;
      })().catch(error => {
        serverPromise = null;
        activeServer = null;
        throw error;
      });
    }
    return serverPromise;
  }

  async function load(modulePath = DEFAULT_MODULE_PATH) {
    const server = await ensureServer();
    return server.ssrLoadModule(modulePath);
  }

  async function loadMany(modulePaths) {
    const server = await ensureServer();
    return Promise.all(modulePaths.map(modulePath => server.ssrLoadModule(modulePath)));
  }

  async function close() {
    const pending = serverPromise;
    serverPromise = null;
    const current = activeServer;
    activeServer = null;
    if (current) {
      await current.close();
      return;
    }
    if (pending) {
      const server = await pending.catch(() => null);
      if (server) await server.close();
    }
  }

  return {
    get serverStartCount() {
      return startCount;
    },
    load,
    loadMany,
    close,
    async [Symbol.asyncDispose]() {
      await close();
    },
  };
}

export async function withModuleLoader(fn, options = {}) {
  const loader = createModuleLoader(options);
  try {
    return await fn(loader);
  } finally {
    await loader.close();
  }
}

export async function loadWorkspaceModule(modulePath = DEFAULT_MODULE_PATH, options = {}) {
  return withModuleLoader(loader => loader.load(modulePath), options);
}

export async function loadWorkspaceModules(modulePaths, options = {}) {
  return withModuleLoader(loader => loader.loadMany(modulePaths), options);
}
