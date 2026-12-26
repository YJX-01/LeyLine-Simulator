import {
  DEFAULT_COMBAT_BASELINE,
  characterHitRef,
  definitionKey,
  equipmentHits,
  findBuildHit,
  isTransformative,
  partyInfusionFact,
  projectSchema,
  putHitFact,
  talentInputMaximum,
  transformativeElements,
  transformativeFamilies,
  type Build,
  type CalculationBinding,
  type CalculationBundle,
  type CalculatorDamageGroup,
  type CombatFrame,
  type DamageRequest,
  type DamageResult,
  type Element,
  type HitRef,
  type PartyInfusionElement,
  type Project,
  type ProjectReaction,
} from '@leyline/schema';
import { authoredHit, authoredHitEntries, hitOrdinaryReactions } from '@leyline/schema/hit-bindings';
import {
  calculatorAbsorbedElementSpec,
  calculatorPersonalInfusion,
  compareNumericRelation,
  formulaTemplateOf,
  staticRankSatisfied,
} from '../../calculation/runtime/condition-presets';
import {
  SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS,
  appendSingleContributorReaction,
  clonePlain,
  type SingleContributorReaction,
} from '../../calculation/project/project-primitives';
import { isHexerei, suppliesMoonsign } from '../../calculation/runtime/effects';
import {
  calculatorHitElement,
  calculatorPartyInfusionOptions,
  countMatchingTeamActors,
  prepareCalculatorEvaluationProject,
  reconcileCalculatorHitState,
  reconcileTeammateCalculatorEffects,
  writeCalculatorPersonalInfusion,
} from '../../calculation/snapshot';
import { evaluateTimeline } from '../../timeline/evaluate';
import { projectWithCritModes } from '../fast-evaluator/hit-evaluator';
import { runReverseSearch } from './solver';
import {
  type ReverseBuffAtom,
  type ReverseBuffLock,
  type ReverseScenarioInput,
  type ReverseSearchMatch,
  type ReverseSearchProgress,
  buildGroupedBuffVariables,
  resolveLinkedAtomLocks,
} from './variables';

const LUNAR_FAMILIES = Object.keys(SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS) as (keyof typeof SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS)[];

export type ReverseCritFilter = 'any' | 'critical' | 'noncritical';
export type ReverseOrdinaryReaction = 'none' | 'vaporize' | 'melt' | 'aggravate' | 'spread';
export type ReverseDamageGroupFilter = CalculatorDamageGroup | 'reaction' | 'lunar-reaction' | 'stellar-reaction';

export type ReverseLockedHit =
  | { kind: 'hit'; hitRef: HitRef; hitId: string; damage?: DamageRequest }
  | { kind: 'reaction'; family: SingleContributorReaction; element?: ProjectReaction['element']; coefficient?: number };

export interface ReverseInfusionFilter {
  party?: 'any' | 'none' | PartyInfusionElement;
  personal?: 'any' | 'true' | 'false';
  absorbed?: 'any' | 'none' | Element;
}

export interface ReverseScenarioSpec {
  id: string;
  hitRef?: HitRef;
  standalone?: {
    family: SingleContributorReaction;
    element: ProjectReaction['element'];
    coefficient?: number;
    stageId?: string;
  };
  element: Element;
  crit: 'critical' | 'noncritical';
  reaction: ReverseOrdinaryReaction;
  infusion?: { kind: 'party' | 'personal' | 'absorbed'; element: Element };
  inputValues?: readonly number[];
  input: ReverseScenarioInput;
}

export interface ReverseSearchEstimate {
  candidateHits: number;
  scenarioCount: number;
  unknownBuffCount: number;
  lockedOnCount: number;
  lockedOffCount: number;
  estimatedCombinations: number;
}

interface ReverseStellarStageSpec {
  id: string;
  element: ProjectReaction['element'];
  coefficient: number;
}

interface ReverseWorkflowQuery {
  targetDamage: number;
  critFilter: ReverseCritFilter;
  includeStandaloneReactions: boolean;
  damageGroups?: readonly ReverseDamageGroupFilter[];
  reactions?: readonly ReverseOrdinaryReaction[];
  elements?: readonly Element[];
  locks: Readonly<Record<string, ReverseBuffLock>>;
  enableBinarySearchStacks: boolean;
}

