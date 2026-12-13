import { calculationEffectInstanceId, evaluateNativeTimeline, evaluateTimeline } from '@leyline/engine';
import {
  DEFAULT_COMBAT_BASELINE, createTalentRankReader, definitionKey, findBuildHit, isTransformative,
  partyInfusionFact, projectSchema, putHitFact, subjectFacts, talentInputMaximum, transformativeElements, transformativeFamilies,
  type CalculationBundle, type CombatConditions, type DamageCalculatorDocument, type DamageRequest, type DamageResult,
  type Element, type FactSubject, type Project, type ProjectReaction, type TimelineBuff, type Value,
} from '@leyline/schema';
import { hitOrdinaryReactions } from '@leyline/schema/hit-bindings';
import {
  applyBuffCardFieldValue, applyBuffCardTier, applyBuffCardToggle, buffOriginTone, buildCalculatorBuffCards,
  buildCalculatorFactFields, calculatorAbsorbedElementSpec, calculatorBuffChecked, calculatorBuffChoices,
  calculatorCritProject, calculatorFactPreset, calculatorFactValue, calculatorFieldKey, calculatorHitChoices,
  calculatorHitElement, calculatorHitFactFields, calculatorIntervals, calculatorPartyInfusionOptions,
  calculatorPersonalInfusion, damageGroupNames, derivedTeamFactKeys, emptyDamageRequest,
  prepareCalculatorEvaluationProject, reactionNames, reconcileCalculatorHitState, reconcileTeammateCalculatorEffects,
  resolveBuffSelection, stellarStages, withCurrentConditions, writeCalculatorPersonalInfusion,
  type BuffCardTier, type BuffPickerMutationContext, type CalculatorBuff, type CalculatorBuffCard, type CalculatorHitChoice,
} from '../calculator/worker';
import { addSingleContributorReaction, singleContributorLunarElements, type SingleContributorReaction } from '../workbench/real-project';
import { damageFamilyLabel, realElementLabel } from '../shared/workbench-labels';
import type {
  ReverseActiveBuffSummary, ReverseBuffConstraint, ReverseDamageGroupFilter, ReverseDamageInput, ReverseDamageMatch,
  ReverseDamageOptions, ReverseDamageProgress, ReverseDamageResult, ReverseOrdinaryReaction, ReverseSearchEstimate,
} from './types';
import {
  assignVar, buildGroupedBuffVariables, buildVarMap, collectMitmPicks, getCardStackField,
  resolveLinkedConstraints,
  type BuffAssignment, type BuffVariable, type SurrogateOpt, type SurrogateVar,
} from './reverse-search';

export { linkedBuffCards } from './reverse-search';

export interface ReverseDamageHooks { onProgress?: (progress: ReverseDamageProgress) => void; shouldAbort?: () => boolean; }

const DEFAULT_MAX_RESULTS = 6, DEFAULT_MAX_EVALUATIONS = 25_000, DEFAULT_MAX_TIME_MS = 10_000;
const ZERO_EPSILON = 1e-4, PRUNE_EPSILON = 0.05, PROGRESS_INTERVAL_MS = 60;
const LUNAR_FAMILIES = Object.keys(singleContributorLunarElements) as (keyof typeof singleContributorLunarElements)[];

interface CandidateScenario {
  id: string; hitKind: 'hit' | 'reaction'; hitChoice?: CalculatorHitChoice;
  standalone?: { family: SingleContributorReaction; element: ProjectReaction['element']; coefficient?: number; stageName?: string };
  label: string; code?: string; sourceLabel: string; element: Element; crit: 'critical' | 'noncritical';
  reaction: ReverseOrdinaryReaction; reactionLabel?: string; infusionLabel?: string; hitInputSummary?: string;
  project: Project; damage: DamageRequest; recordId: string;
}

interface ScenarioBuffContext {
  baseProject: Project; baseDamage: DamageRequest; recordId: string; actorId: string; intervals: CombatConditions;
  allChoices: CalculatorBuff[]; allCards: CalculatorBuffCard[]; lockedOnCards: CalculatorBuffCard[];
  inherentCards: CalculatorBuffCard[]; unknownCards: CalculatorBuffCard[];
  effectiveConstraints: Readonly<Record<string, ReverseBuffConstraint>>;
  initialCheckedIds: Set<string>; hitFacts: BuffPickerMutationContext['hitFacts'];
}

interface EvaluatedState { value: number | null; real?: DamageResult; preparedProject: Project; damage: DamageRequest; }

const clonePlain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Shallow-clone mutable timeline/buff containers while preserving immutable build references for O(1) engine cache hits. */
const shallowCloneProject = (project: Project): Project => ({
  ...project,
  timeline: project.timeline.map(entry => ({
    ...entry, ...(entry.damage ? { damage: clonePlain(entry.damage) } : {}),
    ...(entry.reactionEvent ? { reactionEvent: clonePlain(entry.reactionEvent) } : {}), ...(entry.facts ? { facts: clonePlain(entry.facts) } : {}),
  })),
  buffs: (project.buffs ?? []).map(buff => ({ ...buff, buff: { ...buff.buff } })),
  effectRevisions: project.effectRevisions?.map(rev => ({ ...rev })),
});

const makeBaseProject = (project: Project): Project => ({
  ...project, timeline: [], buffs: [], effectRevisions: undefined,
  combatBaseline: { ...DEFAULT_COMBAT_BASELINE, ...project.combatBaseline },
  ...(project.timing ? { timing: { ...project.timing, autoExpand: false } } : {}),
});
const actorNameMap = (project: Project) => new Map(project.candidate.actors.map(m => [m.id, m.build?.character.identity.name ?? m.name ?? m.id]));
const matchesGroup = (group: ReverseDamageGroupFilter, filter?: readonly ReverseDamageGroupFilter[]) => !filter?.length || filter.includes(group);
const projectWithCrit = (project: Project, recordId: string, crit: 'critical' | 'noncritical') =>
  calculatorCritProject(project, recordId, crit as Parameters<typeof calculatorCritProject>[2]);

/** Collect all buff cards visible for the given actor/team (used by ReverseBuffPicker and live estimation). */
export function collectTeamReverseBuffCards(project: Project, actorId: string, lockedHit?: ReverseDamageOptions['lockedHit'], lockedHitDamage?: DamageRequest) {
  const base = makeBaseProject(project);
  const actor = base.candidate.actors.find(entry => entry.id === actorId);
  const actorNames = actorNameMap(base);
  if (!actor?.build) return { groups: [] as ReturnType<typeof buildCalculatorBuffCards>, cards: [] as CalculatorBuffCard[], choices: [] as CalculatorBuff[], actorNames };

  let damage = lockedHitDamage ? clonePlain(lockedHitDamage) : emptyDamageRequest();
  let recordId: string | undefined;
  if (lockedHit?.kind === 'hit') {
    damage.hit = clonePlain(lockedHit.hitRef);
    recordId = 'rev-probe';
    base.timeline.push({ id: recordId, actor: actorId, kind: 'damage', timeMs: 0, order: 0, damage });
    const rec = reconcileCalculatorHitState(base, actorId, damage, 0, recordId);
    damage = rec.damage;
    base.timeline = rec.project.timeline; base.buffs = rec.project.buffs; base.effectRevisions = rec.project.effectRevisions;
    base.candidate = project.candidate;
    if (project.reactionRules) base.reactionRules = project.reactionRules;
  } else if (lockedHit?.kind === 'reaction' && base.reactionRules) {
    const el = lockedHit.element ?? (isTransformative(lockedHit.family) ? transformativeElements[lockedHit.family][0] : lockedHit.family === 'stellar-swirl' ? 'anemo' : singleContributorLunarElements[lockedHit.family]);
    recordId = addSingleContributorReaction(base, actorId, lockedHit.family, el, 0, base.reactionRules, undefined, lockedHit.coefficient);
  }
  const intervals = calculatorIntervals(base, actorId, 0, recordId);
  const choices = calculatorBuffChoices(base, actorId, damage, 0, recordId, intervals);
  const selectedBinding = damage.hit.hitId ? findBuildHit(actor.build, damage.hit) : undefined;
  const factFields = buildCalculatorFactFields({ project: base, selectedBinding, hitOwner: actor, damage, hitTimeMs: 0, recordId, buffs: choices, mainPageFactKeys: new Set<string>() });
  const groups = buildCalculatorBuffCards({ choices, current: withCurrentConditions(damage, intervals, actorId), changes: new Map(), fields: factFields, hitOwnerId: actorId, actorNames });
  return { groups, cards: groups.flatMap(g => g.cards), choices, actorNames };
}

