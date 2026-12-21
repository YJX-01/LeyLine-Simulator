import {
  buildGroupedBuffVariables,
  evaluateTimeline,
  getAtomStackField,
  linkedBuffAtomKeys,
  resolveLinkedAtomLocks,
  runReverseSearch,
  type ReverseBuffAssignment,
  type ReverseBuffAtom,
  type ReverseBuffChoice,
  type ReverseBuffLock,
  type ReverseScenarioInput,
  type ReverseSearchMatch,
  type ReverseSearchProgress,
} from '@leyline/engine';
import { stellarSwirlCoefficients } from '@leyline/game-data';
import {
  DEFAULT_COMBAT_BASELINE,
  createTalentRankReader,
  definitionKey,
  findBuildHit,
  isTransformative,
  partyInfusionFact,
  projectSchema,
  putHitFact,
  transformativeElements,
  transformativeFamilies,
  talentInputMaximum,
  type CalculationBundle,
  type CombatFrame,
  type DamageCalculatorDocument,
  type DamageRequest,
  type Element,
  type Project,
  type ProjectReaction,
} from '@leyline/schema';
import { authoredHit, hitOrdinaryReactions } from '@leyline/schema/hit-bindings';
import {
  buffOriginTone,
  buildCalculatorBuffCards,
  buildCalculatorFactFields,
  calculatorAbsorbedElementSpec,
  calculatorBuffChecked,
  calculatorBuffChoices,
  calculatorCritProject,
  calculatorFactValue,
  calculatorHitChoices,
  calculatorHitElement,
  calculatorIntervals,
  calculatorPartyInfusionOptions,
  calculatorPersonalInfusion,
  damageGroupNames,
  emptyDamageRequest,
  prepareCalculatorEvaluationProject,
  reactionNames,
  reconcileCalculatorHitState,
  reconcileTeammateCalculatorEffects,
  stellarStages,
  withCurrentConditions,
  writeCalculatorPersonalInfusion,
  type CalculatorBuff,
  type CalculatorBuffCard,
  type CalculatorHitChoice,
} from '../calculator/worker';
import { addSingleContributorReaction, singleContributorLunarElements, type SingleContributorReaction } from '../workbench/real-project';
import { damageFamilyLabel, realElementLabel } from '../shared/workbench-labels';
import type {
  ReverseActiveBuffSummary,
  ReverseDamageGroupFilter,
  ReverseDamageInput,
  ReverseDamageMatch,
  ReverseDamageResult,
  ReverseLockedHit,
  ReverseOrdinaryReaction,
  ReverseSearchEstimate,
} from './types';

type LegacyReverseExtras = {
  lockedHit?: ReverseLockedHit;
  lockedHitDamage?: DamageRequest;
  partyInfusion?: 'any' | 'none' | 'pyro' | 'cryo' | 'hydro';
  personalInfusion?: 'any' | 'true' | 'false';
  absorbedElement?: 'any' | 'none' | Element;
  stellarSwirlCoefficients?: Readonly<Record<string, number>>;
  maxResults?: number;
  maxEvaluations?: number;
};

function resolveReverseInputs(input: ReverseDamageInput) {
  const legacy = input.options as ReverseDamageInput['options'] & LegacyReverseExtras;
  const lockedHit = input.lockedHit ?? legacy.lockedHit;
  const lockedHitDamage = (lockedHit?.kind === 'hit' ? lockedHit.damage : undefined) ?? legacy.lockedHitDamage;
  return {
    lockedHit,
    lockedHitDamage,
    partyInfusion: input.infusion?.party ?? legacy.partyInfusion,
    personalInfusion: input.infusion?.personal ?? legacy.personalInfusion,
    absorbedElement: input.infusion?.absorbed ?? legacy.absorbedElement,
    stellarSwirlCoefficients: legacy.stellarSwirlCoefficients ?? stellarSwirlCoefficients,
    maxResults: input.maxResults ?? legacy.maxResults,
    maxEvaluations: input.maxEvaluations ?? legacy.maxEvaluations,
  };
}

export interface ReverseDamageHooks {
  onProgress?: (progress: ReverseSearchProgress) => void;
  shouldAbort?: () => boolean;
}

const LUNAR_FAMILIES = Object.keys(singleContributorLunarElements) as (keyof typeof singleContributorLunarElements)[];