interface ReverseScenarioFilterQuery {
  critFilter: ReverseCritFilter;
  includeStandaloneReactions?: boolean;
  damageGroups?: readonly ReverseDamageGroupFilter[];
  reactions?: readonly ReverseOrdinaryReaction[];
  elements?: readonly Element[];
}

interface ReverseScenarioBuildInput {
  project: Project;
  actorId: string;
  teamChoiceIds: ReadonlySet<string>;
  lockedTarget?: ReverseLockedHit;
  infusion?: ReverseInfusionFilter;
  stellarStages?: readonly ReverseStellarStageSpec[];
  query: ReverseScenarioFilterQuery;
}

interface ReverseEstimateInput {
  project: Project;
  actorId: string;
  atoms: readonly ReverseBuffAtom[];
  lockedTarget?: ReverseLockedHit;
  stellarStages?: readonly ReverseStellarStageSpec[];
  query: ReverseScenarioFilterQuery & { locks: Readonly<Record<string, ReverseBuffLock>> };
}

interface ReverseWorkflowRequest {
  project: Project;
  actorId: string;
  query: ReverseWorkflowQuery;
  atoms: readonly ReverseBuffAtom[];
  teamChoiceIds: ReadonlySet<string>;
  lockedTarget?: ReverseLockedHit;
  infusion?: ReverseInfusionFilter;
  stellarStages?: readonly ReverseStellarStageSpec[];
  maxResults?: number;
  maxEvaluations?: number;
}

interface ReverseWorkflowHooks {
  onProgress?: (progress: ReverseSearchProgress) => void;
  shouldAbort?: () => boolean;
  formatProgressLabel?: (scenario: ReverseScenarioSpec) => string;
}

interface ReverseCandidateHitSpec {
  ref: HitRef;
  skillId: string;
  group: CalculatorDamageGroup;
  element: Element;
  available: boolean;
  teamPremiseMet: boolean;
  name: string;
  alias?: string;
  code?: string;
}

export interface ReverseWorkflowMatch {
  scenario: ReverseScenarioSpec;
  raw: ReverseSearchMatch;
  canonicalProject: Project;
  canonicalReal: DamageResult;
  predictedDamage: number;
  absDelta: number;
}

export function emptyReverseDamageRequest(): DamageRequest {
  return { hit: { definition: { group: 'characters', namespace: 'builtin', id: '' }, hitId: '' }, crit: 'critical', reaction: 'none' };
}

export function cloneReverseDamage(damage: DamageRequest): DamageRequest {
  return {
    ...damage,
    hit: { ...damage.hit, definition: { ...damage.hit.definition } },
    ...(damage.facts ? { facts: damage.facts.map(row => ({ subject: row.subject, values: { ...row.values } })) } : {}),
    ...(damage.effectApplications ? { effectApplications: damage.effectApplications.map(app => ({ ...app })) } : {}),
    ...(damage.reaction && damage.reaction !== 'none' ? { reaction: { ...damage.reaction } } : {}),
  };
}

function shallowCloneReverseProject(project: Project): Project {
  return {
    ...project,
    timeline: project.timeline.map(entry => ({
      ...entry,
      ...(entry.damage ? { damage: cloneReverseDamage(entry.damage) } : {}),
      ...(entry.reactionEvent ? { reactionEvent: clonePlain(entry.reactionEvent) } : {}),
      ...(entry.facts ? { facts: clonePlain(entry.facts) } : {}),
    })),
    buffs: (project.buffs ?? []).map(buff => ({ ...buff, buff: { ...buff.buff } })),
    effectRevisions: project.effectRevisions?.map(rev => ({ ...rev })),
  };
}

export function makeReverseBaseProject(project: Project): Project {
  return {
    ...project,
    timeline: [],
    buffs: [],
    effectRevisions: undefined,
    combatBaseline: { ...DEFAULT_COMBAT_BASELINE, ...project.combatBaseline },
    ...(project.timing ? { timing: { ...project.timing, autoExpand: false } } : {}),
  };
}

