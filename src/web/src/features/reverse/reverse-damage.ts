import {
  SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS,
  appendSingleContributorReaction,
  calculatorBuffChecked,
  calculatorFactValue,
  calculatorIntervals,
  cloneReverseDamage,
  emptyReverseDamageRequest,
  estimateReverseSearchSpacePure,
  getAtomStackField,
  linkedBuffAtomKeys,
  makeReverseBaseProject,
  reconcileCalculatorHitState,
  runReverseDamageWorkflow,
  withCurrentConditions,
  type ReverseBuffAssignment,
  type ReverseBuffAtom,
  type ReverseBuffChoice,
  type ReverseBuffLock,
  type ReverseLockedHit,
  type ReverseScenarioSpec,
  type ReverseSearchEstimate,
  type ReverseSearchProgress,
  type ReverseWorkflowMatch,
} from '@leyline/engine';
import { stellarSwirlCoefficients } from '@leyline/game-data/calculation-library';
import {
  createTalentRankReader,
  definitionKey,
  findBuildHit,
  isTransformative,
  projectSchema,
  transformativeElements,
  type DamageCalculatorDocument,
  type DamageRequest,
  type Project,
} from '@leyline/schema';
import {
  buffDisplayName,
  buffOriginTone,
  buildCalculatorBuffCards,
  buildCalculatorFactFields,
  calculatorBuffChoices,
  calculatorHitChoices,
  isBuffCardLocked,
  reactionNames,
  stellarStages,
  type CalculatorBuff,
  type CalculatorBuffCard,
  type CalculatorHitChoice,
} from '../../entities/combat';
import { damageFamilyLabel, realElementLabel } from '../../shared/lib/workbench-labels';
import type {
  ReverseActiveBuffSummary,
  ReverseDamageInput,
  ReverseDamageMatch,
  ReverseDamageResult,
} from './types';

interface ReverseDamageHooks {
  onProgress?: (progress: ReverseSearchProgress) => void;
  shouldAbort?: () => boolean;
}

const ENGINE_STELLAR_STAGES = stellarStages.flatMap(stage => {
  const coefficient = stellarSwirlCoefficients[stage.id];
  return coefficient !== undefined ? [{ id: stage.id, element: stage.element, coefficient }] : [];
});

const STELLAR_STAGE_NAME_BY_ID = new Map<string, string>(stellarStages.map(stage => [stage.id, stage.name]));

const actorNameMap = (project: Project) =>
  new Map(project.candidate.actors.map(m => [m.id, m.build?.character.identity.name ?? m.name ?? m.id]));

function toReverseChoice(choice: CalculatorBuff): ReverseBuffChoice {
  const triggerKind = choice.trigger?.guaranteed
    ? 'guaranteed'
    : choice.trigger?.skill
      ? 'skill'
      : choice.trigger?.confirm
        ? 'confirm'
        : undefined;
  const { controls, trigger } = choice;
  return {
    id: choice.id,
    ownerId: choice.ownerId,
    effect: choice.effect,
    explicit: choice.explicit,
    ...(triggerKind ? { triggerKind } : {}),
    ...(trigger?.timing?.durationMs !== undefined ? { durationMs: trigger.timing.durationMs } : {}),
    ...(controls.toggleFact ? { toggleKey: controls.toggleFact, toggleSubject: controls.toggleSubject } : {}),
    requirements: controls.requirements,
    ...(controls.anyRequirements?.length ? { anyRequirements: controls.anyRequirements } : {}),
    fields: controls.fields,
    ...(controls.stacks ? { stacks: controls.stacks } : {}),
    ...(controls.fieldMaxes ? { fieldMaxes: controls.fieldMaxes } : {}),
    ...(controls.hp ? { hp: controls.hp } : {}),
    checked: choice.checked,
  };
}

function cardTiersOf(card: CalculatorBuffCard): ReverseBuffAtom['tiers'] {
  return card.tiers?.length
    ? card.tiers.map(t => ({
      id: t.id,
      label: t.label,
      activeIds: t.activeItems.map(i => i.id),
      inactiveIds: t.inactiveItems.map(i => i.id),
      facts: t.facts,
    }))
    : undefined;
}