function applyFastCalculatorBuffs(input: Project, damage: DamageRequest, choices: readonly CalculatorBuff[], changes: ReadonlyMap<string, boolean>): { project: Project; applications: DamageRequest['effectApplications'] } {
  const project = shallowCloneProject(input);
  if (!changes.size) return { project, applications: damage.effectApplications };
  const projectBuffs: TimelineBuff[] = (project.buffs ??= []);
  let applications = [...(damage.effectApplications ?? [])];
  let buffCounter = projectBuffs.length + 1;
  const allocId = () => {
    while (project.timeline.some(r => r.id === `buff-${buffCounter}`) || projectBuffs.some(b => b.id === `buff-${buffCounter}`)) buffCounter++;
    return `buff-${buffCounter++}`;
  };

  for (const option of choices) {
    const enabled = changes.get(option.id);
    if (enabled === undefined) continue;
    let id = option.id;
    const existing = projectBuffs.find(e => calculationEffectInstanceId(e.actorId, e.buff, e.id) === option.id);
    if ((option.triggerSkill || option.confirmTrigger) && enabled) {
      const buffId = allocId();
      projectBuffs.push({ id: buffId, actorId: option.ownerId, buff: { ...option.effect }, startMs: 0, endMs: Math.max(1, Math.round(option.timing?.durationMs ?? 12000)) });
      id = calculationEffectInstanceId(option.ownerId, option.effect, buffId);
    } else if (option.guaranteedTrigger && !enabled && !existing) {
      projectBuffs.push({ id: allocId(), actorId: option.ownerId, buff: { ...option.effect }, startMs: 0, endMs: Math.max(1, Math.round(option.timing?.durationMs ?? 12000)), disabled: true });
      continue;
    } else if (existing && !enabled) {
      if (existing.parentId) existing.disabled = true;
      else {
        const idx = projectBuffs.indexOf(existing);
        if (idx >= 0) projectBuffs.splice(idx, 1);
        applications = applications.filter(e => e.instanceId !== option.id);
        if (project.effectRevisions?.length) { const kept = project.effectRevisions.filter(e => e.instanceId !== option.id); project.effectRevisions = kept.length ? kept : undefined; }
      }
      continue;
    } else if (existing && enabled && existing.disabled) delete existing.disabled;
    if (option.explicit) applications = [...applications.filter(e => e.instanceId !== id), { instanceId: id, active: enabled }];
    const toggleFalse = option.toggleFact && calculatorFactValue(damage, option.toggleFact, option.ownerId, option.toggleSubject) === false;
    const untriggered = (option.triggerSkill || option.confirmTrigger) && !enabled && !option.guaranteedTrigger;
    if (enabled || (!option.explicit && !toggleFalse && !untriggered)) {
      const revisions = project.effectRevisions ?? [], rev = revisions.find(e => e.instanceId === id);
      if (rev) { rev.disabled = !enabled; if (enabled && !rev.value) project.effectRevisions = revisions.filter(e => e !== rev); }
      else if (!enabled) project.effectRevisions = [...revisions, { instanceId: id, disabled: true }];
    }
  }
  return { project, applications: applications.length ? applications : undefined };
}

function buildScenarios(input: ReverseDamageInput): CandidateScenario[] {
  const { project, actorId, options } = input;
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  if (!actor?.build) return [];
  const build = actor.build, character = build.character;
  const allChoices = calculatorHitChoices(character, build, createTalentRankReader(project.candidate.actors), character.metadata.calculator, project.candidate.actors, actorId);
  const scenarios: CandidateScenario[] = [];
  const allowedCrit: ('critical' | 'noncritical')[] = options.critFilter === 'any' ? ['critical', 'noncritical'] : [options.critFilter];
  const locked = options.lockedHit;

  if (locked?.kind !== 'reaction') {
    const candidateHits = locked?.kind === 'hit'
      ? allChoices.filter(c => c.hitId === locked.hitId && definitionKey(c.ref.definition) === definitionKey(locked.hitRef.definition))
      : allChoices.filter(c => c.available && !c.teamRequirement && matchesGroup(c.group, options.damageGroups));

    for (const choice of candidateHits) {
      const selected = findBuildHit(build, choice.ref);
      if (!selected) continue;
      const baseProject = makeBaseProject(project);
      const recordId = 'rev-hit';
      const initialDamage: DamageRequest = locked?.kind === 'hit' && options.lockedHitDamage ? clonePlain(options.lockedHitDamage) : emptyDamageRequest();
      initialDamage.hit = clonePlain(choice.ref);
      baseProject.timeline.push({ id: recordId, actor: actorId, kind: 'damage', timeMs: 0, order: 0, damage: initialDamage });

      const rec = reconcileCalculatorHitState(baseProject, actorId, initialDamage, 0, recordId);
      const recProject: Project = { ...rec.project, candidate: project.candidate, ...(project.reactionRules ? { reactionRules: project.reactionRules } : {}) };
      const recDamage = rec.damage;

      const partyOpts = calculatorPartyInfusionOptions(recProject, recDamage, selected, actorId, 0, recordId);
      const personalSpec = calculatorPersonalInfusion(selected, build.constellation, actorId);
      const selectablePersonal = personalSpec && !personalSpec.defaultValue ? personalSpec : undefined;
      const absorbedSpec = calculatorAbsorbedElementSpec(selected, recProject.candidate.actors, actorId);

      let elVariants: { damage: DamageRequest; infusionLabel?: string }[] = [{ damage: clonePlain(recDamage) }];
      if (partyOpts.size > 0) {
        const vals = options.partyInfusion && options.partyInfusion !== 'any' ? [options.partyInfusion] : ['none', ...partyOpts.keys()];
        elVariants = elVariants.flatMap(v => vals.map(val => {
          const next = clonePlain(v.damage);
          putHitFact(next.facts ??= [], { kind: 'event' }, partyInfusionFact, { kind: 'enum', value: val });
          return { damage: next, infusionLabel: val === 'none' ? v.infusionLabel : `${realElementLabel(val)}附魔` };
        }));
      }
      if (selectablePersonal) {
        const vals = options.personalInfusion === 'true' ? [true] : options.personalInfusion === 'false' ? [false] : [false, true];
        elVariants = elVariants.flatMap(v => vals.map(val => {
          const next = clonePlain(v.damage);
          writeCalculatorPersonalInfusion(next, actorId, selectablePersonal.key, val);
          return { damage: next, infusionLabel: val ? `${realElementLabel(selectablePersonal.element)}自身附魔` : v.infusionLabel };
        }));
      }
      if (absorbedSpec) {
        const allAbs = [...(absorbedSpec.allowNone ? ['none'] : []), ...absorbedSpec.options];
        const vals = options.absorbedElement && options.absorbedElement !== 'any' ? (allAbs.includes(options.absorbedElement) ? [options.absorbedElement] : []) : allAbs;
        elVariants = elVariants.flatMap(v => vals.map(val => {
          const next = clonePlain(v.damage);
          putHitFact(next.facts ??= [], { kind: 'event' }, 'absorbedElement', { kind: 'enum', value: val });
          return { damage: next, infusionLabel: val === 'none' ? v.infusionLabel : `${realElementLabel(val)}转化` };
        }));
      }

      const sourceLabel = choice.iconKind === 'weapons' ? '武器' : choice.iconKind === 'artifacts' ? '圣遗物' : (damageGroupNames[choice.group] ?? choice.source);
      for (const elVar of elVariants) {
        const effectiveElement = calculatorHitElement(recProject, elVar.damage, selected, actorId, 0, recordId) as Element;
        if (options.elements?.length && !options.elements.includes(effectiveElement)) continue;
        const legalRx: ReverseOrdinaryReaction[] = ['none', ...(hitOrdinaryReactions(selected.hit, effectiveElement) as ReverseOrdinaryReaction[])];
        const rxList = options.reactions?.length ? legalRx.filter(r => options.reactions!.includes(r)) : legalRx;
        const critList = selected.hit.critical === 'always' ? allowedCrit.filter(c => c === 'critical') : allowedCrit;
        let inputVars: { facts: DamageRequest['facts']; parts: string[] }[] = [{ facts: clonePlain(elVar.damage.facts), parts: [] }];
        if (locked?.kind !== 'hit' && selected.talent?.inputs?.length) {
          for (const inp of selected.talent.inputs) {
            const max = talentInputMaximum(inp, build.constellation);
            const vals = inp.integer && max - inp.min <= 4 ? Array.from({ length: max - inp.min + 1 }, (_, i) => inp.min + i) : max > inp.min ? [inp.min, max] : [inp.min];
            inputVars = inputVars.flatMap(v => vals.map(val => { const facts = clonePlain(v.facts ?? []); putHitFact(facts, { kind: 'event' }, inp.id, { ...inp.type, value: val }); return { facts, parts: vals.length > 1 ? [...v.parts, `${val}`] : v.parts }; }));
          }
        }
        for (const iv of inputVars) {
          const summary = iv.parts.length ? `输入 ${iv.parts.join('/')}` : undefined;
          for (const reaction of rxList) for (const crit of critList) {
            const sProject = shallowCloneProject(recProject), sDamage = clonePlain(elVar.damage);
            sDamage.facts = clonePlain(iv.facts); sDamage.crit = crit;
            sDamage.reaction = reaction === 'none' ? 'none' : { type: reaction, trigger: 'record-owner' };
            const recEntry = sProject.timeline.find(e => e.id === recordId); if (recEntry) recEntry.damage = sDamage;
            scenarios.push({
              id: `hit:${definitionKey(choice.ref.definition)}:${choice.hitId}:${effectiveElement}:${elVar.infusionLabel ?? ''}:${summary ?? ''}:${reaction}:${crit}`,
              hitKind: 'hit', hitChoice: choice, label: choice.alias ? `${choice.alias}（${choice.name}）` : choice.name,
              code: choice.code, sourceLabel, element: effectiveElement, crit, reaction,
              reactionLabel: reaction === 'none' ? undefined : reactionNames[reaction],
              infusionLabel: elVar.infusionLabel, hitInputSummary: summary, project: sProject, damage: sDamage, recordId,
            });
          }
        }
      }
    }
  }

  const rules: CalculationBundle | undefined = project.reactionRules;
  if (rules && (locked?.kind === 'reaction' || options.includeStandaloneReactions)) {
    const pushStandalone = (family: SingleContributorReaction, element: ProjectReaction['element'], coefficient: number | undefined, stageName: string | undefined, critModes: ('critical' | 'noncritical')[]) => {
      if (options.elements?.length && !options.elements.includes(element as Element)) return;
      for (const crit of critModes) {
        const sProject = makeBaseProject(project);
        const recordId = addSingleContributorReaction(sProject, actorId, family, element, 0, rules, undefined, coefficient);
        const recEntry = sProject.timeline.find(e => e.id === recordId);
        if (recEntry?.reactionEvent) recEntry.reactionEvent.contributors = recEntry.reactionEvent.contributors.map(o => ({ ...o, crit }));
        scenarios.push({
          id: `reaction:${family}:${element}:${coefficient ?? ''}:${crit}`, hitKind: 'reaction',
          standalone: { family, element, coefficient, stageName },
          label: stageName ? `${damageFamilyLabel(family)}（${stageName}）` : family === 'swirl' ? `${damageFamilyLabel(family)}（${realElementLabel(element)}）` : damageFamilyLabel(family),
          sourceLabel: isTransformative(family) ? '剧变反应' : '独立反应', element: element as Element, crit, reaction: 'none',
          project: sProject, damage: { ...emptyDamageRequest(), crit }, recordId,
        });
      }
    };
    if (locked?.kind === 'reaction') {
      const el = locked.element ?? (isTransformative(locked.family) ? transformativeElements[locked.family][0] : locked.family === 'stellar-swirl' ? 'anemo' : singleContributorLunarElements[locked.family]);
      pushStandalone(locked.family, el, locked.coefficient, undefined, allowedCrit);
    } else {
      if (matchesGroup('reaction', options.damageGroups)) {
        for (const family of transformativeFamilies) for (const el of family === 'swirl' ? transformativeElements.swirl : [transformativeElements[family][0]]) pushStandalone(family, el, undefined, undefined, options.critFilter === 'critical' ? ['critical'] : ['noncritical']);
      }
      if (matchesGroup('lunar-reaction', options.damageGroups)) for (const family of LUNAR_FAMILIES) pushStandalone(family, singleContributorLunarElements[family], undefined, undefined, allowedCrit);
      if (matchesGroup('stellar-reaction', options.damageGroups) && options.stellarSwirlCoefficients) {
        for (const stage of stellarStages) { const coeff = options.stellarSwirlCoefficients[stage.id]; if (coeff !== undefined) pushStandalone('stellar-swirl', stage.element, coeff, stage.name, allowedCrit); }
      }
    }
  }
  return scenarios;
}