const matchesGroup = (group: ReverseDamageGroupFilter, filter?: readonly ReverseDamageGroupFilter[]) =>
  !filter?.length || filter.includes(group);

function isTeamBindingSatisfied(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle,
  actors: Project['candidate']['actors'],
  ownerId?: string,
): boolean {
  if (!binding) return true;
  if (binding.kind === 'fact' && binding.scope === 'team') {
    const moonsign = actors.filter(a => Boolean(a.build && suppliesMoonsign(a.build))).length;
    if (binding.key === 'fullMoonsign' && moonsign < 2) return false;
    if (binding.key === 'firstMoonsign' && moonsign < 1) return false;
    const hexerei = actors.filter(a => Boolean(a.build && isHexerei(a.build))).length;
    if (binding.key === 'hexereiSecretRite' && hexerei < 2) return false;
    return true;
  }
  if (binding.kind !== 'formula') return true;
  const formula = formulaTemplateOf(bundle, binding.formula);
  if (!formula) return true;
  if (formula.id === 'condition-group') {
    if (formula.negate) return true;
    const results = Object.keys(binding.inputs).sort().map(k => isTeamBindingSatisfied(binding.inputs[k], bundle, actors, ownerId));
    return formula.operator === 'all' || formula.terms === 1 ? results.every(Boolean) : !results.length || results.some(Boolean);
  }
  if ((formula.id === 'quantity-condition' || formula.id === 'threshold-condition') && formula.threshold !== undefined) {
    const input = binding.inputs[formula.input];
    if (input?.kind !== 'team-count') return true;
    return compareNumericRelation(countMatchingTeamActors(input, actors, ownerId), formula.relation, formula.threshold);
  }
  return true;
}

function isHitTeamPremiseSatisfied(
  selected: ReturnType<typeof findBuildHit>,
  actors: Project['candidate']['actors'],
  ownerId?: string,
): boolean {
  if (!selected) return true;
  const branches = Object.values(selected.hit.damage);
  return !branches.length || branches.some(b => isTeamBindingSatisfied(b.predicate, selected.entity.calculation.bundle, actors, ownerId));
}

/** Enumerate all candidate character & equipment hits without UI presentation text. */
export function enumerateActorCandidateHits(
  build: Build,
  actors: Project['candidate']['actors'],
  ownerId: string,
): ReverseCandidateHitSpec[] {
  const character = build.character;
  const display = character.metadata.calculator;
  const choices: ReverseCandidateHitSpec[] = [];

  for (const talent of character.talents) {
    const grants = new Map(authoredHitEntries(character.metadata, talent.id).map(entry => [entry.hit.id, entry.unlock]));
    for (const hit of talent.hits) {
      const families = Object.keys(hit.damage);
      const unlock = grants.get(hit.id);
      const ref = characterHitRef(character, hit.id);
      const selected = findBuildHit(build, ref);
      const branches = selected ? Object.values(selected.hit.damage) : [];
      const rankReplaced = Boolean(
        selected && branches.length > 0 && branches.every(
          b => staticRankSatisfied(b.predicate, selected.entity.calculation.bundle, {
            constellation: build.constellation,
            ascension: build.ascension,
          }) === false,
        ),
      );
      const lockedByRank = Boolean(unlock && build[unlock.state] < unlock.rank) || rankReplaced;
      const available = !lockedByRank && families.length > 0 && (!talent.noIndependentDamage || hit.origin === 'triggered');
      const card = display?.hits?.[hit.id];
      choices.push({
        ref,
        skillId: talent.id,
        group: hit.category,
        element: hit.element as Element,
        available,
        teamPremiseMet: !available || isHitTeamPremiseSatisfied(selected, actors, ownerId),
        name: hit.name,
        ...(card?.alias ? { alias: card.alias } : {}),
        ...(card?.code ? { code: card.code } : {}),
      });
    }
  }

  for (const { entity, ref, hit } of equipmentHits(build)) {
    const origin = entity.kind === 'weapon-definition' ? 'weapon' : 'set';
    const card = entity.metadata.calculator?.hits?.[hit.id];
    choices.push({
      ref,
      skillId: entity.id,
      group: hit.category ?? origin,
      element: hit.element as Element,
      available: true,
      teamPremiseMet: true,
      name: hit.name,
      ...(card?.alias ? { alias: card.alias } : {}),
      ...(card?.code ? { code: card.code } : {}),
    });
  }
  return choices;
}