function cardsToAtoms(cards: readonly CalculatorBuffCard[], project?: Project): ReverseBuffAtom[] {
  const actorConstellations = new Map(
    (project?.candidate.actors ?? []).map(entry => [entry.id, entry.build?.constellation]),
  );
  const effectAppliesByOwner = new Map<string, Map<string, NonNullable<ReverseBuffAtom['appliesTo']>>>();
  for (const actor of project?.candidate.actors ?? []) {
    if (!actor.build) continue;
    const map = new Map<string, NonNullable<ReverseBuffAtom['appliesTo']>>();
    const entities = [actor.build.character, ...(actor.build.weapon ? [actor.build.weapon] : []), ...actor.build.sets];
    for (const entity of entities) {
      for (const eff of entity.calculation.bundle.effects) {
        if (!eff.appliesTo || !Object.keys(eff.appliesTo).length) continue;
        map.set(definitionKey(eff.identity), eff.appliesTo);
        if (eff.buff) map.set(definitionKey(eff.buff), eff.appliesTo);
      }
    }
    effectAppliesByOwner.set(actor.id, map);
  }
  return cards.map(card => {
    const ownerEffects = effectAppliesByOwner.get(card.primary.ownerId);
    const allApplies = card.items.map(i => ownerEffects?.get(definitionKey(i.effect)));
    const sharedAppliesTo = allApplies.length === 1 ? allApplies[0] : undefined;
    const tiers = cardTiersOf(card);
    return {
      key: card.key,
      primary: toReverseChoice(card.primary),
      items: card.items.map(toReverseChoice),
      relevant: card.relevant,
      locked: isBuffCardLocked(card),
      ...(tiers ? { tiers } : {}),
      ...(card.defaultTierId ? { defaultTierId: card.defaultTierId } : {}),
      ...(project ? { ownerConstellation: actorConstellations.get(card.primary.ownerId) } : {}),
      ...(sharedAppliesTo ? { appliesTo: sharedAppliesTo } : {}),
    };
  });
}

/** Return all buff cards (including `card` itself) linked by the same underlying stack or state fact. */
export function linkedBuffCards(
  allCards: readonly CalculatorBuffCard[],
  card: CalculatorBuffCard,
  project?: Project,
): CalculatorBuffCard[] {
  const keys = new Set(linkedBuffAtomKeys(cardsToAtoms(allCards, project), card.key));
  return allCards.filter(entry => keys.has(entry.key));
}

/** Collect all buff cards visible for the given actor/team (used by CalculatorBuffPicker (mode="reverse") and live estimation). */
export function collectTeamReverseBuffCards(
  project: Project,
  actorId: string,
  lockedHit?: ReverseLockedHit,
  lockedHitDamage?: DamageRequest,
) {
  const base = makeReverseBaseProject(project);
  const actor = base.candidate.actors.find(entry => entry.id === actorId);
  const actorNames = actorNameMap(base);
  if (!actor?.build) {
    return {
      groups: [] as ReturnType<typeof buildCalculatorBuffCards>,
      cards: [] as CalculatorBuffCard[],
      choices: [] as CalculatorBuff[],
      actorNames,
    };
  }

  let damage = lockedHitDamage ? cloneReverseDamage(lockedHitDamage) : emptyReverseDamageRequest();
  let recordId: string | undefined;
  if (lockedHit?.kind === 'hit') {
    damage.hit = { ...lockedHit.hitRef, definition: { ...lockedHit.hitRef.definition } };
    recordId = 'rev-probe';
    base.timeline.push({ id: recordId, actor: actorId, kind: 'damage', timeMs: 0, order: 0, damage });
    const rec = reconcileCalculatorHitState(base, actorId, damage, 0, recordId);
    damage = rec.damage;
    base.timeline = rec.project.timeline;
    base.buffs = rec.project.buffs;
    base.effectRevisions = rec.project.effectRevisions;
    base.candidate = project.candidate;
    if (project.reactionRules) base.reactionRules = project.reactionRules;
  } else if (lockedHit?.kind === 'reaction' && base.reactionRules) {
    const el = lockedHit.element ?? (
      isTransformative(lockedHit.family)
        ? transformativeElements[lockedHit.family][0]
        : lockedHit.family === 'stellar-swirl'
          ? 'anemo'
          : SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS[lockedHit.family]
    );
    recordId = appendSingleContributorReaction(
      base,
      actorId,
      lockedHit.family,
      el,
      0,
      base.reactionRules,
      undefined,
      lockedHit.coefficient,
    );
  }
  const intervals = calculatorIntervals(base, actorId, 0, recordId);
  const choices = calculatorBuffChoices(base, actorId, damage, 0, recordId, intervals);
  const selectedBinding = damage.hit.hitId ? findBuildHit(actor.build, damage.hit) : undefined;
  const factFields = buildCalculatorFactFields({
    project: base,
    selectedBinding,
    hitOwner: actor,
    damage,
    hitTimeMs: 0,
    recordId,
    buffs: choices,
    mainPageFactKeys: new Set<string>(),
  });
  const groups = buildCalculatorBuffCards({
    choices,
    current: withCurrentConditions(damage, intervals, actorId),
    changes: new Map(),
    fields: factFields,
    hitOwnerId: actorId,
    actorNames,
  });
  return { groups, cards: groups.flatMap(g => g.cards), choices, actorNames };
}