interface ScenarioMeta {
  id: string;
  hitKind: 'hit' | 'reaction';
  hitChoice?: CalculatorHitChoice;
  standalone?: { family: SingleContributorReaction; element: ProjectReaction['element']; coefficient?: number; stageName?: string };
  label: string;
  code?: string;
  sourceLabel: string;
  element: Element;
  crit: 'critical' | 'noncritical';
  reaction: ReverseOrdinaryReaction;
  infusionLabel?: string;
  hitInputSummary?: string;
  input: ReverseScenarioInput;
}

const cloneDamage = (damage: DamageRequest): DamageRequest => ({
  ...damage,
  hit: { ...damage.hit, definition: { ...damage.hit.definition } },
  ...(damage.facts ? { facts: damage.facts.map(row => ({ subject: row.subject, values: { ...row.values } })) } : {}),
  ...(damage.effectApplications ? { effectApplications: damage.effectApplications.map(app => ({ ...app })) } : {}),
  ...(damage.reaction && damage.reaction !== 'none' ? { reaction: { ...damage.reaction } } : {}),
});

const shallowCloneProject = (project: Project): Project => ({
  ...project,
  timeline: project.timeline.map(entry => ({
    ...entry,
    ...(entry.damage ? { damage: cloneDamage(entry.damage) } : {}),
    ...(entry.reactionEvent ? { reactionEvent: structuredClone(entry.reactionEvent) } : {}),
    ...(entry.facts ? { facts: structuredClone(entry.facts) } : {}),
  })),
  buffs: (project.buffs ?? []).map(buff => ({ ...buff, buff: { ...buff.buff } })),
  effectRevisions: project.effectRevisions?.map(rev => ({ ...rev })),
});

const makeBaseProject = (project: Project): Project => ({
  ...project,
  timeline: [],
  buffs: [],
  effectRevisions: undefined,
  combatBaseline: { ...DEFAULT_COMBAT_BASELINE, ...project.combatBaseline },
  ...(project.timing ? { timing: { ...project.timing, autoExpand: false } } : {}),
});

const actorNameMap = (project: Project) =>
  new Map(project.candidate.actors.map(m => [m.id, m.build?.character.identity.name ?? m.name ?? m.id]));

const matchesGroup = (group: ReverseDamageGroupFilter, filter?: readonly ReverseDamageGroupFilter[]) =>
  !filter?.length || filter.includes(group);

const projectWithCrit = (project: Project, recordId: string, crit: 'critical' | 'noncritical') =>
  calculatorCritProject(project, recordId, crit as Parameters<typeof calculatorCritProject>[2]);

function toReverseChoice(choice: CalculatorBuff): ReverseBuffChoice {
  const triggerKind = choice.guaranteedTrigger
    ? 'guaranteed'
    : choice.triggerSkill
      ? 'skill'
      : choice.confirmTrigger
        ? 'confirm'
        : undefined;
  return {
    id: choice.id,
    ownerId: choice.ownerId,
    effect: choice.effect,
    explicit: choice.explicit,
    ...(triggerKind ? { triggerKind } : {}),
    ...(choice.timing?.durationMs !== undefined ? { durationMs: choice.timing.durationMs } : {}),
    ...(choice.toggleFact ? { toggleKey: choice.toggleFact, toggleSubject: choice.toggleSubject } : {}),
    requirements: choice.requirements,
    ...(choice.anyRequirements?.length ? { anyRequirements: choice.anyRequirements } : {}),
    fields: choice.fields,
    ...(choice.stacks ? { stacks: choice.stacks } : {}),
    ...(choice.fieldMaxes ? { fieldMaxes: choice.fieldMaxes } : {}),
    ...(choice.hp ? { hp: choice.hp } : {}),
    checked: choice.checked,
  };
}