function expandElementVariants(
  recProject: Project,
  recDamage: DamageRequest,
  selected: NonNullable<ReturnType<typeof findBuildHit>>,
  build: Build,
  actorId: string,
  recordId: string,
  infusion?: ReverseInfusionFilter,
) {
  const partyOpts = calculatorPartyInfusionOptions(recProject, recDamage, selected, actorId, 0, recordId);
  const personalSpec = calculatorPersonalInfusion(selected, build.constellation, actorId);
  const selectablePersonal = personalSpec && !personalSpec.defaultValue ? personalSpec : undefined;
  const absorbedSpec = calculatorAbsorbedElementSpec(selected, recProject.candidate.actors, actorId);

  let elVariants: { damage: DamageRequest; infusion?: ReverseScenarioSpec['infusion'] }[] = [{ damage: cloneReverseDamage(recDamage) }];
  if (partyOpts.size > 0) {
    const vals = infusion?.party && infusion.party !== 'any' ? [infusion.party] : ['none', ...partyOpts.keys()];
    elVariants = elVariants.flatMap(v => vals.map(val => {
      const next = cloneReverseDamage(v.damage);
      putHitFact(next.facts ??= [], { kind: 'event' }, partyInfusionFact, { kind: 'enum', value: val });
      return { damage: next, infusion: val === 'none' ? v.infusion : { kind: 'party', element: val as Element } };
    }));
  }
  if (selectablePersonal) {
    const vals = infusion?.personal === 'true' ? [true] : infusion?.personal === 'false' ? [false] : [false, true];
    elVariants = elVariants.flatMap(v => vals.map(val => {
      const next = cloneReverseDamage(v.damage);
      writeCalculatorPersonalInfusion(next, actorId, selectablePersonal.key, val);
      return { damage: next, infusion: val ? { kind: 'personal', element: selectablePersonal.element as Element } : v.infusion };
    }));
  }
  if (absorbedSpec) {
    const allAbs = [...(absorbedSpec.allowNone ? ['none'] : []), ...absorbedSpec.options];
    const vals = infusion?.absorbed && infusion.absorbed !== 'any'
      ? (allAbs.includes(infusion.absorbed) ? [infusion.absorbed] : [])
      : allAbs;
    elVariants = elVariants.flatMap(v => vals.map(val => {
      const next = cloneReverseDamage(v.damage);
      putHitFact(next.facts ??= [], { kind: 'event' }, 'absorbedElement', { kind: 'enum', value: val });
      return { damage: next, infusion: val === 'none' ? v.infusion : { kind: 'absorbed', element: val as Element } };
    }));
  }
  return elVariants;
}