function formatInfusionLabel(infusion?: ReverseScenarioSpec['infusion']): string | undefined {
  if (!infusion) return undefined;
  if (infusion.kind === 'party') return `${realElementLabel(infusion.element)}附魔`;
  if (infusion.kind === 'personal') return `${realElementLabel(infusion.element)}自身附魔`;
  return `${realElementLabel(infusion.element)}转化`;
}

function formatScenarioLabel(
  scenario: ReverseScenarioSpec,
  hitChoice: CalculatorHitChoice | undefined,
): string {
  if (hitChoice) {
    return hitChoice.alias ? `${hitChoice.alias}（${hitChoice.name}）` : hitChoice.name;
  }
  if (scenario.standalone) {
    const stageName = scenario.standalone.stageId ? STELLAR_STAGE_NAME_BY_ID.get(scenario.standalone.stageId) : undefined;
    if (stageName) return `${damageFamilyLabel(scenario.standalone.family)}（${stageName}）`;
    if (scenario.standalone.family === 'swirl') {
      return `${damageFamilyLabel(scenario.standalone.family)}（${realElementLabel(scenario.standalone.element)}）`;
    }
    return damageFamilyLabel(scenario.standalone.family);
  }
  return scenario.input.label;
}

function formatScenarioProgressLabel(
  scenario: ReverseScenarioSpec,
  hitChoiceByKey: ReadonlyMap<string, CalculatorHitChoice>,
): string {
  const hitChoice = scenario.hitRef
    ? hitChoiceByKey.get(`${definitionKey(scenario.hitRef.definition)}:${scenario.hitRef.hitId}`)
    : undefined;
  const label = formatScenarioLabel(scenario, hitChoice);
  const critLabel = scenario.crit === 'critical' ? '暴击' : '未暴击';
  if (scenario.standalone) {
    return `${label}（${critLabel}）`;
  }
  const detail = [
    scenario.reaction === 'none' ? undefined : reactionNames[scenario.reaction],
    critLabel,
  ].filter(Boolean).join(' ');
  return `${hitChoice?.code ?? label}（${detail}）`;
}

