import { createDefaultEnemy } from '@leyline/engine';
import { expect, test } from '@playwright/test';
import type { AxisRequest, AxisResponse, Build, Project, TimelineBuff } from '@leyline/schema';
import { replayInAxisWorker, type AxisReplayCase } from '../../helpers/e2e-browser';
import { loadTestBuild } from '../../helpers/test-fixtures';

const STARTER_OPTIONS = {
  level: 1,
  ascension: 0,
  weaponLevel: 1,
  weaponAscension: 0,
  constellation: 0,
  refinement: 1,
  talents: { normal: 1, skill: 1, burst: 1 },
};

interface BuffIntervalReplayCase {
  label: string;
  build: Build;
  teammate: Build;
  timeMs: number;
  interval?: { startMs: number; endMs: number; disabled?: boolean; onField?: boolean; byTeammate?: boolean };
  expected: number;
}

async function replayBuffIntervalsInWorkers(
  page: import('@playwright/test').Page,
  cases: BuffIntervalReplayCase[],
) {
  const baseEnemy = createDefaultEnemy();
  const results = await page.evaluate(async ({ entries, enemyTemplate }) => {
    // @ts-expect-error Vite browser source URL.
    const { createDamageCalculation, parseDamageCalculator, calculatorWorkerRequest } = await import('/src/entities/combat/index.ts');
    // @ts-expect-error Vite browser source URL.
    const { addActorFromBuild, importProject } = await import('/src/entities/combat/project/mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/shared/lib/content-document.ts');

    const worker = new Worker('/src/workers/timeline.worker.ts?worker_file&type=module', { type: 'module' });
    const evaluate = (request: AxisRequest) =>
      new Promise<AxisResponse>((resolve, reject) => {
        worker.onmessage = event => resolve(event.data);
        worker.onerror = event => reject(new Error(event.message));
        worker.postMessage(request);
      });

    const actuals: { label: string; calculator: number | null; axis: number | null }[] = [];
    try {
      for (const entry of entries) {
        const enemy = structuredClone(enemyTemplate);
        enemy.level = entry.build.level;
        const damage = {
          hit: {
            definition: { group: 'characters' as const, namespace: 'builtin', id: entry.build.character.id },
            hitId: 'chongyun.normal.param1',
          },
          crit: 'noncritical' as const,
          reaction: 'none' as const,
          facts: [],
        };
        const file = createDamageCalculation(entry.build, damage, enemy);
        const peerId = addActorFromBuild(file.project, entry.teammate);
        file.project.timeline[0].timeMs = entry.timeMs;

        const effect = entry.build.weapon?.calculation.bundle.effects[0];
        if (!effect) throw new Error(`Missing weapon effect for ${entry.label}`);
        const buffRef = effect.buff ?? effect.identity;

        if (entry.interval) {
          const buffRow: TimelineBuff = {
            id: `buff-${entry.label}`,
            actorId: entry.interval.byTeammate ? peerId : file.actorId,
            buff: buffRef,
            startMs: entry.interval.startMs,
            endMs: entry.interval.endMs,
            ...(entry.interval.disabled ? { disabled: true } : {}),
            ...(entry.interval.onField !== undefined
              ? { facts: { onField: { kind: 'boolean', value: entry.interval.onField } } }
              : {}),
          };
          file.project.buffs = [buffRow];
        }

        const reopened = parseDamageCalculator(JSON.stringify(packDocument('damage-calculator', file)));
        const request = calculatorWorkerRequest(reopened, 1);
        const calcRes = (await evaluate(request)).result;
        const project: Project = importProject(JSON.stringify(packDocument('axis', reopened.project)));
        const axisRes = (await evaluate({ ...request, project, taskId: 2 })).result;
        actuals.push({
          label: entry.label,
          calculator: calcRes.totalValue,
          axis: axisRes.totalValue,
        });
      }
    } finally {
      worker.terminate();
    }
    return actuals;
  }, { entries: cases, enemyTemplate: baseEnemy });

  return results.flatMap((row, idx) => {
    const expected = cases[idx].expected;
    const ok = row.calculator !== null
      && row.axis !== null
      && Math.abs(row.calculator - expected) <= 1e-8
      && Math.abs(row.axis - expected) <= 1e-8;
    return ok ? [] : [{ ...row, expected }];
  });
}