function buildHitReverseScenarios(
  request: ReverseScenarioBuildInput,
  build: Build,
  allowedCrit: ('critical' | 'noncritical')[],
): ReverseScenarioSpec[] {
  const { project, actorId, query, teamChoiceIds, lockedTarget: locked, infusion } = request;
  const lockedHitDamage = locked?.kind === 'hit' ? locked.damage : undefined;
  const allChoices = enumerateActorCandidateHits(build, project.candidate.actors, actorId);
  const candidateHits = locked?.kind === 'hit'
    ? allChoices.filter(c => c.ref.hitId === locked.hitId && definitionKey(c.ref.definition) === definitionKey(locked.hitRef.definition))
    : allChoices.filter(c => c.available && c.teamPremiseMet && matchesGroup(c.group, query.damageGroups));

  const scenarios: ReverseScenarioSpec[] = [];
  for (const choice of candidateHits) {
    const selected = findBuildHit(build, choice.ref);
    if (!selected) continue;
    const baseProject = makeReverseBaseProject(project);
    const recordId = 'rev-hit';
    const initialDamage: DamageRequest = lockedHitDamage ? cloneReverseDamage(lockedHitDamage) : emptyReverseDamageRequest();
    initialDamage.hit = { ...choice.ref, definition: { ...choice.ref.definition } };
    baseProject.timeline.push({ id: recordId, actor: actorId, kind: 'damage', timeMs: 0, order: 0, damage: initialDamage });

    const rec = reconcileCalculatorHitState(baseProject, actorId, initialDamage, 0, recordId);
    const recProject: Project = {
      ...rec.project,
      candidate: project.candidate,
      ...(project.reactionRules ? { reactionRules: project.reactionRules } : {}),
    };
    reconcileTeammateCalculatorEffects(recProject, rec.damage, actorId, teamChoiceIds, 0, recordId);
    const recTimelineEntry = recProject.timeline.find(e => e.id === recordId);
    if (recTimelineEntry) recTimelineEntry.damage = rec.damage;

    const rawLabel = choice.alias ? `${choice.alias} (${choice.name})` : choice.name;
    const authoredFamily = authoredHit(build.character.metadata, selected.talent?.id, selected.hit.id)?.family;
    const primaryFamily = typeof authoredFamily === 'string'
      ? authoredFamily
      : (!selected.talent ? (Object.keys(selected.hit.damage)[0] ?? 'ordinary') : 'ordinary');

    for (const elVar of expandElementVariants(recProject, rec.damage, selected, build, actorId, recordId, infusion)) {
      const effectiveElement = calculatorHitElement(recProject, elVar.damage, selected, actorId, 0, recordId) as Element;
      if (query.elements?.length && !query.elements.includes(effectiveElement)) continue;
      const legalRx: ReverseOrdinaryReaction[] = ['none', ...(hitOrdinaryReactions(selected.hit, effectiveElement) as ReverseOrdinaryReaction[])];
      const rxList = query.reactions?.length ? legalRx.filter(r => query.reactions!.includes(r)) : legalRx;
      const critList = selected.hit.critical === 'always' ? allowedCrit.filter(c => c === 'critical') : allowedCrit;

      let inputVars: { facts: DamageRequest['facts']; values: number[] }[] = [
        { facts: elVar.damage.facts?.map(row => ({ subject: row.subject, values: { ...row.values } })), values: [] },
      ];
      if (locked?.kind !== 'hit' && selected.talent?.inputs?.length) {
        for (const inp of selected.talent.inputs) {
          const max = talentInputMaximum(inp, build.constellation);
          const vals = inp.integer && max - inp.min <= 4
            ? Array.from({ length: max - inp.min + 1 }, (_, i) => inp.min + i)
            : max > inp.min ? [inp.min, max] : [inp.min];
          inputVars = inputVars.flatMap(v => vals.map(val => {
            const facts = (v.facts ?? []).map(row => ({ subject: row.subject, values: { ...row.values } }));
            putHitFact(facts, { kind: 'event' }, inp.id, { ...inp.type, value: val });
            return { facts, values: vals.length > 1 ? [...v.values, val] : v.values };
          }));
        }
      }
      const infusionTag = elVar.infusion ? `${elVar.infusion.kind}:${elVar.infusion.element}` : '';
      for (const iv of inputVars) {
        const inputSig = iv.values.join('/');
        for (const reaction of rxList) {
          for (const crit of critList) {
            const sProject = shallowCloneReverseProject(recProject);
            const sDamage = cloneReverseDamage(elVar.damage);
            sDamage.facts = iv.facts?.map(row => ({ subject: row.subject, values: { ...row.values } }));
            sDamage.crit = crit;
            sDamage.reaction = reaction === 'none' ? 'none' : { type: reaction, trigger: 'record-owner' };
            const recEntry = sProject.timeline.find(e => e.id === recordId);
            if (recEntry) recEntry.damage = sDamage;
            const id = `hit:${definitionKey(choice.ref.definition)}:${choice.ref.hitId}:${effectiveElement}:${infusionTag}:${inputSig}:${reaction}:${crit}`;
            const hitFrame: CombatFrame['hit'] = {
              skillId: selected.talent?.id ?? null,
              hitId: selected.hit.id,
              category: selected.hit.category,
              element: effectiveElement,
              family: primaryFamily,
              origin: selected.hit.origin,
              reactionId: reaction === 'none' ? null : reaction,
            };
            const detail = [reaction === 'none' ? undefined : reaction, crit].filter(Boolean).join(' ');
            scenarios.push({
              id,
              hitRef: choice.ref,
              element: effectiveElement,
              crit,
              reaction,
              ...(elVar.infusion ? { infusion: elVar.infusion } : {}),
              ...(iv.values.length ? { inputValues: iv.values } : {}),
              input: {
                id,
                label: rawLabel,
                progressLabel: `${choice.code ?? rawLabel} (${detail})`,
                actorId,
                recordId,
                crit,
                project: sProject,
                damage: sDamage,
                hitFrame,
              },
            });
          }
        }
      }
    }
  }
  return scenarios;
}