function decorateMatch(
  workflowMatch: ReverseWorkflowMatch,
  input: ReverseDamageInput,
  hitChoiceByKey: ReadonlyMap<string, CalculatorHitChoice>,
  cardByKey: ReadonlyMap<string, CalculatorBuffCard>,
  atomByKey: ReadonlyMap<string, ReverseBuffAtom>,
): ReverseDamageMatch {
  const { scenario, raw, canonicalProject, canonicalReal, predictedDamage, absDelta } = workflowMatch;
  const { actorId, recordId } = scenario.input;
  const intervals = calculatorIntervals(canonicalProject, actorId, 0, recordId);
  const rec = canonicalProject.timeline.find(e => e.id === recordId);
  const finalDamage = rec?.damage ?? raw.damage;
  const buffs = calculatorBuffChoices(canonicalProject, actorId, finalDamage, 0, recordId, intervals);

  const liveStackLabel = (key: string, ownerId: string, fallback?: string): string | undefined => {
    const atom = atomByKey.get(key);
    const spec = atom ? getAtomStackField(atom) : undefined;
    if (!spec) return fallback;
    const val = calculatorFactValue(finalDamage, spec.key, ownerId, spec.subject);
    if (typeof val === 'number' && Number.isFinite(val)) return `${Math.round(val)}${spec.unit === 'count' ? '层' : '点'}`;
    return fallback;
  };

  const activeBuffs: ReverseActiveBuffSummary[] = [];
  const pushCard = (
    card: CalculatorBuffCard,
    opts: { lockedOn: boolean; inherent: boolean; tierLabel?: string; stackSummary?: string },
  ) => {
    activeBuffs.push({
      cardKey: card.key,
      title: buffDisplayName(card.primary),
      source: card.primary.source,
      originTag: card.primary.originTag,
      icon: card.primary.icon,
      tone: buffOriginTone(card.primary),
      valueText: card.valueText,
      ...(opts.tierLabel ? { tierLabel: opts.tierLabel } : {}),
      ...(opts.stackSummary ? { stackSummary: opts.stackSummary } : {}),
      lockedOn: opts.lockedOn,
      inherent: opts.inherent,
    });
  };

  for (const key of raw.inherentKeys) {
    const card = cardByKey.get(key);
    if (card) pushCard(card, { lockedOn: false, inherent: true });
  }
  for (const key of raw.lockedOnKeys) {
    const card = cardByKey.get(key);
    if (!card) continue;
    const c = raw.effectiveLocks[key];
    pushCard(card, {
      lockedOn: true,
      inherent: false,
      tierLabel: c?.activeTierId ? card.tiers?.find(t => t.id === c.activeTierId)?.label : undefined,
      stackSummary: liveStackLabel(key, card.primary.ownerId),
    });
  }
  for (const key of raw.unknownKeys) {
    const a: ReverseBuffAssignment | undefined = raw.assignments.get(key);
    if (!a || a.kind === 'off') continue;
    const card = cardByKey.get(key);
    if (!card || !calculatorBuffChecked(card.primary, finalDamage, true)) continue;
    pushCard(card, {
      lockedOn: false,
      inherent: false,
      tierLabel: a.tierLabel,
      stackSummary: liveStackLabel(key, card.primary.ownerId, a.stackLabel),
    });
  }

  const hitChoice = scenario.hitRef
    ? hitChoiceByKey.get(`${definitionKey(scenario.hitRef.definition)}:${scenario.hitRef.hitId}`)
    : undefined;
  const label = formatScenarioLabel(scenario, hitChoice);
  const infusionLabel = formatInfusionLabel(scenario.infusion);
  const hitInputSummary = scenario.inputValues?.length ? `输入 ${scenario.inputValues.join('/')}` : undefined;
  const document: DamageCalculatorDocument = {
    kind: 'damage-calculator',
    ...(input.team ? { team: { id: input.team.id, name: input.team.name } } : {}),
    project: canonicalProject,
    actorId,
    recordId,
  };

  return {
    id: raw.sig,
    ...(hitChoice ? { hitChoice } : {}),
    label,
    element: scenario.element,
    crit: scenario.crit,
    reaction: scenario.reaction,
    ...(infusionLabel ? { infusionLabel } : {}),
    ...(hitInputSummary ? { hitInputSummary } : {}),
    predictedDamage,
    absDelta,
    activeBuffs,
    real: canonicalReal,
    buffs,
    document,
  };
}

/** Compute a fast (<1ms) live search-space estimate for UI feedback as the user locks known conditions. */
export function estimateReverseSearchSpace(
  input: ReverseDamageInput,
  precomputedCards?: readonly CalculatorBuffCard[],
): ReverseSearchEstimate {
  const parsedProject = projectSchema.safeParse(input.project);
  const project = parsedProject.success ? parsedProject.data : input.project;
  const lockedHitDamage = input.lockedHit?.kind === 'hit' ? input.lockedHit.damage : undefined;
  const cards = precomputedCards ?? collectTeamReverseBuffCards(project, input.actorId, input.lockedHit, lockedHitDamage).cards;
  const atoms = cardsToAtoms(cards, project);
  return estimateReverseSearchSpacePure({
    project,
    actorId: input.actorId,
    atoms,
    lockedTarget: input.lockedHit,
    stellarStages: ENGINE_STELLAR_STAGES,
    query: {
      critFilter: input.options.critFilter,
      includeStandaloneReactions: input.options.includeStandaloneReactions,
      damageGroups: input.options.damageGroups,
      reactions: input.options.reactions,
      elements: input.options.elements,
      locks: input.options.buffConstraints as Readonly<Record<string, ReverseBuffLock>>,
    },
  });
}