test('replays direct hit, party talent bonus, and burst capture identically in both Workers', async ({ page }) => {
  const [kaeya, tartaglia, skirk] = await Promise.all([
    loadTestBuild('kaeya', 'dullblade', STARTER_OPTIONS),
    loadTestBuild('tartaglia', 'huntersbow', STARTER_OPTIONS),
    loadTestBuild('skirk', 'dullblade', STARTER_OPTIONS),
  ]);

  const kaeyaAttack = kaeya.character.attributes.base.attack + kaeya.weapon!.baseAttack;
  const cases: AxisReplayCase[] = [
    {
      label: 'kaeya-normal-direct',
      build: kaeya,
      damage: {
        hit: { definition: { group: 'characters', namespace: 'builtin', id: 'kaeya' }, hitId: 'kaeya.normal.param1' },
        crit: 'noncritical',
        reaction: 'none',
        facts: [],
      },
      expected: kaeyaAttack * 0.5375 * 0.5 * 0.9,
    },
    {
      label: 'party-talent-tartaglia-normal',
      build: kaeya,
      additionalMembers: [tartaglia],
      damage: {
        hit: { definition: { group: 'characters', namespace: 'builtin', id: 'kaeya' }, hitId: 'kaeya.normal.param1' },
        crit: 'noncritical',
        reaction: 'none',
        facts: [],
      },
      expected: kaeyaAttack * 0.58125 * 0.5 * 0.9,
    },
    {
      label: 'party-talent-skirk-tartaglia-skill',
      build: kaeya,
      additionalMembers: [skirk, tartaglia],
      damage: {
        hit: { definition: { group: 'characters', namespace: 'builtin', id: 'kaeya' }, hitId: 'kaeya.skill.param1' },
        crit: 'noncritical',
        reaction: 'none',
        facts: [],
      },
      expected: kaeyaAttack * 2.0554 * 0.5 * 0.9,
    },
    {
      label: 'kaeya-capture-before-burst',
      build: kaeya,
      capture: { skillId: 'kaeya.burst', phase: 'before' },
      damage: {
        hit: { definition: { group: 'characters', namespace: 'builtin', id: 'kaeya' }, hitId: 'kaeya.burst.param1' },
        crit: 'noncritical',
        reaction: 'none',
        facts: [],
      },
      expected: kaeyaAttack * 0.776 * 0.5 * 0.9,
    },
  ];

  await page.goto('/');
  expect(await replayInAxisWorker(page, cases)).toEqual([]);
});

test('replays explicit single-track weapon buff intervals, refinement, expiry, and ownership in both Workers', async ({ page }) => {
  const [kaeya, chongyunR1, chongyunR5] = await Promise.all([
    loadTestBuild('kaeya', 'dullblade', STARTER_OPTIONS),
    loadTestBuild('chongyun', 'mailedflower', { ...STARTER_OPTIONS, refinement: 1 }),
    loadTestBuild('chongyun', 'mailedflower', { ...STARTER_OPTIONS, refinement: 5 }),
  ]);

  const baseDamage = (chongyunR1.character.attributes.base.attack + chongyunR1.weapon!.baseAttack) * 0.70004 * 0.5 * 0.9;
  const cases: BuffIntervalReplayCase[] = [
    {
      label: 'mailedflower-r1-active',
      build: chongyunR1,
      teammate: kaeya,
      timeMs: 2,
      interval: { startMs: 1, endMs: 8001, onField: true },
      expected: baseDamage * 1.12,
    },
    {
      label: 'mailedflower-r5-active',
      build: chongyunR5,
      teammate: kaeya,
      timeMs: 8000,
      interval: { startMs: 1, endMs: 8001, onField: true },
      expected: baseDamage * 1.24,
    },
    {
      label: 'mailedflower-r5-expired',
      build: chongyunR5,
      teammate: kaeya,
      timeMs: 8001,
      interval: { startMs: 1, endMs: 8001, onField: true },
      expected: baseDamage,
    },
    {
      label: 'mailedflower-r1-disabled',
      build: chongyunR1,
      teammate: kaeya,
      timeMs: 2,
      interval: { startMs: 1, endMs: 8001, onField: true, disabled: true },
      expected: baseDamage,
    },
    {
      label: 'mailedflower-teammate-ignored',
      build: chongyunR1,
      teammate: kaeya,
      timeMs: 2,
      interval: { startMs: 1, endMs: 8001, onField: true, byTeammate: true },
      expected: baseDamage,
    },
  ];

  await page.goto('/');
  expect(await replayBuffIntervalsInWorkers(page, cases)).toEqual([]);
});