function buildStandaloneReverseScenarios(
  request: ReverseScenarioBuildInput,
  allowedCrit: ('critical' | 'noncritical')[],
): ReverseScenarioSpec[] {
  const { project, actorId, query, teamChoiceIds, lockedTarget: locked, stellarStages = [] } = request;
  const rules = project.reactionRules;
  if (!rules) return [];
  const scenarios: ReverseScenarioSpec[] = [];

  const pushStandalone = (
    family: SingleContributorReaction,
    element: ProjectReaction['element'],
    coefficient: number | undefined,
    stageId: string | undefined,
    critModes: ('critical' | 'noncritical')[],
  ) => {
    if (query.elements?.length && !query.elements.includes(element as Element)) return;
    for (const crit of critModes) {
      const sProject = makeReverseBaseProject(project);
      const recordId = appendSingleContributorReaction(sProject, actorId, family, element, 0, rules, undefined, coefficient);
      const recEntry = sProject.timeline.find(e => e.id === recordId);
      if (recEntry?.reactionEvent) {
        recEntry.reactionEvent.contributors = recEntry.reactionEvent.contributors.map(o => ({ ...o, crit }));
      }
      const sDamage: DamageRequest = { ...emptyReverseDamageRequest(), crit };
      reconcileTeammateCalculatorEffects(sProject, sDamage, actorId, teamChoiceIds, 0, recordId);
      if (recEntry?.reactionEvent) recEntry.reactionEvent.facts = sDamage.facts;
      const label = stageId ? `${family}:${stageId}` : `${family}:${element}`;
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
        standalone: { family, element, ...(coefficient !== undefined ? { coefficient } : {}), ...(stageId ? { stageId } : {}) },
        element: element as Element,
        crit,
        reaction: 'none',
        input: { id, label, progressLabel: `${label} (${crit})`, actorId, recordId, crit, project: sProject, damage: sDamage, hitFrame },
      });
    }
  };

  if (locked?.kind === 'reaction') {
    const el = locked.element ?? (
      isTransformative(locked.family)
        ? transformativeElements[locked.family][0]
        : locked.family === 'stellar-swirl' ? 'anemo' : SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS[locked.family]
    );
    pushStandalone(locked.family, el, locked.coefficient, undefined, allowedCrit);
    return scenarios;
  }
  if (matchesGroup('reaction', query.damageGroups)) {
    for (const family of transformativeFamilies) {
      for (const el of family === 'swirl' ? transformativeElements.swirl : [transformativeElements[family][0]]) {
        pushStandalone(family, el, undefined, undefined, query.critFilter === 'critical' ? ['critical'] : ['noncritical']);
      }
    }
  }
  if (matchesGroup('lunar-reaction', query.damageGroups)) {
    for (const family of LUNAR_FAMILIES) {
      pushStandalone(family, SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS[family], undefined, undefined, allowedCrit);
    }
  }
  if (matchesGroup('stellar-reaction', query.damageGroups)) {
    for (const stage of stellarStages) pushStandalone('stellar-swirl', stage.element, stage.coefficient, stage.id, allowedCrit);
  }
  return scenarios;
}