/** Reverse-infer the closest hit types, reactions, crit states, and buff combinations ranked by distance to target damage. */
export function runReverseDamageSearch(input: ReverseDamageInput, hooks?: ReverseDamageHooks): ReverseDamageResult {
  const maxResults = Math.max(1, input.maxResults ?? 6);
  const lockedHitDamage = input.lockedHit?.kind === 'hit' ? input.lockedHit.damage : undefined;
  if (!Number.isFinite(input.options.targetDamage) || input.options.targetDamage <= 0) {
    return {
      status: 'completed',
      matches: [],
      stats: { candidateHits: 0, survivingHits: 0, evaluated: 0, pruned: 0, elapsedMs: 0, truncated: false },
      message: '请填写大于 0 的目标伤害值。',
    };
  }

  hooks?.onProgress?.({
    phase: 'preparing',
    hitsTotal: 0,
    hitsScanned: 0,
    hitsPruned: 0,
    stageDone: 0,
    stageTotal: 0,
    currentLabel: '正在整理候选分段与增益',
    evaluated: 0,
    pruned: 0,
    matchesFound: 0,
    ratio: 0,
  });

  const parsedProject = projectSchema.safeParse(input.project);
  const project = parsedProject.success ? parsedProject.data : input.project;
  const actor = project.candidate.actors.find(entry => entry.id === input.actorId);
  const hitChoices = actor?.build
    ? calculatorHitChoices(
      actor.build.character,
      actor.build,
      createTalentRankReader(project.candidate.actors),
      actor.build.character.metadata.calculator,
      project.candidate.actors,
      input.actorId,
    )
    : [];
  const hitChoiceByKey = new Map(hitChoices.map(c => [`${definitionKey(c.ref.definition)}:${c.ref.hitId}`, c]));

  const { cards, choices } = collectTeamReverseBuffCards(project, input.actorId, input.lockedHit, lockedHitDamage);
  const teamAtoms = cardsToAtoms(cards, project);
  const teamChoiceIds = new Set(choices.map(c => c.id));
  const workflowOut = runReverseDamageWorkflow(
    {
      project,
      projectValidated: parsedProject.success,
      actorId: input.actorId,
      atoms: teamAtoms,
      teamChoiceIds,
      lockedTarget: input.lockedHit,
      infusion: input.infusion,
      stellarStages: ENGINE_STELLAR_STAGES,
      maxResults,
      maxEvaluations: input.maxEvaluations,
      query: {
        targetDamage: input.options.targetDamage,
        critFilter: input.options.critFilter,
        includeStandaloneReactions: input.options.includeStandaloneReactions,
        damageGroups: input.options.damageGroups,
        reactions: input.options.reactions,
        elements: input.options.elements,
        locks: input.options.buffConstraints as Readonly<Record<string, ReverseBuffLock>>,
        enableBinarySearchStacks: input.options.enableBinarySearchStacks,
      },
    },
    {
      ...hooks,
      formatProgressLabel: scenario => formatScenarioProgressLabel(scenario, hitChoiceByKey),
    },
  );

  if (workflowOut.reasonCode === 'NO_CANDIDATE_SCENARIOS') {
    return {
      status: 'completed',
      matches: [],
      stats: workflowOut.stats,
      message: '当前筛选条件下没有可参与反推的伤害分段。',
    };
  }

  const cardByKey = new Map(cards.map(c => [c.key, c]));
  const atomByKey = new Map(teamAtoms.map(a => [a.key, a]));

  const nonInherentCount = (m: ReverseDamageMatch) => m.activeBuffs.filter(b => !b.inherent).length;
  const compareMatches = (a: ReverseDamageMatch, b: ReverseDamageMatch) => (
    Math.abs(a.absDelta - b.absDelta) > 1e-6
      ? a.absDelta - b.absDelta
      : nonInherentCount(a) - nonInherentCount(b) || a.label.localeCompare(b.label, 'zh-CN')
  );

  const rawMatches = workflowOut.matches
    .map(m => decorateMatch(m, input, hitChoiceByKey, cardByKey, atomByKey))
    .sort(compareMatches);

  const matches: ReverseDamageMatch[] = [];
  const seenCanon = new Set<string>();
  for (const m of rawMatches) {
    const buffSig = m.activeBuffs
      .filter(b => !b.inherent)
      .map(b => `${b.cardKey}:${b.tierLabel ?? ''}:${b.stackSummary ?? ''}`)
      .sort()
      .join('|');
    const rec = m.document.project.timeline.find(entry => entry.id === m.document.recordId);
    const hitKind = rec?.reactionEvent ? 'reaction' : 'hit';
    const hitKey = m.hitChoice?.ref.hitId ?? rec?.reactionEvent?.family ?? '';
    const key = `${hitKind}|${hitKey}|${m.element}|${m.crit}|${m.reaction}|${Math.round(m.predictedDamage * 100)}|${buffSig}`;
    if (seenCanon.has(key)) continue;
    seenCanon.add(key);
    matches.push(m);
    if (matches.length >= maxResults) break;
  }

  return {
    status: workflowOut.status,
    matches,
    stats: workflowOut.stats,
    ...(workflowOut.status === 'budget-reached'
      ? { message: `已达到单次计算预算，已展示当前最接近的前 ${matches.length} 组结果，可补充已知条件以进一步缩小范围。` }
      : {}),
  };
}