function cardsToAtoms(cards: readonly CalculatorBuffCard[], project: Project): ReverseBuffAtom[] {
  const actorConstellations = new Map(
    project.candidate.actors.map(entry => [entry.id, entry.build?.constellation]),
  );
  const effectAppliesByOwner = new Map<string, Map<string, NonNullable<ReverseBuffAtom['appliesTo']>>>();
  for (const actor of project.candidate.actors) {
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
    const primary = toReverseChoice(card.primary);
    const items = card.items.map(toReverseChoice);
    const ownerEffects = effectAppliesByOwner.get(card.primary.ownerId);
    const allApplies = card.items.map(i => ownerEffects?.get(definitionKey(i.effect)));
    const sharedAppliesTo = allApplies.length === 1 ? allApplies[0] : undefined;
    return {
      key: card.key,
      primary,
      items,
      relevant: card.relevant,
      locked: card.locked,
      ...(card.tiers?.length
        ? {
            tiers: card.tiers.map(t => ({
              id: t.id,
              label: t.label,
              activeIds: t.activeItems.map(i => i.id),
              inactiveIds: t.inactiveItems.map(i => i.id),
              facts: t.facts,
            })),
          }
        : {}),
      ...(card.defaultTierId ? { defaultTierId: card.defaultTierId } : {}),
      ownerConstellation: actorConstellations.get(card.primary.ownerId),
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
  const atoms = project ? cardsToAtoms(allCards, project) : allCards.map(c => ({
    key: c.key,
    primary: toReverseChoice(c.primary),
    items: c.items.map(toReverseChoice),
    relevant: c.relevant,
    locked: c.locked,
    ...(c.tiers?.length ? { tiers: c.tiers.map(t => ({ id: t.id, label: t.label, activeIds: t.activeItems.map(i => i.id), inactiveIds: t.inactiveItems.map(i => i.id), facts: t.facts })) } : {}),
  }));
  const keys = new Set(linkedBuffAtomKeys(atoms, card.key));
  return allCards.filter(entry => keys.has(entry.key));
}

/** Collect all buff cards visible for the given actor/team (used by ReverseBuffPicker and live estimation). */
export function collectTeamReverseBuffCards(
  project: Project,
  actorId: string,
  lockedHit?: ReverseLockedHit,
  lockedHitDamage?: DamageRequest,
) {
  const base = makeBaseProject(project);
  const actor = base.candidate.actors.find(entry => entry.id === actorId);
  const actorNames = actorNameMap(base);
  if (!actor?.build) {
    return { groups: [] as ReturnType<typeof buildCalculatorBuffCards>, cards: [] as CalculatorBuffCard[], choices: [] as CalculatorBuff[], actorNames };
  }

  let damage = lockedHitDamage ? cloneDamage(lockedHitDamage) : emptyDamageRequest();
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
    const el = lockedHit.element ?? (isTransformative(lockedHit.family)
      ? transformativeElements[lockedHit.family][0]
      : lockedHit.family === 'stellar-swirl' ? 'anemo' : singleContributorLunarElements[lockedHit.family]);
    recordId = addSingleContributorReaction(base, actorId, lockedHit.family, el, 0, base.reactionRules, undefined, lockedHit.coefficient);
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

function buildScenarios(input: ReverseDamageInput, teamChoiceIds: ReadonlySet<string>): ScenarioMeta[] {
  const { project, actorId, options } = input;
  const resolved = resolveReverseInputs(input);
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  if (!actor?.build) return [];
  const build = actor.build;
  const character = build.character;
  const allChoices = calculatorHitChoices(character, build, createTalentRankReader(project.candidate.actors), character.metadata.calculator, project.candidate.actors, actorId);
  const scenarios: ScenarioMeta[] = [];
  const allowedCrit: ('critical' | 'noncritical')[] = options.critFilter === 'any' ? ['critical', 'noncritical'] : [options.critFilter];
  const locked = resolved.lockedHit;

  if (locked?.kind !== 'reaction') {
    const candidateHits = locked?.kind === 'hit'
      ? allChoices.filter(c => c.hitId === locked.hitId && definitionKey(c.ref.definition) === definitionKey(locked.hitRef.definition))
      : allChoices.filter(c => c.available && !c.teamRequirement && matchesGroup(c.group, options.damageGroups));

    for (const choice of candidateHits) {
      const selected = findBuildHit(build, choice.ref);
      if (!selected) continue;
      const baseProject = makeBaseProject(project);
      const recordId = 'rev-hit';
      const initialDamage: DamageRequest = locked?.kind === 'hit' && resolved.lockedHitDamage
        ? cloneDamage(resolved.lockedHitDamage)
        : emptyDamageRequest();
      initialDamage.hit = { ...choice.ref, definition: { ...choice.ref.definition } };
      baseProject.timeline.push({ id: recordId, actor: actorId, kind: 'damage', timeMs: 0, order: 0, damage: initialDamage });

      const rec = reconcileCalculatorHitState(baseProject, actorId, initialDamage, 0, recordId);
      const recProject: Project = { ...rec.project, candidate: project.candidate, ...(project.reactionRules ? { reactionRules: project.reactionRules } : {}) };
      const recDamage = rec.damage;
      reconcileTeammateCalculatorEffects(recProject, recDamage, actorId, teamChoiceIds, 0, recordId);
      const recTimelineEntry = recProject.timeline.find(e => e.id === recordId);
      if (recTimelineEntry) recTimelineEntry.damage = recDamage;

      const partyOpts = calculatorPartyInfusionOptions(recProject, recDamage, selected, actorId, 0, recordId);
      const personalSpec = calculatorPersonalInfusion(selected, build.constellation, actorId);
      const selectablePersonal = personalSpec && !personalSpec.defaultValue ? personalSpec : undefined;
      const absorbedSpec = calculatorAbsorbedElementSpec(selected, recProject.candidate.actors, actorId);

      let elVariants: { damage: DamageRequest; infusionLabel?: string }[] = [{ damage: cloneDamage(recDamage) }];
      if (partyOpts.size > 0) {
        const vals = resolved.partyInfusion && resolved.partyInfusion !== 'any' ? [resolved.partyInfusion] : ['none', ...partyOpts.keys()];
        elVariants = elVariants.flatMap(v => vals.map(val => {
          const next = cloneDamage(v.damage);
          putHitFact(next.facts ??= [], { kind: 'event' }, partyInfusionFact, { kind: 'enum', value: val });
          return { damage: next, infusionLabel: val === 'none' ? v.infusionLabel : `${realElementLabel(val)}附魔` };
        }));
      }
      if (selectablePersonal) {
        const vals = resolved.personalInfusion === 'true' ? [true] : resolved.personalInfusion === 'false' ? [false] : [false, true];
        elVariants = elVariants.flatMap(v => vals.map(val => {
          const next = cloneDamage(v.damage);
          writeCalculatorPersonalInfusion(next, actorId, selectablePersonal.key, val);
          return { damage: next, infusionLabel: val ? `${realElementLabel(selectablePersonal.element)}自身附魔` : v.infusionLabel };
        }));
      }
      if (absorbedSpec) {
        const allAbs = [...(absorbedSpec.allowNone ? ['none'] : []), ...absorbedSpec.options];
        const vals = resolved.absorbedElement && resolved.absorbedElement !== 'any' ? (allAbs.includes(resolved.absorbedElement) ? [resolved.absorbedElement] : []) : allAbs;
        elVariants = elVariants.flatMap(v => vals.map(val => {
          const next = cloneDamage(v.damage);
          putHitFact(next.facts ??= [], { kind: 'event' }, 'absorbedElement', { kind: 'enum', value: val });
          return { damage: next, infusionLabel: val === 'none' ? v.infusionLabel : `${realElementLabel(val)}转化` };
        }));
      }

      const sourceLabel = choice.iconKind === 'weapons' ? '武器' : choice.iconKind === 'artifacts' ? '圣遗物' : (damageGroupNames[choice.group] ?? choice.source);
      const label = choice.alias ? `${choice.alias}（${choice.name}）` : choice.name;
      for (const elVar of elVariants) {
        const effectiveElement = calculatorHitElement(recProject, elVar.damage, selected, actorId, 0, recordId) as Element;
        if (options.elements?.length && !options.elements.includes(effectiveElement)) continue;
        const legalRx: ReverseOrdinaryReaction[] = ['none', ...(hitOrdinaryReactions(selected.hit, effectiveElement) as ReverseOrdinaryReaction[])];
        const rxList = options.reactions?.length ? legalRx.filter(r => options.reactions!.includes(r)) : legalRx;
        const critList = selected.hit.critical === 'always' ? allowedCrit.filter(c => c === 'critical') : allowedCrit;
        let inputVars: { facts: DamageRequest['facts']; parts: string[] }[] = [{ facts: elVar.damage.facts?.map(row => ({ subject: row.subject, values: { ...row.values } })), parts: [] }];
        if (locked?.kind !== 'hit' && selected.talent?.inputs?.length) {
          for (const inp of selected.talent.inputs) {
            const max = talentInputMaximum(inp, build.constellation);
            const vals = inp.integer && max - inp.min <= 4 ? Array.from({ length: max - inp.min + 1 }, (_, i) => inp.min + i) : max > inp.min ? [inp.min, max] : [inp.min];
            inputVars = inputVars.flatMap(v => vals.map(val => {
              const facts = (v.facts ?? []).map(row => ({ subject: row.subject, values: { ...row.values } }));
              putHitFact(facts, { kind: 'event' }, inp.id, { ...inp.type, value: val });
              return { facts, parts: vals.length > 1 ? [...v.parts, `${val}`] : v.parts };
            }));
          }
        }
        const authoredFamily = authoredHit(character.metadata, selected.talent?.id, selected.hit.id)?.family;
        const hitFamilies = Object.keys(selected.hit.damage);
        const primaryFamily = typeof authoredFamily === 'string'
          ? authoredFamily
          : (!selected.talent ? (hitFamilies[0] ?? 'ordinary') : 'ordinary');
        for (const iv of inputVars) {
          const summary = iv.parts.length ? `输入 ${iv.parts.join('/')}` : undefined;
          for (const reaction of rxList) {
            for (const crit of critList) {
              const sProject = shallowCloneProject(recProject);
              const sDamage = cloneDamage(elVar.damage);
              sDamage.facts = iv.facts?.map(row => ({ subject: row.subject, values: { ...row.values } }));
              sDamage.crit = crit;
              sDamage.reaction = reaction === 'none' ? 'none' : { type: reaction, trigger: 'record-owner' };
              const recEntry = sProject.timeline.find(e => e.id === recordId);
              if (recEntry) recEntry.damage = sDamage;
              const id = `hit:${definitionKey(choice.ref.definition)}:${choice.hitId}:${effectiveElement}:${elVar.infusionLabel ?? ''}:${summary ?? ''}:${reaction}:${crit}`;
              const hitFrame: CombatFrame['hit'] = {
                skillId: selected.talent?.id ?? null,
                hitId: selected.hit.id,
                category: selected.hit.category,
                element: effectiveElement,
                family: primaryFamily,
                origin: selected.hit.origin,
                reactionId: reaction === 'none' ? null : reaction,
              };
              const detail = [reaction === 'none' ? undefined : reactionNames[reaction], crit === 'critical' ? '暴击' : '未暴击'].filter(Boolean).join('·');
              scenarios.push({
                id,
                hitKind: 'hit',
                hitChoice: choice,
                label,
                code: choice.code,
                sourceLabel,
                element: effectiveElement,
                crit,
                reaction,
                infusionLabel: elVar.infusionLabel,
                hitInputSummary: summary,
                input: { id, label, progressLabel: `${choice.code ?? label}（${detail}）`, actorId, recordId, crit, project: sProject, damage: sDamage, hitFrame },
              });
            }
          }
        }
      }
    }
  }

  const rules: CalculationBundle | undefined = project.reactionRules;
  if (rules && (locked?.kind === 'reaction' || options.includeStandaloneReactions)) {
    const coeffs = resolved.stellarSwirlCoefficients;
    const pushStandalone = (family: SingleContributorReaction, element: ProjectReaction['element'], coefficient: number | undefined, stageName: string | undefined, critModes: ('critical' | 'noncritical')[]) => {
      if (options.elements?.length && !options.elements.includes(element as Element)) return;
      for (const crit of critModes) {
        const sProject = makeBaseProject(project);
        const recordId = addSingleContributorReaction(sProject, actorId, family, element, 0, rules, undefined, coefficient);
        const recEntry = sProject.timeline.find(e => e.id === recordId);
        if (recEntry?.reactionEvent) recEntry.reactionEvent.contributors = recEntry.reactionEvent.contributors.map(o => ({ ...o, crit }));
        const sDamage: DamageRequest = { ...emptyDamageRequest(), crit };
        reconcileTeammateCalculatorEffects(sProject, sDamage, actorId, teamChoiceIds, 0, recordId);
        if (recEntry?.reactionEvent) recEntry.reactionEvent.facts = sDamage.facts;
        const label = stageName ? `${damageFamilyLabel(family)}（${stageName}）` : family === 'swirl' ? `${damageFamilyLabel(family)}（${realElementLabel(element)}）` : damageFamilyLabel(family);
        const id = `reaction:${family}:${element}:${coefficient ?? ''}:${crit}`;
        const hitFrame: CombatFrame['hit'] = {
          skillId: null,
          hitId: null,
          category: null,
          element,
          origin: 'reaction',
          family: isTransformative(family) ? 'transformative' : family,
          reactionId: family,
        };
        scenarios.push({
          id,
          hitKind: 'reaction',
          standalone: { family, element, coefficient, stageName },
          label,
          sourceLabel: isTransformative(family) ? '剧变反应' : '独立反应',
          element: element as Element,
          crit,
          reaction: 'none',
          input: { id, label, progressLabel: `${label}（${crit === 'critical' ? '暴击' : '未暴击'}）`, actorId, recordId, crit, project: sProject, damage: sDamage, hitFrame },
        });
      }
    };
    if (locked?.kind === 'reaction') {
      const el = locked.element ?? (isTransformative(locked.family) ? transformativeElements[locked.family][0] : locked.family === 'stellar-swirl' ? 'anemo' : singleContributorLunarElements[locked.family]);
      pushStandalone(locked.family, el, locked.coefficient, undefined, allowedCrit);
    } else {
      if (matchesGroup('reaction', options.damageGroups)) {
        for (const family of transformativeFamilies) {
          for (const el of family === 'swirl' ? transformativeElements.swirl : [transformativeElements[family][0]]) {
            pushStandalone(family, el, undefined, undefined, options.critFilter === 'critical' ? ['critical'] : ['noncritical']);
          }
        }
      }
      if (matchesGroup('lunar-reaction', options.damageGroups)) {
        for (const family of LUNAR_FAMILIES) pushStandalone(family, singleContributorLunarElements[family], undefined, undefined, allowedCrit);
      }
      if (matchesGroup('stellar-reaction', options.damageGroups)) {
        for (const stage of stellarStages) {
          const coeff = coeffs[stage.id];
          if (coeff !== undefined) pushStandalone('stellar-swirl', stage.element, coeff, stage.name, allowedCrit);
        }
      }
    }
  }
  return scenarios;
}

function makeMatch(
  meta: ScenarioMeta,
  raw: ReverseSearchMatch,
  input: ReverseDamageInput,
  cardByKey: ReadonlyMap<string, CalculatorBuffCard>,
  atomByKey: ReadonlyMap<string, ReverseBuffAtom>,
): ReverseDamageMatch {
  const { actorId, recordId } = meta.input;
  const canonicalPrepared = prepareCalculatorEvaluationProject(raw.preparedProject, actorId, recordId);
  const canonicalCrit = projectWithCrit(canonicalPrepared, recordId, meta.crit);
  const canonicalPoint = evaluateTimeline(canonicalCrit).points.find(e => e.id === recordId);
  const predicted = canonicalPoint?.value != null && Number.isFinite(canonicalPoint.value) ? canonicalPoint.value : raw.predictedDamage;
  const canonicalReal = canonicalPoint?.real!;
  const delta = predicted - input.options.targetDamage;
  const intervals = calculatorIntervals(canonicalCrit, actorId, 0, recordId);
  const rec = canonicalCrit.timeline.find(e => e.id === recordId);
  const finalDamage = rec?.damage ?? raw.damage;
  const buffs = calculatorBuffChoices(canonicalCrit, actorId, finalDamage, 0, recordId, intervals);

  const liveStackLabel = (key: string, ownerId: string, fallback?: string): string | undefined => {
    const atom = atomByKey.get(key);
    const spec = atom ? getAtomStackField(atom) : undefined;
    if (!spec) return fallback;
    const val = calculatorFactValue(finalDamage, spec.key, ownerId, spec.subject);
    if (typeof val === 'number' && Number.isFinite(val)) return `${Math.round(val)}${spec.unit === 'count' ? '层' : '点'}`;
    return fallback;
  };

  const activeBuffs: ReverseActiveBuffSummary[] = [];
  const pushCard = (card: CalculatorBuffCard, opts: { lockedOn: boolean; inherent: boolean; tierLabel?: string; stackSummary?: string }) => {
    activeBuffs.push({
      cardKey: card.key,
      title: card.title,
      source: card.source,
      originTag: card.originTag,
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

  const document: DamageCalculatorDocument = {
    kind: 'damage-calculator',
    ...(input.team ? { team: { id: input.team.id, name: input.team.name } } : {}),
    project: shallowCloneProject(canonicalCrit),
    actorId,
    recordId,
  };
  return {
    id: raw.sig,
    actorId,
    hitKind: meta.hitKind,
    ...(meta.hitChoice ? { hitChoice: meta.hitChoice } : {}),
    ...(rec?.reactionEvent ? { standalone: rec.reactionEvent } : {}),
    label: meta.label,
    ...(meta.code ? { code: meta.code } : {}),
    sourceLabel: meta.sourceLabel,
    element: meta.element,
    crit: meta.crit,
    reaction: meta.reaction,
    ...(meta.reaction !== 'none' ? { reactionLabel: reactionNames[meta.reaction] } : {}),
    ...(meta.infusionLabel ? { infusionLabel: meta.infusionLabel } : {}),
    ...(meta.hitInputSummary ? { hitInputSummary: meta.hitInputSummary } : {}),
    predictedDamage: predicted,
    roundedDamage: Math.round(predicted),
    delta,
    absDelta: Math.abs(delta),
    activeBuffs,
    activeBuffCount: activeBuffs.filter(b => !b.inherent).length,
    real: canonicalReal,
    damage: finalDamage,
    buffs,
    document,
  };
}

/** Compute a fast (<1ms) live search-space estimate for UI feedback as the user locks known conditions. */
export function estimateReverseSearchSpace(input: ReverseDamageInput, precomputedCards?: readonly CalculatorBuffCard[]): ReverseSearchEstimate {
  const { project, actorId, options } = input;
  const resolved = resolveReverseInputs(input);
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  if (!actor?.build) return { candidateHits: 0, scenarioCount: 0, unknownBuffCount: 0, lockedOnCount: 0, lockedOffCount: 0, estimatedCombinations: 0 };
  const build = actor.build;
  const allChoices = calculatorHitChoices(build.character, build, createTalentRankReader(project.candidate.actors), build.character.metadata.calculator, project.candidate.actors, actorId);
  const critMul = options.critFilter === 'any' ? 2 : 1;
  let candidateHits = 0;
  let scenarioCount = 0;

  if (resolved.lockedHit?.kind === 'hit') {
    const locked = resolved.lockedHit;
    const choice = allChoices.find(i => i.hitId === locked.hitId && definitionKey(i.ref.definition) === definitionKey(locked.hitRef.definition));
    if (choice) {
      candidateHits = 1;
      const sel = findBuildHit(build, choice.ref);
      const legalRx: ReverseOrdinaryReaction[] = sel ? ['none', ...(hitOrdinaryReactions(sel.hit, choice.element as Element) as ReverseOrdinaryReaction[])] : ['none'];
      const rxCount = options.reactions?.length ? Math.max(1, legalRx.filter(r => options.reactions!.includes(r)).length) : legalRx.length;
      scenarioCount = rxCount * (sel?.hit.critical === 'always' ? (options.critFilter === 'noncritical' ? 0 : 1) : critMul);
    }
  } else if (resolved.lockedHit?.kind === 'reaction') {
    candidateHits = 1;
    scenarioCount = isTransformative(resolved.lockedHit.family) ? 1 : critMul;
  } else {
    for (const choice of allChoices) {
      if (!choice.available || choice.teamRequirement || !matchesGroup(choice.group, options.damageGroups)) continue;
      const el = choice.element as Element;
      if (options.elements?.length && !options.elements.includes(el)) continue;
      const sel = findBuildHit(build, choice.ref);
      if (!sel) continue;
      candidateHits++;
      const legalRx: ReverseOrdinaryReaction[] = ['none', ...(hitOrdinaryReactions(sel.hit, el) as ReverseOrdinaryReaction[])];
      const rxCount = options.reactions?.length ? legalRx.filter(r => options.reactions!.includes(r)).length : legalRx.length;
      scenarioCount += rxCount * (sel.hit.critical === 'always' ? (options.critFilter === 'noncritical' ? 0 : 1) : critMul);
    }
    if (options.includeStandaloneReactions) {
      if (matchesGroup('reaction', options.damageGroups)) { candidateHits += transformativeFamilies.length; scenarioCount += transformativeFamilies.length + 3; }
      if (matchesGroup('lunar-reaction', options.damageGroups)) { candidateHits += LUNAR_FAMILIES.length; scenarioCount += LUNAR_FAMILIES.length * critMul; }
      if (matchesGroup('stellar-reaction', options.damageGroups)) { candidateHits += 1; scenarioCount += stellarStages.length * critMul; }
    }
  }

  const cards = precomputedCards ?? collectTeamReverseBuffCards(project, actorId, resolved.lockedHit, resolved.lockedHitDamage).cards;
  const atoms = cardsToAtoms(cards, project);
  const effective = resolveLinkedAtomLocks(atoms, options.buffConstraints);
  let lockedOnCount = 0;
  let lockedOffCount = 0;
  const unknownAtoms: ReverseBuffAtom[] = [];
  for (const atom of atoms) {
    const c = effective[atom.key];
    if (c?.state === 'on' || (!c && atom.locked)) lockedOnCount++;
    else if (c?.state === 'off') lockedOffCount++;
    else if (atom.relevant) unknownAtoms.push(atom);
  }
  const CAP = 1_000_000;
  const groupedVars = buildGroupedBuffVariables(unknownAtoms);
  const buffProduct = groupedVars.reduce((acc, v) => Math.min(CAP, acc * Math.max(1, v.options.length)), 1);
  return { candidateHits, scenarioCount, unknownBuffCount: unknownAtoms.length, lockedOnCount, lockedOffCount, estimatedCombinations: scenarioCount === 0 ? 0 : Math.min(CAP, scenarioCount * buffProduct) };
}

/** Reverse-infer the closest hit types, reactions, crit states, and buff combinations ranked by distance to target damage. */
export function runReverseDamageSearch(input: ReverseDamageInput, hooks?: ReverseDamageHooks): ReverseDamageResult {
  const resolved = resolveReverseInputs(input);
  const target = input.options.targetDamage;
  const maxResults = Math.max(1, resolved.maxResults ?? 6);
  if (!Number.isFinite(target) || target <= 0) {
    return { status: 'completed', matches: [], stats: { candidateHits: 0, survivingHits: 0, evaluated: 0, pruned: 0, elapsedMs: 0, truncated: false }, message: '请填写大于 0 的目标伤害值。' };
  }

  const parsedProject = projectSchema.safeParse(input.project);
  const normalizedInput: ReverseDamageInput = parsedProject.success ? { ...input, project: parsedProject.data } : input;
  hooks?.onProgress?.({ phase: 'preparing', hitsTotal: 0, hitsScanned: 0, hitsPruned: 0, stageDone: 0, stageTotal: 0, currentLabel: '正在整理候选分段与增益', evaluated: 0, pruned: 0, matchesFound: 0, ratio: 0 });

  // Collect team buff metadata ONCE outside the search loop (zero calculatorBuffChoices/buildCalculatorBuffCards calls in hot loop).
  const { cards, choices } = collectTeamReverseBuffCards(
    normalizedInput.project,
    normalizedInput.actorId,
    resolved.lockedHit,
    resolved.lockedHitDamage,
  );
  const teamAtoms = cardsToAtoms(cards, normalizedInput.project);
  const teamChoiceIds = new Set(choices.map(c => c.id));
  const scenarios = buildScenarios(normalizedInput, teamChoiceIds);
  if (!scenarios.length) {
    return { status: 'completed', matches: [], stats: { candidateHits: 0, survivingHits: 0, evaluated: 0, pruned: 0, elapsedMs: 0, truncated: false }, message: '当前筛选条件下没有可参与反推的伤害分段。' };
  }

  const engineOut = runReverseSearch(
    makeBaseProject(normalizedInput.project),
    scenarios.map(s => s.input),
    teamAtoms,
    {
      targetDamage: target,
      enableBinarySearchStacks: normalizedInput.options.enableBinarySearchStacks,
      locks: normalizedInput.options.buffConstraints as Readonly<Record<string, ReverseBuffLock>>,
      maxResults,
      maxEvaluations: resolved.maxEvaluations,
    },
    hooks,
  );

  const metaById = new Map(scenarios.map(s => [s.id, s]));
  const cardByKey = new Map(cards.map(c => [c.key, c]));
  const atomByKey = new Map(teamAtoms.map(a => [a.key, a]));
  const compareMatches = (a: ReverseDamageMatch, b: ReverseDamageMatch) =>
    (Math.abs(a.absDelta - b.absDelta) > 1e-6 ? a.absDelta - b.absDelta : a.activeBuffCount - b.activeBuffCount || a.label.localeCompare(b.label, 'zh-CN'));

  const rawMatches = engineOut.matches
    .map(m => makeMatch(metaById.get(m.scenarioId)!, m, normalizedInput, cardByKey, atomByKey))
    .sort(compareMatches);

  const matches: ReverseDamageMatch[] = [];
  const seenCanon = new Set<string>();
  for (const m of rawMatches) {
    const buffSig = m.activeBuffs.filter(b => !b.inherent).map(b => `${b.cardKey}:${b.tierLabel ?? ''}:${b.stackSummary ?? ''}`).sort().join('|');
    const key = `${m.hitKind}|${m.hitChoice?.hitId ?? m.standalone?.family ?? ''}|${m.element}|${m.crit}|${m.reaction}|${Math.round(m.predictedDamage * 100)}|${buffSig}`;
    if (seenCanon.has(key)) continue;
    seenCanon.add(key);
    matches.push(m);
    if (matches.length >= maxResults) break;
  }

  return {
    status: engineOut.status,
    matches,
    stats: engineOut.stats,
    ...(engineOut.status === 'budget-reached'
      ? { message: `已达到单次计算预算，已展示当前最接近的前 ${matches.length} 组结果，可补充已知条件以进一步缩小范围。` }
      : {}),
  };
}