/** Build the pure scenario matrix (hits + infusions + talent inputs + reactions + crits + standalone reactions). */
function buildReverseScenarios(request: ReverseScenarioBuildInput): ReverseScenarioSpec[] {
  const actor = request.project.candidate.actors.find(entry => entry.id === request.actorId);
  if (!actor?.build) return [];
  const allowedCrit: ('critical' | 'noncritical')[] = request.query.critFilter === 'any'
    ? ['critical', 'noncritical']
    : [request.query.critFilter];
  const hitScenarios = request.lockedTarget?.kind !== 'reaction'
    ? buildHitReverseScenarios(request, actor.build, allowedCrit)
    : [];
  const standaloneScenarios = request.lockedTarget?.kind === 'reaction' || request.query.includeStandaloneReactions
    ? buildStandaloneReverseScenarios(request, allowedCrit)
    : [];
  return [...hitScenarios, ...standaloneScenarios];
}

/** Fast (<1ms) pure search-space estimator using pre-built buff atoms and candidate hit enumeration. */
export function estimateReverseSearchSpacePure(request: ReverseEstimateInput): ReverseSearchEstimate {
  const { project, actorId, query, atoms, lockedTarget, stellarStages = [] } = request;
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  if (!actor?.build) {
    return { candidateHits: 0, scenarioCount: 0, unknownBuffCount: 0, lockedOnCount: 0, lockedOffCount: 0, estimatedCombinations: 0 };
  }
  const build = actor.build;
  const allChoices = enumerateActorCandidateHits(build, project.candidate.actors, actorId);
  const critMul = query.critFilter === 'any' ? 2 : 1;
  let candidateHits = 0;
  let scenarioCount = 0;

  if (lockedTarget?.kind === 'hit') {
    const choice = allChoices.find(
      i => i.ref.hitId === lockedTarget.hitId && definitionKey(i.ref.definition) === definitionKey(lockedTarget.hitRef.definition),
    );
    if (choice) {
      candidateHits = 1;
      const sel = findBuildHit(build, choice.ref);
      const legalRx: ReverseOrdinaryReaction[] = sel ? ['none', ...(hitOrdinaryReactions(sel.hit, choice.element) as ReverseOrdinaryReaction[])] : ['none'];
      const rxCount = query.reactions?.length ? Math.max(1, legalRx.filter(r => query.reactions!.includes(r)).length) : legalRx.length;
      scenarioCount = rxCount * (sel?.hit.critical === 'always' ? (query.critFilter === 'noncritical' ? 0 : 1) : critMul);
    }
  } else if (lockedTarget?.kind === 'reaction') {
    candidateHits = 1;
    scenarioCount = isTransformative(lockedTarget.family) ? 1 : critMul;
  } else {
    for (const choice of allChoices) {
      if (!choice.available || !choice.teamPremiseMet || !matchesGroup(choice.group, query.damageGroups)) continue;
      if (query.elements?.length && !query.elements.includes(choice.element)) continue;
      const sel = findBuildHit(build, choice.ref);
      if (!sel) continue;
      candidateHits++;
      const legalRx: ReverseOrdinaryReaction[] = ['none', ...(hitOrdinaryReactions(sel.hit, choice.element) as ReverseOrdinaryReaction[])];
      const rxCount = query.reactions?.length ? legalRx.filter(r => query.reactions!.includes(r)).length : legalRx.length;
      scenarioCount += rxCount * (sel.hit.critical === 'always' ? (query.critFilter === 'noncritical' ? 0 : 1) : critMul);
    }
    if (query.includeStandaloneReactions) {
      if (matchesGroup('reaction', query.damageGroups)) {
        candidateHits += transformativeFamilies.length;
        scenarioCount += transformativeFamilies.length + 3;
      }
      if (matchesGroup('lunar-reaction', query.damageGroups)) {
        candidateHits += LUNAR_FAMILIES.length;
        scenarioCount += LUNAR_FAMILIES.length * critMul;
      }
      if (matchesGroup('stellar-reaction', query.damageGroups) && stellarStages.length) {
        candidateHits += 1;
        scenarioCount += stellarStages.length * critMul;
      }
    }
  }

  const effective = resolveLinkedAtomLocks(atoms, query.locks);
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
  const buffProduct = buildGroupedBuffVariables(unknownAtoms).reduce((acc, v) => Math.min(CAP, acc * Math.max(1, v.options.length)), 1);
  return {
    candidateHits,
    scenarioCount,
    unknownBuffCount: unknownAtoms.length,
    lockedOnCount,
    lockedOffCount,
    estimatedCombinations: scenarioCount === 0 ? 0 : Math.min(CAP, scenarioCount * buffProduct),
  };
}

