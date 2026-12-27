import { createDefaultEnemy } from '@leyline/engine';
import { expect, type Locator, type Page } from '@playwright/test';
import type {
  ArtifactMainTable,
  AxisRequest,
  AxisResponse,
  Build,
  CharacterDefinition,
  DamageRequest,
  Project,
  WeaponDefinition,
} from '@leyline/schema';
import { createRuntimeCatalog } from '../../tools/lib/catalog/runtime-catalog.mjs';
import { readCalculationData } from '../../tools/lib/catalog/catalog-data.mjs';

const FORBIDDEN_CALCULATOR_COPY = /待核实|待核验|待确认|需补充条件/;

let cachedCatalog: ReturnType<typeof createRuntimeCatalog> | undefined;

export interface AxisReplayCase {
  label: string;
  build: Build;
  damage: DamageRequest;
  expected: number | null;
  teammate?: Build;
  additionalMembers?: Build[];
  cast?: { skillId: string; delayMs: number };
  capture?: {
    skillId: string;
    phase: 'before' | 'after';
    facts?: NonNullable<DamageRequest['facts']>;
  };
  anemoResistance?: number;
  physicalResistance?: number;
  missingInput?: string;
  hpChanges?: number[];
  reactionRecords?: (
    ({ kind: 'freeze' | 'shatter' } | { kind: 'swirl'; element: 'pyro' | 'hydro' | 'cryo' | 'electro' })
    & { timeMs: number; byTeammate?: boolean }
  )[];
  priorHits?: { category: 'skill' | 'normal'; timeMs: number; byTeammate?: boolean }[];
  fieldChanges?: { timeMs: number; byTeammate?: boolean }[];
  reactionRules?: Project['reactionRules'];
  timeMs?: number;
}

export interface AxisReplayMismatch {
  label: string;
  expected: number | null;
  actual: {
    value: number | null;
    matches: number;
    missing: string[];
    issues: string[];
  }[];
}

/** Verify that all visible images matching selector decoded completely with positive dimensions. */
export async function assertLoadedImages(page: Page, selector = 'img'): Promise<void> {
  const broken = await page.locator(selector).evaluateAll(nodes =>
    nodes.flatMap(node => {
      if (!(node instanceof HTMLImageElement)) return [];
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return [];
      if (node.complete && node.naturalWidth > 0 && node.naturalHeight > 0) return [];
      return [node.getAttribute('src') ?? '(missing src)'];
    }));
  expect(broken, `Broken visible images for ${selector}`).toEqual([]);
}

/** Decode catalog icon paths inside the browser context, checking 128px dimensions and opacity. */
export async function verifyImages(page: Page, files: string[], url = '/'): Promise<void> {
  await page.goto(url);
  const failures = await page.evaluate(async paths => {
    const issues: string[] = [];
    for (let start = 0; start < paths.length; start += 16) {
      await Promise.all(paths.slice(start, start + 16).map(async file => {
        try {
          const image = new Image();
          image.src = new URL(file, location.href).href;
          await image.decode();
          if (image.naturalWidth !== 128 || image.naturalHeight !== 128) {
            throw new Error('expected 128px canvas');
          }
          const canvas = document.createElement('canvas');
          canvas.width = 128;
          canvas.height = 128;
          const context = canvas.getContext('2d')!;
          context.drawImage(image, 0, 0);
          const pixels = context.getImageData(0, 0, 128, 128).data;
          let visible = false;
          for (let index = 3; index < pixels.length; index += 4) {
            if (pixels[index] >= 128) {
              visible = true;
              break;
            }
          }
          if (!visible) throw new Error('empty/transparent image');
        } catch (error) {
          issues.push(`${file}: ${String(error)}`);
        }
      }));
    }
    return issues;
  }, files);
  expect(failures).toEqual([]);
}