function prepareScenarioBuffContext(scenario: CandidateScenario, actorId: string, constraints: Readonly<Record<string, ReverseBuffConstraint>>): ScenarioBuffContext {
  const intervals = calculatorIntervals(scenario.project, actorId, 0, scenario.recordId);
  const allChoices = calculatorBuffChoices(scenario.project, actorId, scenario.damage, 0, scenario.recordId, intervals);
  const actor = scenario.project.candidate.actors.find(entry => entry.id === actorId);
  const selectedBinding = scenario.damage.hit.hitId ? findBuildHit(actor?.build, scenario.damage.hit) : undefined;
  const factFields = buildCalculatorFactFields({ project: scenario.project, selectedBinding, hitOwner: actor, damage: scenario.damage, hitTimeMs: 0, recordId: scenario.recordId, buffs: allChoices, mainPageFactKeys: new Set<string>() });
  const allCards = buildCalculatorBuffCards({ choices: allChoices, current: withCurrentConditions(scenario.damage, intervals, actorId), changes: new Map(), fields: factFields, hitOwnerId: actorId, actorNames: actorNameMap(scenario.project) }).flatMap(g => g.cards);
  const effectiveConstraints = resolveLinkedConstraints(allCards, constraints, scenario.project);
  const lockedOnCards: CalculatorBuffCard[] = [], inherentCards: CalculatorBuffCard[] = [], unknownCards: CalculatorBuffCard[] = [];
  const conflictsWithHitFact = (card: CalculatorBuffCard) => card.primary.requirements.some(req => {
    if (req.value.kind !== 'enum') return false;
    const cur = calculatorFactValue(scenario.damage, req.key, card.primary.ownerId, req.subject);
    return typeof cur === 'string' && cur !== 'none' && cur !== req.value.value;
  });
  for (const card of allCards) {
    const c = effectiveConstraints[card.key];
    if (c?.state === 'on') lockedOnCards.push(card);
    else if (c?.state === 'off') continue;
    else if (card.locked) inherentCards.push(card);
    else if (card.relevant && !conflictsWithHitFact(card)) unknownCards.push(card);
  }
  const baseProject = shallowCloneProject(scenario.project);
  const baseDamage = clonePlain(scenario.damage);
  reconcileTeammateCalculatorEffects(baseProject, baseDamage, actorId, new Set(allChoices.map(c => c.id)), 0, scenario.recordId);
  const rec = baseProject.timeline.find(e => e.id === scenario.recordId);
  if (rec) { if (rec.reactionEvent) rec.reactionEvent.facts = baseDamage.facts; else rec.damage = baseDamage; }
  const initialCheckedIds = new Set(allChoices.filter(c => c.checked).map(c => c.id));
  const hitFacts = selectedBinding ? calculatorHitFactFields(selectedBinding, actorId, actorId, actor?.build?.constellation ?? 0).map(f => ({ key: f.key, subject: f.subject, value: { kind: 'boolean' as const, value: true } })) : [];
  return { baseProject, baseDamage, recordId: scenario.recordId, actorId, intervals, allChoices, allCards, lockedOnCards, inherentCards, unknownCards, effectiveConstraints, initialCheckedIds, hitFacts };
}

function applyCardState(card: CalculatorBuffCard, state: 'off' | 'on' | 'tier' | 'stack', ctx: BuffPickerMutationContext, opts?: { tierId?: string; stackKey?: string; stackSubject?: FactSubject; stackUnit?: string; stackValue?: number; factOverrides?: Readonly<Record<string, Value>> }) {
  if (state === 'off') { applyBuffCardToggle(card, false, ctx); return; }
  if (state === 'tier' && card.tiers?.length) {
    const tier: BuffCardTier = card.tiers.find(e => e.id === opts?.tierId) ?? card.tiers.find(e => e.id === card.defaultTierId) ?? card.tiers[card.tiers.length - 1];
    applyBuffCardTier(card, tier, ctx);
  } else applyBuffCardToggle(card, true, ctx);
  if (state === 'stack' && opts?.stackKey && opts.stackValue !== undefined) {
    applyBuffCardFieldValue(
      card,
      { key: opts.stackKey, subject: opts.stackSubject ?? { kind: 'actor', id: card.primary.ownerId } },
      { kind: 'quantity', unit: (opts.stackUnit ?? 'count') as Extract<Value, { kind: 'quantity' }>['unit'], value: opts.stackValue },
      ctx,
    );
  }
  if (opts?.factOverrides) {
    for (const [keySig, val] of Object.entries(opts.factOverrides)) {
      const matched = card.fields.find(f => calculatorFieldKey(f) === keySig);
      if (matched) applyBuffCardFieldValue(card, matched, val, ctx);
      else {
        try {
          const parsed = JSON.parse(keySig) as [FactSubject | undefined, string];
          if (Array.isArray(parsed) && typeof parsed[1] === 'string') {
            applyBuffCardFieldValue(card, { key: parsed[1], subject: parsed[0] ?? { kind: 'actor', id: card.primary.ownerId } }, val, ctx);
          }
        } catch { /* ignore malformed keys */ }
      }
    }
  }
}