/** Run the full pure reverse-damage search workflow and canonical `evaluateTimeline` verification. */
export function runReverseDamageWorkflow(
  request: ReverseWorkflowRequest,
  hooks?: ReverseWorkflowHooks,
) {
  const target = request.query.targetDamage;
  const maxResults = Math.max(1, request.maxResults ?? 6);
  const emptyStats = { candidateHits: 0, survivingHits: 0, evaluated: 0, pruned: 0, elapsedMs: 0, truncated: false };
  if (!Number.isFinite(target) || target <= 0) {
    return { status: 'completed' as const, matches: [], stats: emptyStats, reasonCode: 'INVALID_TARGET_DAMAGE' as const };
  }

  const parsedProject = projectSchema.safeParse(request.project);
  const project = parsedProject.success ? parsedProject.data : request.project;
  const scenarios = buildReverseScenarios({ ...request, project });
  if (!scenarios.length) {
    return { status: 'completed' as const, matches: [], stats: emptyStats, reasonCode: 'NO_CANDIDATE_SCENARIOS' as const };
  }

  const formatProgressLabel = hooks?.formatProgressLabel;
  const engineOut = runReverseSearch(
    makeReverseBaseProject(project),
    scenarios.map(s => (formatProgressLabel ? { ...s.input, progressLabel: formatProgressLabel(s) } : s.input)),
    request.atoms,
    {
      targetDamage: target,
      enableBinarySearchStacks: request.query.enableBinarySearchStacks,
      locks: request.query.locks,
      maxResults,
      maxEvaluations: request.maxEvaluations,
    },
    hooks,
  );

  const metaById = new Map(scenarios.map(s => [s.id, s]));
  const matches: ReverseWorkflowMatch[] = [];
  for (const raw of engineOut.matches) {
    const scenario = metaById.get(raw.scenarioId);
    if (!scenario) continue;
    const { actorId, recordId } = scenario.input;
    const canonicalPrepared = prepareCalculatorEvaluationProject(raw.preparedProject, actorId, recordId);
    const canonicalCrit = projectWithCritModes(canonicalPrepared, [recordId], scenario.crit);
    const canonicalPoint = evaluateTimeline(canonicalCrit).points.find(e => e.id === recordId);
    if (!canonicalPoint?.real) continue;
    const predictedDamage = canonicalPoint.value != null && Number.isFinite(canonicalPoint.value)
      ? canonicalPoint.value
      : raw.predictedDamage;
    matches.push({
      scenario,
      raw,
      canonicalProject: shallowCloneReverseProject(canonicalCrit),
      canonicalReal: canonicalPoint.real,
      predictedDamage,
      absDelta: Math.abs(predictedDamage - target),
    });
  }

  return { status: engineOut.status, matches, stats: engineOut.stats };
}

export { runReverseSearch } from './solver';
export {
  buildGroupedBuffVariables,
  getAtomStackField,
  linkedBuffAtomKeys,
  resolveLinkedAtomLocks,
} from './variables';
export type {
  ReverseBuffAssignment,
  ReverseBuffAtom,
  ReverseBuffChoice,
  ReverseBuffLock,
  ReverseBuffVariable,
  ReverseScenarioInput,
  ReverseSearchMatch,
  ReverseSearchProgress,
} from './variables';
