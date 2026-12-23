import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createSampleAccount } from '../helpers/test-fixtures';
import { readActiveAccount, seedVaultAccount } from '../helpers/vault-browser';

function writeReport(name: string, report: object) {
  mkdirSync('artifacts/performance', { recursive: true });
  const phase = process.env.LEYLINE_PROFILE_PHASE === 'before' ? 'before' : 'after';
  writeFileSync(`artifacts/performance/${name}-${phase}.json`, `${JSON.stringify(report, null, 2)}\n`);
}

function summarizeCpuProfile(
  profile: { nodes?: { id: number; children?: number[]; hitCount?: number; callFrame: { functionName: string; url: string } }[]; samples?: number[] } | undefined,
) {
  const nodes = new Map(profile?.nodes?.map(node => [node.id, node]) ?? []);
  const parents = new Map(profile?.nodes?.flatMap(node => node.children?.map(child => [child, node.id] as const) ?? []) ?? []);
  const cpu = new Map<string, number>();
  for (const id of profile?.samples ?? []) {
    let node = nodes.get(id);
    while (node) {
      const { functionName, url } = node.callFrame;
      if (url.includes('/src/') && functionName) {
        const label = `${functionName} ${url.split('?')[0].split('/').slice(-2).join('/')}`;
        cpu.set(label, (cpu.get(label) ?? 0) + 1);
      }
      node = nodes.get(parents.get(node.id) ?? 0);
    }
  }
  return [...cpu.entries()].sort((a, b) => b[1] - a[1]).slice(0, 24);
}

async function sampleCharacterDetail(page: Page, context: BrowserContext, browserName: string) {
  const card = page.locator('.character-cards > button').first();
  const detail = page.locator('.character-detail-dialog');
  await card.click();
  await expect(detail).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);

  await page.evaluate(() => {
    const samples: number[] = [];
    Object.assign(window, { characterDetailSamples: samples });
    document.addEventListener('click', event => {
      if (!(event.target instanceof Element) || !event.target.closest('.character-cards > button')) return;
      const start = performance.now();
      requestAnimationFrame(() => requestAnimationFrame(() => samples.push(performance.now() - start)));
    }, true);
  });

  const session = browserName === 'chromium' ? await context.newCDPSession(page) : undefined;
  if (session) {
    await session.send('Profiler.enable');
    await session.send('Profiler.setSamplingInterval', { interval: 250 });
    await session.send('Profiler.start');
  }
  for (let index = 0; index < 10; index++) {
    await card.click();
    await expect(detail).toBeVisible();
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'characterDetailSamples').length)).toBe(index + 1);
    await page.keyboard.press('Escape');
    await expect(detail).toHaveCount(0);
  }
  const profile = session ? (await session.send('Profiler.stop')).profile : undefined;
  await session?.detach();

  const timings = await page.evaluate(() => Reflect.get(window, 'characterDetailSamples') as number[]);
  const sorted = [...timings].sort((a, b) => a - b);
  const midpoint = (sorted.length - 1) / 2;
  const medianPaintMs = (sorted[Math.floor(midpoint)] + sorted[Math.ceil(midpoint)]) / 2;
  return { timings, medianPaintMs, cpu: summarizeCpuProfile(profile) };
}

test('configuration navigation on generated 200-artifact account records click-to-paint and CPU samples', async ({ page, context, browserName }) => {
  test.setTimeout(45000);
  const record = await createSampleAccount({
    id: 'perf-nav-account',
    artifactCount: 200,
    seed: 20260401,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await seedVaultAccount(page, record, { reload: true });
  await page.getByTestId('workspace-nav-characters').click();
  await expect(page.locator('.character-cards > button').first()).toBeVisible();

  const beforeAccount = await readActiveAccount(page);
  expect(beforeAccount.artifacts.length).toBe(200);
  const expectedConfigurations = record.account.characters.length;

  const session = browserName === 'chromium' ? await context.newCDPSession(page) : undefined;
  const timings: number[] = [];
  if (session) {
    await session.send('Profiler.enable');
    await session.send('Profiler.start');
  }
  for (let index = 0; index < 3; index++) {
    const start = await page.evaluate(() => performance.now());
    await page.getByTestId('workspace-nav-loadouts').click();
    await expect(page.locator('.configuration-row')).toHaveCount(expectedConfigurations);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    timings.push(await page.evaluate(() => performance.now()) - start);
    await page.getByTestId('workspace-nav-characters').click();
  }
  const profile = session ? (await session.send('Profiler.stop')).profile : undefined;
  await session?.detach();

  const samples = profile?.nodes
    .map(node => ({ name: node.callFrame.functionName, url: node.callFrame.url, hits: node.hitCount ?? 0 }))
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 35) ?? [];
  const report = {
    source: 'generated:200-artifact-account(seed=20260401)',
    characters: expectedConfigurations,
    artifacts: beforeAccount.artifacts.length,
    timingsMs: timings,
    cpuProfile: session ? 'recorded' : 'CDP unavailable in this browser; navigation timing only',
    averageMs: timings.reduce((sum, value) => sum + value, 0) / timings.length,
    samples,
  };
  writeReport(`config-navigation-${browserName}`, report);
  console.log('configuration click-to-paint ms', timings.map(Math.round));

  const afterAccount = await readActiveAccount(page);
  expect(afterAccount.id).toBe(beforeAccount.id);
  expect(afterAccount.artifacts.length).toBe(beforeAccount.artifacts.length);
  expect(afterAccount.characters.length).toBe(beforeAccount.characters.length);
});

test('warm character detail opens on generated 200-artifact account', async ({ page, context, browserName }) => {
  test.setTimeout(60000);
  const record = await createSampleAccount({
    id: 'perf-detail-account',
    artifactCount: 200,
    seed: 20260401,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await seedVaultAccount(page, record, { reload: true });
  await page.getByTestId('workspace-nav-characters').click();
  await expect(page.locator('.character-cards > button').first()).toBeVisible();

  const beforeAccount = await readActiveAccount(page);
  const detailSample = await sampleCharacterDetail(page, context, browserName);
  const report = {
    environment: { browser: browserName, viewport: page.viewportSize(), node: process.version },
    source: 'generated:200-artifact-account(seed=20260401)',
    warmupOpens: 1,
    detail: detailSample,
  };
  writeReport(`character-detail-${browserName}`, report);

  const afterAccount = await readActiveAccount(page);
  expect(afterAccount.id).toBe(beforeAccount.id);
  expect(afterAccount.artifacts.length).toBe(beforeAccount.artifacts.length);
});