function evaluateScenarioAssignments(ctx: ScenarioBuffContext, scenario: CandidateScenario, assignments: ReadonlyMap<string, BuffAssignment>): EvaluatedState {
  const constraints = ctx.effectiveConstraints;
  const draft = clonePlain(ctx.baseDamage);
  const changes = new Map<string, boolean>();
  const mctx = (): BuffPickerMutationContext => ({
    draft, current: withCurrentConditions(draft, ctx.intervals, ctx.actorId), intervals: ctx.intervals,
    actorId: ctx.actorId, choices: ctx.allChoices, changes, initialCheckedIds: ctx.initialCheckedIds, hitFacts: ctx.hitFacts,
  });

  for (const card of ctx.allCards) {
    const c = constraints[card.key];
    const a = assignments.get(card.key);
    if (c?.state === 'off' || (a && a.kind === 'off') || (!c && !a && !card.locked)) applyCardState(card, 'off', mctx());
  }
  for (const card of ctx.inherentCards) applyCardState(card, 'on', mctx());
  for (const card of ctx.lockedOnCards) {
    const c = constraints[card.key];
    applyCardState(card, card.tiers?.length && c?.activeTierId ? 'tier' : 'on', mctx(), { tierId: c?.activeTierId, factOverrides: c?.factOverrides });
  }
  for (const card of ctx.unknownCards) {
    const a = assignments.get(card.key);
    if (a && a.kind !== 'off' && a.kind !== 'branch') applyCardState(card, a.kind, mctx(), a);
  }

  const resolvedChanges = resolveBuffSelection(ctx.allChoices, draft, ctx.intervals, ctx.actorId, changes);
  for (const choice of ctx.allChoices) {
    if (choice.guaranteedTrigger && !resolvedChanges.has(choice.id) && calculatorBuffChecked(choice, draft)) resolvedChanges.set(choice.id, true);
  }
  const applied = applyFastCalculatorBuffs(ctx.baseProject, draft, ctx.allChoices, resolvedChanges);
  const nextDamage: DamageRequest = { ...draft, effectApplications: applied.applications };
  for (const choice of ctx.allChoices) {
    if (choice.disabled || !calculatorBuffChecked(choice, nextDamage, resolvedChanges.get(choice.id))) continue;
    for (const field of choice.fields) {
      if (field.fromTrigger || field.inherited || !field.subject) continue;
      if (field.subject.kind === 'team' && derivedTeamFactKeys.has(field.key)) continue;
      if (field.subject.kind === 'event' && ['critMode', 'reactionMode'].includes(field.key)) continue;
      if (subjectFacts(nextDamage.facts, field.subject)?.[field.key]?.value != null) continue;
      putHitFact(nextDamage.facts ??= [], field.subject, field.key, calculatorFactPreset(field, ctx.actorId), 'preset');
    }
  }
  const rec = applied.project.timeline.find(e => e.id === ctx.recordId);
  if (rec) {
    if (rec.reactionEvent) rec.reactionEvent = { ...rec.reactionEvent, facts: nextDamage.facts, effectApplications: nextDamage.effectApplications };
    else rec.damage = nextDamage;
  }

  const critProject = projectWithCrit(applied.project, ctx.recordId, scenario.crit);
  const point = evaluateNativeTimeline(critProject).points.find(e => e.id === ctx.recordId);
  const value = point?.value != null && Number.isFinite(point.value) ? point.value : null;
  return { value, real: point?.real, preparedProject: critProject, damage: nextDamage };
}

function makeMatch(scenario: CandidateScenario, ctx: ScenarioBuffContext, input: ReverseDamageInput, assignments: ReadonlyMap<string, BuffAssignment>, evalState: EvaluatedState, sig: string): ReverseDamageMatch {
  const canonicalPrepared = prepareCalculatorEvaluationProject(evalState.preparedProject, ctx.actorId, ctx.recordId);
  const canonicalCrit = projectWithCrit(canonicalPrepared, ctx.recordId, scenario.crit);
  const canonicalPoint = evaluateTimeline(canonicalCrit).points.find(e => e.id === ctx.recordId);
  const predicted = canonicalPoint?.value != null && Number.isFinite(canonicalPoint.value) ? canonicalPoint.value : evalState.value!;
  const canonicalReal = canonicalPoint?.real ?? evalState.real!;
  const delta = predicted - input.options.targetDamage;
  const intervals = calculatorIntervals(canonicalCrit, ctx.actorId, 0, ctx.recordId);
  const rec = canonicalCrit.timeline.find(e => e.id === ctx.recordId);
  const finalDamage = rec?.damage ?? evalState.damage;
  const buffs = calculatorBuffChoices(canonicalCrit, ctx.actorId, finalDamage, 0, ctx.recordId, intervals);
  const liveStackLabel = (card: CalculatorBuffCard, fallback?: string): string | undefined => {
    const spec = getCardStackField(card, canonicalCrit);
    if (!spec) return fallback;
    const raw = calculatorFactValue(finalDamage, spec.key, card.primary.ownerId, spec.subject);
    if (typeof raw === 'number' && Number.isFinite(raw)) return `${Math.round(raw)}${spec.unit === 'count' ? '层' : '点'}`;
    return fallback;
  };
  const activeBuffs: ReverseActiveBuffSummary[] = [];
  const pushCard = (card: CalculatorBuffCard, opts: { lockedOn: boolean; inherent: boolean; tierLabel?: string; stackSummary?: string }) => {
    activeBuffs.push({
      cardKey: card.key, title: card.title, source: card.source, originTag: card.originTag,
      icon: card.primary.icon, tone: buffOriginTone(card.primary), valueText: card.valueText,
      ...(opts.tierLabel ? { tierLabel: opts.tierLabel } : {}), ...(opts.stackSummary ? { stackSummary: opts.stackSummary } : {}),
      lockedOn: opts.lockedOn, inherent: opts.inherent,
    });
  };
  for (const card of ctx.inherentCards) pushCard(card, { lockedOn: false, inherent: true });
  for (const card of ctx.lockedOnCards) {
    const c = ctx.effectiveConstraints[card.key];
    pushCard(card, { lockedOn: true, inherent: false, tierLabel: c?.activeTierId ? card.tiers?.find(t => t.id === c.activeTierId)?.label : undefined, stackSummary: liveStackLabel(card) });
  }
  for (const card of ctx.unknownCards) {
    const a = assignments.get(card.key);
    if (!a || a.kind === 'off') continue;
    if (!calculatorBuffChecked(card.primary, finalDamage, true)) continue;
    pushCard(card, { lockedOn: false, inherent: false, tierLabel: a.tierLabel, stackSummary: liveStackLabel(card, a.stackLabel) });
  }
  const document: DamageCalculatorDocument = {
    kind: 'damage-calculator', ...(input.team ? { team: { id: input.team.id, name: input.team.name } } : {}),
    project: clonePlain(canonicalCrit), actorId: ctx.actorId, recordId: ctx.recordId,
  };
  return {
    id: sig, actorId: ctx.actorId, hitKind: scenario.hitKind,
    ...(scenario.hitChoice ? { hitChoice: scenario.hitChoice } : {}),
    ...(rec?.reactionEvent ? { standalone: rec.reactionEvent } : {}),
    label: scenario.label, ...(scenario.code ? { code: scenario.code } : {}), sourceLabel: scenario.sourceLabel,
    element: scenario.element, crit: scenario.crit, reaction: scenario.reaction,
    ...(scenario.reactionLabel ? { reactionLabel: scenario.reactionLabel } : {}),
    ...(scenario.infusionLabel ? { infusionLabel: scenario.infusionLabel } : {}),
    ...(scenario.hitInputSummary ? { hitInputSummary: scenario.hitInputSummary } : {}),
    predictedDamage: predicted, roundedDamage: Math.round(predicted), delta, absDelta: Math.abs(delta),
    activeBuffs, activeBuffCount: activeBuffs.filter(b => !b.inherent).length,
    real: canonicalReal, damage: rec?.damage ?? evalState.damage, buffs, document,
  };
}