/** Assert that the page root and open dialogs contain no stale placeholder calculator copy. */
export async function assertNoStaleCalculatorCopy(page: Page, rootSelector = '[data-testid="damage-calculator"], [role="dialog"]'): Promise<void> {
  const hits = await page.evaluate(
    ({ selector, source }) => {
      const pattern = new RegExp(source);
      const found: string[] = [];
      for (const root of document.querySelectorAll(selector)) {
        const content = root.textContent ?? '';
        const idx = content.search(pattern);
        if (idx !== -1) {
          found.push(`text:${content.slice(Math.max(0, idx - 30), idx + 30)}`);
        }
        for (const node of [root, ...root.querySelectorAll('[aria-label], [placeholder], [title]')]) {
          for (const attr of ['aria-label', 'placeholder', 'title']) {
            const val = node.getAttribute(attr);
            if (val && pattern.test(val)) found.push(`${attr}:${val}`);
          }
        }
      }
      return found;
    },
    { selector: rootSelector, source: FORBIDDEN_CALCULATOR_COPY.source },
  );
  expect(hits, 'Unexpected stale calculator placeholder copy').toEqual([]);
}

/** Expand a damage card's enclosing section if collapsed. */
export async function revealDamageCard(card: Locator): Promise<Locator> {
  const toggle = card.locator('xpath=ancestor::section[1]').getByRole('heading').getByRole('button');
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  return card;
}

/** Expand if needed and click a damage card. */
export async function chooseDamageCard(card: Locator): Promise<void> {
  await (await revealDamageCard(card)).click();
}

/** Unpack a serialized LeyLine document using the live Vite dev app module loader. */
export async function readDocument<T>(page: Page, kind: string, text: string): Promise<T> {
  return page.evaluate(async ({ kind: docKind, text: raw }) => {
    // @ts-expect-error Vite browser source URL.
    const { unpackDocument } = await import('/src/shared/lib/content-document.ts');
    return unpackDocument(docKind, JSON.parse(raw)) as T;
  }, { kind, text });
}

/** Load cloned catalog snapshot fields compatible with Playwright's Node runtime. */
export async function catalogSnapshotFields(characterId: string, weaponId: string) {
  cachedCatalog ??= createRuntimeCatalog();
  const runtime = await cachedCatalog;
  const character = structuredClone(await runtime.get('characters', characterId)) as CharacterDefinition;
  const weapon = structuredClone(await runtime.get('weapons', weaponId)) as WeaponDefinition;
  const artifactMain = readCalculationData('src/game-data/data/tables/artifact-main.json') as ArtifactMainTable;
  return {
    kind: 'calculation-build' as const,
    dataVersion: character.dataVersion,
    character,
    weapon,
    artifactMain,
    sources: runtime.library.sources.filter((s: Build['sources'][number]) => s.id === 'content.artifact-main'),
    artifactMainSourceRefs: ['content.artifact-main'],
  } satisfies Pick<
    Build,
    'kind' | 'dataVersion' | 'character' | 'weapon' | 'artifactMain' | 'sources' | 'artifactMainSourceRefs'
  >;
}

/**
 * Replay calculator and timeline project round-trips inside the real browser timeline.worker.ts
 * and return any mismatches against expected values.
 */
