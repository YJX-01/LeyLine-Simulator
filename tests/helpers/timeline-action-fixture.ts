import { APP_VERSION } from '@leyline/schema/version';
import {
  characterHitRef,
  projectSchema,
  type Build,
  type CharacterActionsDefinition,
  type DamageRequest,
  type EffectDefinition,
  type Project,
} from '@leyline/schema';
import { getArtifactMain, getBuildSources, getCharacter, getWeapon } from '@leyline/game-data';

export async function loadTestBuild(
  characterId: string,
  weaponId = 'favoniussword',
  overrides: Partial<Pick<Build, 'level' | 'ascension' | 'constellation' | 'refinement' | 'talents'>> = {},
): Promise<Build> {
  const [character, weapon, artifactMain, buildSources] = await Promise.all([
    getCharacter(characterId),
    getWeapon(weaponId),
    getArtifactMain(),
    getBuildSources(),
  ]);
  if (!character || !weapon) throw new Error(`Missing catalog data for ${characterId}/${weaponId}`);
  return {
    schemaVersion: APP_VERSION,
    kind: 'calculation-build',
    dataVersion: character.dataVersion,
    character,
    weapon,
    sets: [],
    artifacts: [],
    artifactMain,
    ...buildSources,
    level: overrides.level ?? 90,
    ascension: overrides.ascension ?? 6,
    constellation: overrides.constellation ?? 0,
    talents: overrides.talents ?? { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: overrides.refinement ?? 1,
  };
}

export function firstHitId(
  build: Build,
  category: 'normal' | 'skill' | 'burst',
  index = 0,
  hitCategory?: 'normal' | 'charged' | 'plunge',
): string {
  const talent = build.character.talents.find(entry => entry.category === category);
  if (!talent) throw new Error(`Missing ${category} talent on ${build.character.id}`);
  const hits = hitCategory ? talent.hits.filter(hit => hit.category === hitCategory) : talent.hits;
  const found = hits[index];
  if (!found) throw new Error(`Missing hit #${index} on ${talent.id}`);
  return found.id;
}

export function createTestProject(id = 'timeline-test'): Project {
  return projectSchema.parse({
    schemaVersion: APP_VERSION,
    rulesVersion: 'timeline-v1',
    id,
    revision: '1',
    definitions: [],
    candidate: { id: `${id}-candidate`, actors: [] },
    conditions: {},
    enemy: {
      level: 90,
      resistances: { pyro: 0.1, hydro: 0.1, electro: 0.1, cryo: 0.1, dendro: 0.1, anemo: 0.1, geo: 0.1, physical: 0.1 },
      defenseReduction: 0,
      defenseIgnore: 0,
    },
    timeline: [],
    objective: {},
  });
}

export function addTestActor(project: Project, build: Build, id: string, name?: string): string {
  const source = { kind: 'preset' as const, reference: build.dataVersion, verified: true };
  project.definitions.push(
    { id: `${id}-character`, name: `${build.character.identity.name} 角色`, version: build.dataVersion, source, nodes: [], effects: [] },
    { id: `${id}-weapon`, name: build.weapon?.name ?? '武器', version: build.dataVersion, source, nodes: [], effects: [] },
    { id: `${id}-real-damage`, name: `${build.character.identity.name} 伤害`, version: build.dataVersion, source, nodes: [{ id: 'real-damage', op: 'game-damage' }], damage: 'real-damage', effects: [] },
  );
  project.candidate.actors.push({
    id,
    name: name ?? build.character.identity.name,
    character: `${id}-character`,
    weapon: `${id}-weapon`,
    element: build.character.identity.element,
    inputs: {},
    build,
  });
  return id;
}

export function addTestAction(
  project: Project,
  actorId: string,
  skillId: string,
  timeMs: number,
  extra: Partial<Project['timeline'][number]> = {},
): string {
  const id = extra.id ?? `act-${project.timeline.length + 1}`;
  const defId = `${actorId}-action-${skillId}`;
  if (!project.definitions.some(def => def.id === defId)) {
    project.definitions.push({
      id: defId,
      name: skillId,
      version: '1',
      source: { kind: 'user', reference: 'test', verified: false },
      nodes: [],
      effects: [],
    });
  }
  project.timeline.push({
    id,
    actor: actorId,
    kind: 'action',
    definition: defId,
    skillId,
    timeMs,
    order: project.timeline.length,
    ...extra,
  });
  return id;
}

export function addTestHit(
  project: Project,
  actorId: string,
  hitId: string,
  timeMs: number,
  options: {
    id?: string;
    crit?: DamageRequest['crit'];
    reaction?: DamageRequest['reaction'];
    sourceEventIds?: string[];
    capture?: DamageRequest['capture'];
    order?: number;
  } = {},
): string {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  if (!actor?.build) throw new Error(`Missing build for actor ${actorId}`);
  const id = options.id ?? `hit-${project.timeline.length + 1}`;
  project.timeline.push({
    id,
    actor: actorId,
    kind: 'damage',
    definition: `${actorId}-real-damage`,
    timeMs,
    order: options.order ?? project.timeline.length,
    damage: {
      hit: characterHitRef(actor.build.character, hitId),
      crit: options.crit ?? 'expected',
      reaction: options.reaction ?? 'none',
      ...(options.capture ? { capture: options.capture } : {}),
    },
    ...(options.sourceEventIds?.length ? { sourceEventIds: options.sourceEventIds } : {}),
  });
  return id;
}

export function addTestFieldSwitch(
  project: Project,
  actorId: string,
  timeMs: number,
  extra: Partial<Project['timeline'][number]> = {},
): string {
  const id = extra.id ?? `sw-${project.timeline.length + 1}`;
  project.timeline.push({
    id,
    actor: actorId,
    kind: 'state-change',
    definition: `${actorId}-character`,
    timeMs,
    order: project.timeline.length,
    fieldSwitch: { crit: 'expected', reaction: 'none' },
    actionKind: 'swap',
    ...extra,
  });
  return id;
}

export function attachTimedEffect(
  build: Build,
  params: {
    id: string;
    skillId: string;
    attributeId: string;
    value: number;
    durationMs: number;
  },
): void {
  const sourceId = build.character.calculation.bundle.sources[0].id;
  const effect: EffectDefinition = {
    identity: { namespace: 'custom:test', id: params.id },
    sources: [sourceId],
    activation: {},
    recipient: { role: 'owner' },
    trigger: {
      kind: 'event',
      selector: { kinds: ['action'], actor: 'owner', target: 'any', skillIds: [params.skillId] },
    },
    lifetime: { kind: 'interval', durationMs: params.durationMs, phase: 'after' },
    target: { kind: 'attribute', attribute: { namespace: 'builtin', id: params.attributeId } },
    appliesTo: {},
    application: 'always',
    priority: 0,
    stacking: { group: params.id, scope: 'owner', policy: 'replace', maxStacks: 1, retain: 'latest' },
    value: { kind: 'constant', value: { kind: 'quantity', unit: 'scalar', value: params.value } },
  };
  build.character.calculation.bundle.effects.push(effect);
  build.character.calculation.ruleIds.push(effect.identity);
}

export function makeCustomActionsDef(
  build: Build,
  actions: CharacterActionsDefinition['actions'],
): CharacterActionsDefinition {
  const smRef = { namespace: 'custom:test', id: `${build.character.id}.test.sm` };
  return {
    schemaVersion: APP_VERSION,
    kind: 'character-actions',
    identity: { namespace: 'custom:test', id: `${build.character.id}.test.actions` },
    character: { namespace: build.character.namespace, id: build.character.id },
    sources: ['test.source'],
    actions,
    calculation: {
      stateMachine: smRef,
      bundle: {
        schemaVersion: APP_VERSION,
        runtimeVersion: APP_VERSION,
        requiredFeatures: ['event-state-v1'],
        sources: [{ id: 'test.source', kind: 'author', name: 'Test source' }],
        formulas: [],
        tables: [],
        attributes: [],
        effects: [],
        aggregates: [],
        stateMachines: [{
          identity: smRef,
          template: { id: 'event-state', revision: '1' },
          sources: ['test.source'],
          states: [{
            key: 'ready',
            type: { kind: 'boolean' },
            kind: 'value',
            inactiveValue: { kind: 'boolean', value: false },
            capacity: null,
            overflow: 'retain-latest',
            expireUpdates: [],
          }],
          requirements: [],
          transitions: [],
        }],
      },
    },
    gaps: [],
  };
}