/** Compute a fast (<1ms) live search-space estimate for UI feedback as the user locks known conditions. */
export function estimateReverseSearchSpace(input: ReverseDamageInput, precomputedCards?: readonly CalculatorBuffCard[]): ReverseSearchEstimate {
  const { project, actorId, options } = input;
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  if (!actor?.build) return { candidateHits: 0, scenarioCount: 0, unknownBuffCount: 0, lockedOnCount: 0, lockedOffCount: 0, estimatedCombinations: 0 };
  const build = actor.build;
  const allChoices = calculatorHitChoices(build.character, build, createTalentRankReader(project.candidate.actors), build.character.metadata.calculator, project.candidate.actors, actorId);
  const critMul = options.critFilter === 'any' ? 2 : 1;
  let candidateHits = 0, scenarioCount = 0;

  if (options.lockedHit?.kind === 'hit') {
    const locked = options.lockedHit;
    const choice = allChoices.find(i => i.hitId === locked.hitId && definitionKey(i.ref.definition) === definitionKey(locked.hitRef.definition));
    if (choice) {
      candidateHits = 1;
      const sel = findBuildHit(build, choice.ref);
      const legalRx: ReverseOrdinaryReaction[] = sel ? ['none', ...(hitOrdinaryReactions(sel.hit, choice.element as Element) as ReverseOrdinaryReaction[])] : ['none'];
      const rxCount = options.reactions?.length ? Math.max(1, legalRx.filter(r => options.reactions!.includes(r)).length) : legalRx.length;
      scenarioCount = rxCount * (sel?.hit.critical === 'always' ? (options.critFilter === 'noncritical' ? 0 : 1) : critMul);
    }
  } else if (options.lockedHit?.kind === 'reaction') {
    candidateHits = 1; scenarioCount = isTransformative(options.lockedHit.family) ? 1 : critMul;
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

  const cards = precomputedCards ?? collectTeamReverseBuffCards(project, actorId, options.lockedHit, options.lockedHitDamage).cards;
  const effective = resolveLinkedConstraints(cards, options.buffConstraints, project);
  let lockedOnCount = 0, lockedOffCount = 0;
  const unknownCards: CalculatorBuffCard[] = [];
  for (const card of cards) {
    const c = effective[card.key];
    if (c?.state === 'on' || (!c && card.locked)) lockedOnCount++;
    else if (c?.state === 'off') lockedOffCount++;
    else if (card.relevant) unknownCards.push(card);
  }
  const CAP = 1_000_000;
  const groupedVars = buildGroupedBuffVariables(unknownCards, project);
  const buffProduct = groupedVars.reduce((acc, v) => Math.min(CAP, acc * Math.max(1, v.options.length)), 1);
  return { candidateHits, scenarioCount, unknownBuffCount: unknownCards.length, lockedOnCount, lockedOffCount, estimatedCombinations: scenarioCount === 0 ? 0 : Math.min(CAP, scenarioCount * buffProduct) };
}

/** Reverse-infer the closest hit types, reactions, crit states, and buff combinations ranked by distance to target damage. */
export function runReverseDamageSearch(input: ReverseDamageInput, hooks?: ReverseDamageHooks): ReverseDamageResult {
  const startedAt = Date.now();
  const target = input.options.targetDamage;
  const maxResults = Math.max(1, input.options.maxResults ?? DEFAULT_MAX_RESULTS);
  const maxEvaluations = Math.max(100, input.options.maxEvaluations ?? DEFAULT_MAX_EVALUATIONS);
  if (!Number.isFinite(target) || target <= 0) {
    return { status: 'completed', matches: [], stats: { candidateHits: 0, survivingHits: 0, evaluated: 0, pruned: 0, elapsedMs: 0, truncated: false }, message: '请填写大于 0 的目标伤害值。' };
  }

  interface RawCandidate {
    sig: string; valueKey: string; stackSum: number; absDelta: number; activeBuffCount: number; label: string;
    scenario: CandidateScenario; ctx: ScenarioBuffContext; assignments: Map<string, BuffAssignment>; evalState: EvaluatedState;
  }
  interface PendingScenario {
    scenario: CandidateScenario; ctx: ScenarioBuffContext; rawVars: BuffVariable[];
    allOff: Map<string, BuffAssignment>; allMax: Map<string, BuffAssignment>;
    minState: EvaluatedState; maxState: EvaluatedState; lo: number; hi: number; intervalDist: number;
  }

  let evaluatedCount = 0, prunedCount = 0, survivingHits = 0, hitsPruned = 0, lastProgressAt = 0;
  let budgetReached = false, aborted = false;
  const topList: RawCandidate[] = [];
  const topSigs = new Set<string>();
  const maxOpt = (v: BuffVariable): BuffAssignment => v.options[v.options.length - 1] ?? { kind: 'off' };
  const withOverride = (base: ReadonlyMap<string, BuffAssignment>, v: BuffVariable, opt: BuffAssignment) => {
    const next = new Map(base);
    assignVar(next, v, opt);
    return next;
  };
  const bufferLimit = maxResults + 4;
  const dynamicBound = () => (topList.length >= maxResults ? topList[maxResults - 1].absDelta + PRUNE_EPSILON : Infinity);
  const scenarioProgressLabel = (s: CandidateScenario) => {
    const detail = [s.reactionLabel, s.crit === 'critical' ? '暴击' : '未暴击'].filter(Boolean).join('·');
    return `${s.code ?? s.label}（${detail}）`;
  };
  let maxEmittedRatio = 0;
  const emitProgress = (
    phase: ReverseDamageProgress['phase'],
    hitsTotal: number,
    hitsScanned: number,
    prunedHits: number,
    ratio: number,
    stageDone: number,
    stageTotal: number,
    currentLabel?: string,
    force = false,
  ) => {
    if (!hooks?.onProgress) return;
    const now = Date.now();
    if (!force && now - lastProgressAt < PROGRESS_INTERVAL_MS) return;
    lastProgressAt = now;
    const clamped = Math.max(maxEmittedRatio, Math.max(0, Math.min(1, ratio)));
    maxEmittedRatio = clamped;
    hooks.onProgress({
      phase, hitsTotal, hitsScanned, hitsPruned: prunedHits, stageDone, stageTotal,
      ...(currentLabel ? { currentLabel } : {}),
      evaluated: evaluatedCount, pruned: prunedCount,
      matchesFound: topList.length, ...(topList.length ? { bestAbsDelta: topList[0].absDelta } : {}), ratio: clamped,
    });
  };

  const parsedProject = projectSchema.safeParse(input.project);
  const normalizedInput: ReverseDamageInput = parsedProject.success ? { ...input, project: parsedProject.data } : input;
  emitProgress('preparing', 0, 0, 0, 0, 0, 0, '正在整理候选分段与增益', true);
  const scenarios = buildScenarios(normalizedInput);
  const hitsTotal = scenarios.length;
  if (!hitsTotal) {
    return { status: 'completed', matches: [], stats: { candidateHits: 0, survivingHits: 0, evaluated: 0, pruned: 0, elapsedMs: Date.now() - startedAt, truncated: false }, message: '当前筛选条件下没有可参与反推的伤害分段。' };
  }

  let curPhase: ReverseDamageProgress['phase'] = 'scanning-hits';
  let curScanned = 0, curRatio = 0, scenarioEvals = 0, scenarioCap = Infinity;
  let stageBase = 0.25, stageSpan = 0.45, stageDone = 0, stageTotal = 1;
  let curLabel = '';
  const deadline = startedAt + DEFAULT_MAX_TIME_MS;

  const canContinue = () => {
    if (hooks?.shouldAbort?.()) { aborted = true; return false; }
    if (evaluatedCount >= maxEvaluations || Date.now() >= deadline) { budgetReached = true; return false; }
    return true;
  };
  const canContinueScenario = () => canContinue() && scenarioEvals < scenarioCap;
  const evalBudget = (ctx: ScenarioBuffContext, scenario: CandidateScenario, map: ReadonlyMap<string, BuffAssignment>) => {
    if (!canContinueScenario()) return null;
    evaluatedCount++;
    scenarioEvals++;
    const res = evaluateScenarioAssignments(ctx, scenario, map);
    const inActiveStage = curPhase === 'searching-buffs' || curPhase === 'refining-matches';
    const liveRatio = inActiveStage
      ? stageBase + stageSpan * ((stageDone + Math.min(0.95, scenarioEvals / Math.max(1, scenarioCap))) / stageTotal)
      : curRatio;
    emitProgress(curPhase, hitsTotal, curScanned, hitsPruned, liveRatio, inActiveStage ? stageDone : curScanned, inActiveStage ? stageTotal : hitsTotal, curLabel);
    return res;
  };
  const compareCandidates = (a: { absDelta: number; activeBuffCount: number; label: string }, b: { absDelta: number; activeBuffCount: number; label: string }) =>
    (Math.abs(a.absDelta - b.absDelta) > 1e-6 ? a.absDelta - b.absDelta : a.activeBuffCount - b.activeBuffCount || a.label.localeCompare(b.label, 'zh-CN'));
  const recordCandidate = (scenario: CandidateScenario, ctx: ScenarioBuffContext, vars: readonly BuffVariable[], map: ReadonlyMap<string, BuffAssignment>, state: EvaluatedState) => {
    if (state.value === null || !state.real) return;
    const absDelta = Math.abs(state.value - target);
    if (topList.length >= maxResults && absDelta > topList[maxResults - 1].absDelta + PRUNE_EPSILON) return;
    const activeEntries: string[] = [];
    const activeCardKeys: string[] = [];
    let stackSum = 0;
    for (const v of vars) {
      for (const c of v.cards) {
        const p = map.get(c.key);
        if (!p || p.kind === 'off') continue;
        activeCardKeys.push(c.key);
        activeEntries.push(`${c.key}=${p.kind}:${p.tierId ?? ''}:${p.stackValue ?? ''}`);
        if (p.stackValue !== undefined) stackSum += p.stackValue;
      }
    }
    activeEntries.sort();
    activeCardKeys.sort();
    const sig = activeEntries.length ? `${scenario.id}|${activeEntries.join('|')}` : scenario.id;
    if (topSigs.has(sig)) return;
    const dmgBucket = `${scenario.id}|${Math.round(state.value * 1000)}`;
    const cardSet = new Set(activeCardKeys);
    for (let i = topList.length - 1; i >= 0; i--) {
      const existing = topList[i];
      if (!existing.valueKey.startsWith(`${dmgBucket}|`)) continue;
      const exCards = existing.valueKey.slice(dmgBucket.length + 1).split(',').filter(Boolean);
      const exSet = new Set(exCards);
      const isSameOrSuperset = exCards.every(k => cardSet.has(k));
      const isSubset = activeCardKeys.every(k => exSet.has(k));
      if (isSameOrSuperset && (!isSubset || stackSum >= existing.stackSum)) return;
      if (isSubset) { topSigs.delete(existing.sig); topList.splice(i, 1); }
    }
    const valueKey = `${dmgBucket}|${activeCardKeys.join(',')}`;
    topList.push({
      sig, valueKey, stackSum, absDelta, activeBuffCount: ctx.lockedOnCards.length + activeCardKeys.length, label: scenario.label,
      scenario, ctx, assignments: new Map(map), evalState: state,
    });
    topSigs.add(sig);
    topList.sort(compareCandidates);
    while (topList.length > bufferLimit) {
      const dropped = topList.pop();
      if (dropped) topSigs.delete(dropped.sig);
    }
  };

  const pending: PendingScenario[] = [];
  let stage1Scanned = 0;
  for (const scenario of scenarios) {
    if (!canContinue()) break;
    curPhase = 'scanning-hits';
    curScanned = stage1Scanned;
    curRatio = 0.25 * (stage1Scanned / hitsTotal);
    curLabel = scenarioProgressLabel(scenario);
    const ctx = prepareScenarioBuffContext(scenario, normalizedInput.actorId, normalizedInput.options.buffConstraints);
    const rawVars = buildGroupedBuffVariables(ctx.unknownCards, ctx.baseProject);
    const allOff = buildVarMap(rawVars, rawVars.map(() => ({ kind: 'off' as const })));
    const minState = evalBudget(ctx, scenario, allOff);
    if (!minState) break;
    recordCandidate(scenario, ctx, rawVars, allOff, minState);
    if (!rawVars.length) {
      survivingHits++;
      stage1Scanned++;
      emitProgress('scanning-hits', hitsTotal, stage1Scanned, hitsPruned, 0.25 * (stage1Scanned / hitsTotal), stage1Scanned, hitsTotal, curLabel);
      continue;
    }
    const allMax = buildVarMap(rawVars, rawVars.map(v => maxOpt(v)));
    const maxState = evalBudget(ctx, scenario, allMax);
    if (!maxState) break;
    const hasBounds = minState.value !== null && maxState.value !== null;
    const lo = hasBounds ? Math.min(minState.value!, maxState.value!) : 0;
    const hi = hasBounds ? Math.max(minState.value!, maxState.value!) : Infinity;
    const intervalDist = !hasBounds ? 0 : target < lo ? lo - target : target > hi ? target - hi : 0;
    pending.push({ scenario, ctx, rawVars, allOff, allMax, minState, maxState, lo, hi, intervalDist });
    stage1Scanned++;
    emitProgress('scanning-hits', hitsTotal, stage1Scanned, hitsPruned, 0.25 * (stage1Scanned / hitsTotal), stage1Scanned, hitsTotal, curLabel);
  }

  const runBinLeaf = (
    ctx: ScenarioBuffContext, scenario: CandidateScenario, activeVars: readonly BuffVariable[],
    searchVars: readonly BuffVariable[], chosen: readonly BuffAssignment[], binVar: BuffVariable,
  ): { bestDiff: number; bestOpt: BuffAssignment } => {
    const range = binVar.rangeStack!;
    const suffix = range.unit === 'count' ? '层' : '点';
    const lowMap = buildVarMap(searchVars, chosen, [[binVar, { kind: 'off' }]]);
    const lowSt = evalBudget(ctx, scenario, lowMap);
    if (!lowSt || lowSt.value === null) return { bestDiff: Infinity, bestOpt: { kind: 'off' } };
    recordCandidate(scenario, ctx, activeVars, lowMap, lowSt);
    let bestDiff = Math.abs(lowSt.value - target);
    if (target < lowSt.value - dynamicBound()) return { bestDiff, bestOpt: { kind: 'off' } };

    const highMap = buildVarMap(searchVars, chosen, [[binVar, maxOpt(binVar)]]);
    const highSt = evalBudget(ctx, scenario, highMap);
    if (!highSt || highSt.value === null) return { bestDiff, bestOpt: { kind: 'off' } };
    recordCandidate(scenario, ctx, activeVars, highMap, highSt);
    const highDiff = Math.abs(highSt.value - target);
    let loIdx = range.min, hiIdx = range.max;
    if (target > highSt.value + dynamicBound() || highSt.value <= lowSt.value + ZERO_EPSILON) {
      return highDiff < bestDiff ? { bestDiff: highDiff, bestOpt: maxOpt(binVar) } : { bestDiff, bestOpt: { kind: 'off' } };
    }
    let bestOpt: BuffAssignment = highDiff < bestDiff ? maxOpt(binVar) : { kind: 'off' };
    if (highDiff < bestDiff) bestDiff = highDiff;
    let bestVal = loIdx;
    const makeStackOpt = (val: number): BuffAssignment => ({ kind: 'stack', stackKey: range.key, stackSubject: range.subject, stackUnit: range.unit, stackValue: val, stackLabel: `${val}${suffix}` });
    while (loIdx <= hiIdx && canContinueScenario()) {
      const mid = (loIdx + hiIdx) >> 1, opt = makeStackOpt(mid);
      const mMap = buildVarMap(searchVars, chosen, [[binVar, opt]]);
      const mSt = evalBudget(ctx, scenario, mMap);
      if (!mSt || mSt.value === null) break;
      recordCandidate(scenario, ctx, activeVars, mMap, mSt);
      const diff = Math.abs(mSt.value - target);
      if (diff < bestDiff) { bestDiff = diff; bestVal = mid; bestOpt = opt; }
      if (mSt.value < target) loIdx = mid + 1; else if (mSt.value > target) hiIdx = mid - 1; else break;
    }
    for (const offset of [-1, 1]) {
      const n = bestVal + offset;
      if (n < range.min || n > range.max) continue;
      const opt = makeStackOpt(n), nMap = buildVarMap(searchVars, chosen, [[binVar, opt]]);
      const nSt = evalBudget(ctx, scenario, nMap);
      if (nSt && nSt.value !== null) {
        recordCandidate(scenario, ctx, activeVars, nMap, nSt);
        const diff = Math.abs(nSt.value - target);
        if (diff < bestDiff) { bestDiff = diff; bestOpt = opt; }
      }
    }
    return { bestDiff, bestOpt };
  };

  interface ReadyScenario { item: PendingScenario; activeVars: BuffVariable[]; binVar?: BuffVariable; searchVars: BuffVariable[]; hasNonMonotonic: boolean; bestDist: number; }
  const readyForDfs: ReadyScenario[] = [];
  pending.sort((a, b) => a.intervalDist - b.intervalDist);
  stageBase = 0.25; stageSpan = 0.45; stageTotal = Math.max(1, pending.length); stageDone = 0;

  for (const item of pending) {
    if (!canContinue()) break;
    const { scenario, ctx, rawVars, allOff, allMax, minState, maxState, lo, hi } = item;
    curPhase = 'searching-buffs'; curScanned = stage1Scanned; curLabel = scenarioProgressLabel(scenario);
    scenarioEvals = 0; scenarioCap = 360;
    const coarseBound = dynamicBound();
    if (minState.value !== null && maxState.value !== null && Number.isFinite(coarseBound) && (target < lo * 0.8 - coarseBound || target > hi * 1.25 + coarseBound)) {
      hitsPruned++; prunedCount += Math.max(0, rawVars.reduce((acc, v) => Math.min(100_000, acc * v.options.length), 1) - 2);
      stageDone++; emitProgress('searching-buffs', hitsTotal, stage1Scanned, hitsPruned, stageBase + stageSpan * (stageDone / stageTotal), stageDone, stageTotal, curLabel);
      continue;
    }

    const activeVars: BuffVariable[] = [];
    const rMinById = new Map<string, number>(), rMaxById = new Map<string, number>(), optRatiosById = new Map<string, Map<string, number>>();
    let hasNonMonotonic = false;
    const d0 = minState.value ?? 0, dMaxVal = maxState.value ?? 0;
    for (const v of rawVars) {
      if (!canContinueScenario()) break;
      const withoutMax = evalBudget(ctx, scenario, withOverride(allMax, v, { kind: 'off' }));
      if (!withoutMax) break;
      const dMax = dMaxVal && withoutMax.value !== null ? dMaxVal - withoutMax.value : 0;
      const onlyMap = withOverride(allOff, v, maxOpt(v));
      const onlyOn = evalBudget(ctx, scenario, onlyMap);
      if (!onlyOn) break;
      const dMin = d0 && onlyOn.value !== null ? onlyOn.value - d0 : 0;
      let impact = Math.max(Math.abs(dMax), Math.abs(dMin)), hasNeg = dMax < -ZERO_EPSILON || dMin < -ZERO_EPSILON;
      if (Math.abs(dMin) > ZERO_EPSILON) recordCandidate(scenario, ctx, [v], onlyMap, onlyOn);
      const isBranchOrTier = v.options.some(o => o.kind === 'branch' || o.kind === 'tier');
      if (isBranchOrTier && v.options.length > 2) {
        const oMap = new Map<string, number>();
        const keptOpts: BuffAssignment[] = [v.options[0]];
        for (let i = 1; i < v.options.length; i++) {
          if (!canContinueScenario()) break;
          const opt = v.options[i];
          const midMap = i === v.options.length - 1 ? onlyMap : withOverride(allOff, v, opt);
          const mid = i === v.options.length - 1 ? onlyOn : evalBudget(ctx, scenario, midMap);
          if (!mid) break;
          const d = d0 && mid.value !== null ? mid.value - d0 : 0;
          impact = Math.max(impact, Math.abs(d)); if (d < -ZERO_EPSILON) hasNeg = true;
          const key = opt.tierId ?? opt.branchId;
          if (Math.abs(d) > ZERO_EPSILON) {
            keptOpts.push(opt);
            if (d0 > 0 && mid.value && key) oMap.set(key, mid.value / d0);
            if (i !== v.options.length - 1) recordCandidate(scenario, ctx, [v], midMap, mid);
          }
        }
        v.options = keptOpts;
        optRatiosById.set(v.id, oMap);
      }
      if (v.rangeStack && v.rangeStack.min === 0 && d0 > 0 && canContinueScenario()) {
        const zOpt: BuffAssignment = { kind: 'stack', stackKey: v.rangeStack.key, stackSubject: v.rangeStack.subject, stackUnit: v.rangeStack.unit, stackValue: 0, stackLabel: `0${v.rangeStack.unit === 'count' ? '层' : '点'}` };
        const zSt = evalBudget(ctx, scenario, withOverride(allOff, v, zOpt));
        if (zSt?.value != null && Math.abs(zSt.value - d0) <= ZERO_EPSILON) {
          v.rangeStack = { ...v.rangeStack, min: 1 };
          v.options = v.options.filter(o => !(o.kind === 'stack' && o.stackValue === 0));
        }
      }
      if ((impact <= ZERO_EPSILON && minState.value !== null && maxState.value !== null) || v.options.length < 2) continue;
      v.impact = impact;
      v.nonMonotonic = v.nonMonotonic || hasNeg || (v.card.tiers !== undefined && v.card.tiers.length > 2);
      if (v.nonMonotonic) hasNonMonotonic = true;
      rMinById.set(v.id, d0 > 0 && onlyOn.value ? onlyOn.value / d0 : 1);
      rMaxById.set(v.id, withoutMax.value && withoutMax.value > 0 && dMaxVal > 0 ? dMaxVal / withoutMax.value : (d0 > 0 && onlyOn.value ? onlyOn.value / d0 : 1));
      activeVars.push(v);
    }
    if (!canContinue()) break;

    const exactBound = dynamicBound();
    if (!activeVars.length || (!hasNonMonotonic && minState.value !== null && maxState.value !== null && Number.isFinite(exactBound) && (target < minState.value - exactBound || target > maxState.value + exactBound))) {
      hitsPruned++; prunedCount += activeVars.reduce((acc, v) => Math.min(100_000, acc * v.options.length), 1);
      stageDone++; emitProgress('searching-buffs', hitsTotal, stage1Scanned, hitsPruned, stageBase + stageSpan * (stageDone / stageTotal), stageDone, stageTotal, curLabel);
      continue;
    }

    survivingHits++;
    activeVars.sort((a, b) => Number(b.nonMonotonic) - Number(a.nonMonotonic) || b.impact - a.impact);
    const binVar = normalizedInput.options.enableBinarySearchStacks
      ? activeVars.find(v => v.rangeStack && v.rangeStack.max > 12 && !v.nonMonotonic) ?? activeVars.find(v => v.rangeStack && !v.nonMonotonic)
      : undefined;
    const mitmBin = binVar?.rangeStack && binVar.rangeStack.max > 12 ? binVar : undefined;
    const searchVars = binVar ? activeVars.filter(v => v !== binVar) : activeVars;

    // Stage 2A: Log-space Meet-in-the-Middle global ranking + exact verification + 1-step polish.
    const activeMaxMap = buildVarMap(activeVars, activeVars.map(v => maxOpt(v)));
    const activeMaxSt = evalBudget(ctx, scenario, activeMaxMap);
    if (activeMaxSt) recordCandidate(scenario, ctx, activeVars, activeMaxMap, activeMaxSt);
    let bestDist = Math.min(minState.value !== null ? Math.abs(minState.value - target) : Infinity, activeMaxSt?.value != null ? Math.abs(activeMaxSt.value - target) : Infinity);

    const svars: SurrogateVar[] = [];
    for (let idx = 0; idx < activeVars.length; idx++) {
      const v = activeVars[idx];
      if (v === mitmBin) continue;
      const rMin = Math.max(1e-4, rMinById.get(v.id) ?? 1), rMax = Math.max(1e-4, rMaxById.get(v.id) ?? rMin);
      const stackSpec = v.rangeStack && v.rangeStack.max <= 12 ? v.rangeStack : getCardStackField(v.card, ctx.baseProject);
      let rZero = 1;
      if (stackSpec && stackSpec.min === 0 && d0 > 0 && canContinueScenario()) {
        const zOpt: BuffAssignment = { kind: 'stack', stackKey: stackSpec.key, stackSubject: stackSpec.subject, stackUnit: stackSpec.unit, stackValue: 0, stackLabel: `0${stackSpec.unit === 'count' ? '层' : '点'}` };
        const zSt = evalBudget(ctx, scenario, withOverride(allOff, v, zOpt));
        if (zSt?.value) rZero = zSt.value / d0;
      }
      const expandOpts: BuffAssignment[] = v.rangeStack && v.rangeStack.max <= 12
        ? [{ kind: 'off' }, ...Array.from({ length: v.rangeStack.max - v.rangeStack.min + 1 }, (_, k) => ({
          kind: 'stack' as const, stackKey: v.rangeStack!.key, stackSubject: v.rangeStack!.subject, stackUnit: v.rangeStack!.unit,
          stackValue: v.rangeStack!.min + k, stackLabel: `${v.rangeStack!.min + k}${v.rangeStack!.unit === 'count' ? '层' : '点'}`,
        }))]
        : v.options;
      const oMap = optRatiosById.get(v.id);
      const opts: SurrogateOpt[] = expandOpts.map(opt => {
        let loR = 1, hiR = 1;
        if (opt.kind === 'on') { loR = rMin; hiR = rMax; }
        else if (opt.kind === 'tier' || opt.kind === 'branch') {
          const key = opt.tierId ?? opt.branchId;
          const tR = key ? oMap?.get(key) : undefined;
          loR = tR ?? rMin; hiR = tR ? (1 + (tR - 1) * (rMax - 1) / Math.max(1e-4, rMin - 1)) : rMax;
        } else if (opt.kind === 'stack' && stackSpec) {
          const frac = stackSpec.max > stackSpec.min ? ((opt.stackValue ?? stackSpec.max) - stackSpec.min) / (stackSpec.max - stackSpec.min) : 1;
          loR = rZero + (rMin - rZero) * frac; hiR = rZero + (rMax - rZero) * frac;
        }
        const lm = Math.log(Math.max(1e-4, loR)), lx = Math.log(Math.max(1e-4, hiR));
        return { opt, logMin: lm, logMid: (lm + lx) * 0.5, logMax: lx };
      });
      svars.push({ idx, opts });
    }
    const mitmBinSpan = mitmBin ? Math.max(0, Math.log(Math.max(1e-4, Math.sqrt((rMinById.get(mitmBin.id) ?? 1) * (rMaxById.get(mitmBin.id) ?? 1))))) : 0;
    const picksList = d0 > 0 ? collectMitmPicks(svars, d0, target, mitmBinSpan) : [];
    const verifiedTop: { dist: number; cur: BuffAssignment[] }[] = [];
    for (const pickMap of picksList) {
      if (!canContinueScenario()) break;
      const cur = activeVars.map((_, i) => pickMap.get(i) ?? { kind: 'off' as const });
      let dist = Infinity;
      if (mitmBin) {
        const solved = runBinLeaf(ctx, scenario, activeVars, activeVars.filter(v => v !== mitmBin), cur.filter((_, i) => activeVars[i] !== mitmBin), mitmBin);
        dist = solved.bestDiff; cur[activeVars.indexOf(mitmBin)] = solved.bestOpt;
      } else {
        const map = buildVarMap(activeVars, cur), st = evalBudget(ctx, scenario, map);
        if (st && st.value !== null) { recordCandidate(scenario, ctx, activeVars, map, st); dist = Math.abs(st.value - target); }
      }
      if (dist < bestDist) bestDist = dist;
      if (verifiedTop.length < 2 || dist < verifiedTop[verifiedTop.length - 1].dist) {
        verifiedTop.push({ dist, cur }); verifiedTop.sort((a, b) => a.dist - b.dist);
        if (verifiedTop.length > 2) verifiedTop.pop();
      }
      if (bestDist <= 0.5 && topList.length >= maxResults && topList[maxResults - 1].absDelta <= 1) break;
    }
    const byImpact = activeVars.map((_, i) => i).sort((a, b) => activeVars[b].impact - activeVars[a].impact);
    for (const seed of verifiedTop) {
      if (seed.dist <= 0.5 || !canContinueScenario()) continue;
      const cur = [...seed.cur]; let curDist = seed.dist;
      for (const idx of byImpact) {
        if (!canContinueScenario()) break;
        const v = activeVars[idx];
        if (normalizedInput.options.enableBinarySearchStacks && v.rangeStack && !v.nonMonotonic) {
          const solved = runBinLeaf(ctx, scenario, activeVars, activeVars.filter((_, i) => i !== idx), cur.filter((_, i) => i !== idx), v);
          if (solved.bestDiff + 1e-4 < curDist) { curDist = solved.bestDiff; cur[idx] = solved.bestOpt; }
          continue;
        }
        const curOpt = cur[idx]; let bestOpt = curOpt;
        for (const opt of v.options) {
          if (opt === curOpt || (opt.kind === curOpt.kind && opt.tierId === curOpt.tierId && opt.stackValue === curOpt.stackValue && opt.branchId === curOpt.branchId)) continue;
          cur[idx] = opt;
          const map = buildVarMap(activeVars, cur), st = evalBudget(ctx, scenario, map);
          if (!st || st.value === null) break;
          recordCandidate(scenario, ctx, activeVars, map, st);
          const d = Math.abs(st.value - target);
          if (d + 1e-4 < curDist) { curDist = d; bestOpt = opt; }
        }
        cur[idx] = bestOpt;
      }
      if (curDist < bestDist) bestDist = curDist;
    }

    readyForDfs.push({ item, activeVars, binVar, searchVars, hasNonMonotonic, bestDist });
    stageDone++;
    emitProgress('searching-buffs', hitsTotal, stage1Scanned, hitsPruned, stageBase + stageSpan * (stageDone / stageTotal), stageDone, stageTotal, curLabel);
  }

  readyForDfs.sort((a, b) => a.bestDist - b.bestDist);
  stageBase = 0.7; stageSpan = 0.3; stageTotal = Math.max(1, readyForDfs.length); stageDone = 0;
  for (const entry of readyForDfs) {
    if (!canContinue()) break;
    const { item: { scenario, ctx, minState, maxState }, activeVars, binVar, searchVars, hasNonMonotonic } = entry;
    curPhase = 'refining-matches'; curScanned = hitsTotal; curLabel = scenarioProgressLabel(scenario);
    const bound = dynamicBound();
    if (!hasNonMonotonic && minState.value !== null && maxState.value !== null && Number.isFinite(bound) && (target < minState.value - bound || target > maxState.value + bound)) {
      prunedCount += activeVars.reduce((acc, v) => Math.min(100_000, acc * v.options.length), 1);
      stageDone++;
      emitProgress('refining-matches', hitsTotal, hitsTotal, hitsPruned, stageBase + stageSpan * (stageDone / stageTotal), stageDone, stageTotal, curLabel);
      continue;
    }
    scenarioEvals = 0;
    scenarioCap = Math.max(400, Math.floor((maxEvaluations - evaluatedCount) / Math.max(1, readyForDfs.length - stageDone)));
    const suffixMono = new Array<boolean>(searchVars.length + 1).fill(true);
    for (let i = searchVars.length - 1; i >= 0; i--) suffixMono[i] = suffixMono[i + 1] && !searchVars[i].nonMonotonic;
    const chosen = new Array<BuffAssignment>(searchVars.length);

    const dfs = (depth: number) => {
      if (!canContinueScenario()) return;
      if (depth >= searchVars.length) {
        if (binVar?.rangeStack) { runBinLeaf(ctx, scenario, activeVars, searchVars, chosen, binVar); return; }
        const map = buildVarMap(searchVars, chosen);
        const st = evalBudget(ctx, scenario, map);
        if (st) recordCandidate(scenario, ctx, activeVars, map, st);
        return;
      }
      if ((binVar || searchVars.length - depth >= 3) && suffixMono[depth]) {
        const loMap = new Map<string, BuffAssignment>(), hiMap = new Map<string, BuffAssignment>();
        for (let i = 0; i < depth; i++) { assignVar(loMap, searchVars[i], chosen[i]); assignVar(hiMap, searchVars[i], chosen[i]); }
        for (let i = depth; i < searchVars.length; i++) { assignVar(loMap, searchVars[i], { kind: 'off' }); assignVar(hiMap, searchVars[i], maxOpt(searchVars[i])); }
        if (binVar) { assignVar(loMap, binVar, { kind: 'off' }); assignVar(hiMap, binVar, maxOpt(binVar)); }
        const loSt = evalBudget(ctx, scenario, loMap);
        if (!loSt) return;
        recordCandidate(scenario, ctx, activeVars, loMap, loSt);
        if (loSt.value !== null && target < loSt.value - dynamicBound()) { prunedCount += searchVars.slice(depth).reduce((acc, v) => Math.min(50_000, acc * v.options.length), 1); return; }
        const hiSt = evalBudget(ctx, scenario, hiMap);
        if (!hiSt) return;
        recordCandidate(scenario, ctx, activeVars, hiMap, hiSt);
        if (hiSt.value !== null && target > hiSt.value + dynamicBound()) { prunedCount += searchVars.slice(depth).reduce((acc, v) => Math.min(50_000, acc * v.options.length), 1); return; }
      }
      const opts = searchVars[depth].options;
      for (let oi = opts.length - 1; oi >= 0; oi--) { if (!canContinueScenario()) return; chosen[depth] = opts[oi]; dfs(depth + 1); }
    };
    dfs(0); scenarioCap = Infinity; stageDone++;
    emitProgress('refining-matches', hitsTotal, hitsTotal, hitsPruned, stageBase + stageSpan * (stageDone / stageTotal), stageDone, stageTotal, curLabel);
  }

  emitProgress('completed', hitsTotal, hitsTotal, hitsPruned, 1, hitsTotal, hitsTotal, '正在汇总匹配结果', true);
  const rawMatches = topList.map(c => makeMatch(c.scenario, c.ctx, normalizedInput, c.assignments, c.evalState, c.sig)).sort(compareCandidates);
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
    status: aborted ? 'aborted' : budgetReached ? 'budget-reached' : 'completed', matches,
    stats: { candidateHits: hitsTotal, survivingHits, evaluated: evaluatedCount, pruned: prunedCount, elapsedMs: Date.now() - startedAt, truncated: false },
    ...(budgetReached ? { message: `已达到单次计算预算，已展示当前最接近的前 ${matches.length} 组结果，可补充已知条件以进一步缩小范围。` } : {}),
  };
}