export async function replayInAxisWorker(page: Page, cases: AxisReplayCase[]): Promise<AxisReplayMismatch[]> {
  const baseEnemy = createDefaultEnemy();
  const results = await page.evaluate(async ({ entries, enemyTemplate }) => {
    // @ts-expect-error Vite browser source URL.
    const { createDamageCalculation, parseDamageCalculator, calculatorWorkerRequest } = await import('/src/entities/combat/index.ts');
    const {
      addActorFromBuild,
      addAttributeCapture,
      addCombatObservation,
      addFieldChange,
      addReactionObservation,
      addSkillAction,
      addSkillHit,
      addSingleContributorReaction,
      importProject,
    // @ts-expect-error Vite browser source URL.
    } = await import('/src/entities/combat/project/mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/shared/lib/content-document.ts');

    const worker = new Worker('/src/workers/timeline.worker.ts?worker_file&type=module', { type: 'module' });
    const evaluate = (request: AxisRequest) =>
      new Promise<AxisResponse>((resolve, reject) => {
        worker.onmessage = event => resolve(event.data);
        worker.onerror = event => reject(new Error(event.message));
        worker.postMessage(request);
      });

    const values: AxisReplayMismatch['actual'][] = [];
    let current = '';
    try {
      for (const entry of entries) {
        current = entry.label;
        const enemy = structuredClone(enemyTemplate);
        enemy.level = entry.build.level;
        if (entry.anemoResistance !== undefined) enemy.resistances.anemo = entry.anemoResistance;
        if (entry.physicalResistance !== undefined) enemy.resistances.physical = entry.physicalResistance;

        const file = createDamageCalculation(entry.build, entry.damage, enemy);
        const peer = entry.teammate ? addActorFromBuild(file.project, entry.teammate) : undefined;
        for (const member of entry.additionalMembers ?? []) addActorFromBuild(file.project, member);
        if (entry.timeMs !== undefined) file.project.timeline[0].timeMs = entry.timeMs;

        for (const change of entry.fieldChanges ?? []) {
          addFieldChange(file.project, change.byTeammate ? peer : file.actorId, change.timeMs, {
            mode: { crit: 'noncritical', reaction: 'none' },
          });
        }
        for (const previous of entry.priorHits ?? []) {
          const actor = previous.byTeammate ? peer : file.actorId;
          const member = previous.byTeammate ? entry.teammate! : entry.build;
          const skill = member.character.talents.find(talent => talent.category === previous.category)!;
          addSkillHit(file.project, actor, skill.id, 0, previous.timeMs, { crit: 'noncritical', reaction: 'none' });
        }
        if (entry.cast) {
          file.project.timeline[0].timeMs = entry.cast.delayMs;
          addSkillAction(file.project, file.actorId, entry.cast.skillId, 0);
        }
        for (const [idx, delta] of (entry.hpChanges ?? []).entries()) {
          addCombatObservation(file.project, idx % 2 || !peer ? file.actorId : peer, idx + 1, 'hpRatioChange', delta);
        }
        for (const reaction of entry.reactionRecords ?? []) {
          const actor = reaction.byTeammate ? peer : file.actorId;
          if (reaction.kind === 'shatter') {
            addSingleContributorReaction(file.project, actor, 'shatter', 'physical', reaction.timeMs, entry.reactionRules);
          } else if (reaction.kind === 'swirl') {
            addSingleContributorReaction(file.project, actor, 'swirl', reaction.element, reaction.timeMs, entry.reactionRules);
          } else {
            addReactionObservation(file.project, actor, reaction.timeMs, reaction.kind);
          }
        }
        if (entry.reactionRecords || entry.priorHits) file.project.objective.damageIds = [file.recordId];
        if (entry.capture) {
          file.project.timeline[0].timeMs = 1;
          const recordId = addAttributeCapture(file.project, file.actorId, entry.capture.skillId, 0);
          const anchor = file.project.timeline.find((row: Project['timeline'][number]) => row.id === recordId);
          if (entry.capture.facts) {
            anchor.captureFacts = entry.capture.facts.map(row => ({
              ...row,
              subject: row.subject.kind === 'actor' && row.subject.id === 'owner'
                ? { kind: 'actor', id: file.actorId }
                : row.subject,
            }));
          }
          file.project.timeline[0].damage.capture = { recordId, phase: entry.capture.phase };
        }

        const reopened = parseDamageCalculator(JSON.stringify(packDocument('damage-calculator', file)));
        const request = calculatorWorkerRequest(reopened, 1);
        const calculator = (await evaluate(request)).result;
        const project = importProject(JSON.stringify(packDocument('axis', reopened.project)));
        const axis = (await evaluate({ ...request, project, taskId: 2 })).result;
        values.push([calculator, axis].map(result => ({
          value: entry.reactionRecords || entry.priorHits ? result.objectiveValue : result.totalValue,
          matches: result.points.filter(point => point.id === file.recordId).length,
          missing: result.points
            .find(point => point.id === file.recordId)
            ?.real?.structured?.requiredInputs.map(input => input.key) ?? [],
          issues: result.totalValue === null ? result.diagnostics.map(diag => diag.message).slice(0, 3) : [],
        })));
      }
    } catch (cause) {
      throw new Error(`${current} · ${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      worker.terminate();
    }
    return values;
  }, { entries: cases, enemyTemplate: baseEnemy });

  return results.flatMap((actual, index) => {
    const { label, expected, missingInput } = cases[index];
    const agrees = actual.every(row =>
      row.matches === 1
      && (expected === null
        ? Boolean(missingInput) && row.value === null && row.missing.includes(missingInput!)
        : Number.isFinite(expected)
          && row.value !== null
          && Number.isFinite(row.value)
          && Math.abs(row.value - expected) <= 1e-8));
    return agrees ? [] : [{ label, expected, actual }];
  });
}
