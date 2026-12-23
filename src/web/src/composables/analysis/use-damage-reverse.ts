import { computed, getCurrentInstance, getCurrentScope, onBeforeUnmount, onScopeDispose, ref, shallowRef, toRaw, type ComputedRef, type Ref, type ShallowRef } from 'vue';
import { getReactionCalculationBundle, stellarSwirlCoefficients } from '@leyline/game-data';
import {
  createTalentRankReader,
  definitionKey,
  findBuildHit,
  isTransformative,
  putHitFact,
  talentInputMaximum,
  type DamageCalculatorDocument,
  type DamageRequest,
  type Element,
  type Enemy,
  type PartyInfusionElement,
  type Project,
  type ProjectReaction,
} from '@leyline/schema';
import { hitOrdinaryReactions } from '@leyline/schema/hit-bindings';
import type { AccountCharacter } from '../../domain/account/account';
import { equipmentConfigurationLabel } from '../../domain/account/character-loadout-name';
import { buildRollBasis } from '../../domain/account/effective-roll-basis';
import { teamArtifactEntries } from '../../domain/account/team-members';
import {
  buffDisplayName,
  buffOriginTone,
  calculatorAbsorbedElementSpec,
  calculatorApplicableHitInputs,
  calculatorHitChoices,
  calculatorHitElement,
  calculatorMainPageEventFields,
  calculatorPartyInfusionOptions,
  calculatorPersonalInfusion,
  calculatorSelectableRadiance,
  defaultTransformativeElement,
  emptyDamageRequest,
  isBuffCardLocked,
  readCalculatorRadiance,
  reconcileCalculatorHitState,
  stellarStages,
  writeCalculatorRadiance,
  type CalculatorHitChoice,
} from '../../domain/calculator';
import { collectTeamReverseBuffCards, estimateReverseSearchSpace } from '../../domain/analysis/reverse-damage';
import type {
  ReverseBuffConstraint,
  ReverseCritFilter,
  ReverseDamageGroupFilter,
  ReverseDamageInput,
  ReverseDamageOptions,
  ReverseDamageProgress,
  ReverseDamageResult,
  ReverseLockedHit,
  ReverseOrdinaryReaction,
  ReverseSearchEstimate,
} from '../../domain/analysis/types';
import type { AnalysisWorkerRequest, AnalysisWorkerResponse } from '../../domain/analysis/worker-protocol';
import { defaultEnemy, singleContributorLunarElements, type SingleContributorReaction } from '../../domain/workbench/project-mutations';
import { useAccountStore } from '../../stores/account/account';
import { useCalculatorSessionStore } from '../../stores/workspace/calculator-session';
import { useCharacterLoadoutsStore } from '../../stores/library/character-loadouts';
import type { CalculatorPicker } from '../calculator/use-calculator-actions';
import { useCalculatorSources } from '../calculator/use-calculator-sources';

const ALL_ORDINARY_REACTIONS: readonly ReverseOrdinaryReaction[] = ['none', 'vaporize', 'melt', 'aggravate', 'spread'];
const ELEMENT_ORDER: readonly Element[] = ['pyro', 'hydro', 'anemo', 'electro', 'dendro', 'cryo', 'geo', 'physical'];

function clonePlain<T>(value: T): T {
  const raw = toRaw(value);
  if (raw === null || typeof raw !== 'object') return raw;
  if (Array.isArray(raw)) return raw.map(item => clonePlain(item)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(raw as Record<string, unknown>)) {
    const v = (raw as Record<string, unknown>)[key];
    if (v !== undefined) out[key] = clonePlain(v);
  }
  return out as T;
}

function parseTargetDamageInput(raw: string | number): number {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : NaN;
  const trimmed = String(raw ?? '').replace(/,/g, '').trim();
  if (!trimmed) return NaN;
  const n = Number(trimmed);
  return Number.isFinite(n) && n > 0 ? n : NaN;
}

function computeAvailableInfusionOptions(
  project: Project | undefined,
  actor: Project['candidate']['actors'][number] | undefined,
  selectedBinding: ReturnType<typeof findBuildHit>,
  hitChoices: readonly CalculatorHitChoice[],
) {
  if (!project || !actor?.build) {
    return {
      party: [] as [PartyInfusionElement, string[]][],
      personal: undefined as ReturnType<typeof calculatorPersonalInfusion>,
      absorbed: undefined as ReturnType<typeof calculatorAbsorbedElementSpec>,
    };
  }
  const bindings = selectedBinding
    ? [selectedBinding]
    : hitChoices.filter(c => c.available && !c.teamRequirement).map(c => findBuildHit(actor.build, c.ref)).filter((e): e is NonNullable<typeof e> => Boolean(e));
  const partyMap = new Map<PartyInfusionElement, string[]>();
  let personal: ReturnType<typeof calculatorPersonalInfusion>;
  let absorbed: ReturnType<typeof calculatorAbsorbedElementSpec>;
  for (const binding of bindings) {
    for (const [el, srcs] of calculatorPartyInfusionOptions(project, emptyDamageRequest(), binding, actor.id, 0)) {
      if (!partyMap.has(el)) partyMap.set(el, srcs);
    }
    if (!personal) {
      const spec = calculatorPersonalInfusion(binding, actor.build.constellation, actor.id);
      if (spec && !spec.defaultValue) personal = spec;
    }
    if (!absorbed) absorbed = calculatorAbsorbedElementSpec(binding, project.candidate.actors, actor.id);
  }
  return { party: [...partyMap.entries()], personal, absorbed };
}

function computeAvailableElements(
  actor: Project['candidate']['actors'][number] | undefined,
  hitChoices: readonly CalculatorHitChoice[],
  infusions: ReturnType<typeof computeAvailableInfusionOptions>,
  includeStandalone: boolean,
): Element[] {
  if (!actor?.build) return [];
  const present = new Set<Element>();
  for (const c of hitChoices) if (c.available && c.element) present.add(c.element as Element);
  for (const [el] of infusions.party) present.add(el);
  if (infusions.personal) present.add(infusions.personal.element as Element);
  for (const el of infusions.absorbed?.options ?? []) present.add(el);
  if (includeStandalone) for (const el of ELEMENT_ORDER) present.add(el);
  return ELEMENT_ORDER.filter(el => present.has(el));
}

function computeAvailableReactions(
  actor: Project['candidate']['actors'][number] | undefined,
  selectedBinding: ReturnType<typeof findBuildHit>,
  hitChoices: readonly CalculatorHitChoice[],
  availableElements: readonly Element[],
): ReverseOrdinaryReaction[] {
  if (!actor?.build) return ['none'];
  const allowed = new Set<ReverseOrdinaryReaction>(['none']);
  const bindings = selectedBinding
    ? [selectedBinding]
    : hitChoices.filter(c => c.available && !c.teamRequirement).map(c => findBuildHit(actor.build, c.ref)).filter((e): e is NonNullable<typeof e> => Boolean(e));
  for (const b of bindings) {
    for (const r of hitOrdinaryReactions(b.hit, b.hit.element)) allowed.add(r as ReverseOrdinaryReaction);
    if (b.hit.element === 'physical' || b.hit.elementBy) {
      for (const el of availableElements) for (const r of hitOrdinaryReactions(b.hit, el)) allowed.add(r as ReverseOrdinaryReaction);
    }
  }
  return ALL_ORDINARY_REACTIONS.filter(r => allowed.has(r));
}

function summarizeReverseBuffConstraints(
  cards: ReturnType<typeof collectTeamReverseBuffCards>['cards'],
  constraints: Readonly<Record<string, ReverseBuffConstraint>>,
) {
  let lockedOn = 0;
  let lockedOff = 0;
  let unknown = 0;
  const lockedOnIcons: { id: string; icon: ReturnType<typeof collectTeamReverseBuffCards>['cards'][number]['primary']['icon']; tone: ReturnType<typeof buffOriginTone>; label: string }[] = [];
  for (const card of cards) {
    const c = constraints[card.key];
    if (c?.state === 'on' || (!c && isBuffCardLocked(card))) {
      lockedOn++;
      lockedOnIcons.push({ id: card.key, icon: card.primary.icon, tone: buffOriginTone(card.primary), label: `${card.primary.source} ${buffDisplayName(card.primary)}` });
    } else if (c?.state === 'off') lockedOff++;
    else if (card.relevant) unknown++;
  }
  return { lockedOn, lockedOff, unknown, lockedOnIcons };
}

function createReverseWorkerRunner() {
  const running = ref(false);
  const progress = shallowRef<ReverseDamageProgress | null>(null);
  const workerError = ref('');
  const result = shallowRef<ReverseDamageResult | null>(null);
  let activeWorker: Worker | undefined;
  let activeTaskId = 0;

  function terminateWorker() {
    activeWorker?.terminate();
    activeWorker = undefined;
    running.value = false;
  }

  function cancelReverse() {
    activeTaskId++;
    terminateWorker();
    progress.value = null;
  }

  function clearResult() {
    activeTaskId++;
    terminateWorker();
    progress.value = null;
    workerError.value = '';
    result.value = null;
  }

  function run(payloadInput: ReverseDamageInput) {
    const taskId = ++activeTaskId;
    if (running.value) terminateWorker();
    running.value = true;
    workerError.value = '';
    progress.value = { phase: 'preparing', hitsTotal: 0, hitsScanned: 0, hitsPruned: 0, stageDone: 0, stageTotal: 0, currentLabel: '正在整理候选分段与增益', evaluated: 0, pruned: 0, matchesFound: 0, ratio: 0 };

    const worker = activeWorker ?? (activeWorker = new Worker(new URL('../../workers/analysis.worker.ts', import.meta.url), { type: 'module' }));
    worker.onmessage = (event: MessageEvent<AnalysisWorkerResponse>) => {
      if (activeWorker !== worker || event.data.taskId !== activeTaskId) return;
      if (event.data.kind === 'reverse-progress') {
        progress.value = event.data.progress;
        return;
      }
      if (event.data.kind !== 'reverse-result') return;
      running.value = false;
      if (event.data.error || !event.data.result) {
        workerError.value = event.data.error ?? '伤害反推未返回结果。';
        result.value = null;
      } else {
        workerError.value = '';
        result.value = event.data.result;
      }
    };
    worker.onmessageerror = worker.onerror = () => {
      if (activeWorker !== worker || taskId !== activeTaskId) return;
      terminateWorker();
      progress.value = null;
      workerError.value = '伤害反推进程未完成，请重试。';
      result.value = null;
    };
    const request: AnalysisWorkerRequest = { taskId, kind: 'reverse', input: payloadInput };
    worker.postMessage(request);
  }

  if (getCurrentInstance()) onBeforeUnmount(cancelReverse);
  else if (getCurrentScope()) onScopeDispose(cancelReverse);

  return { running, progress, workerError, result, cancelReverse, clearResult, run };
}

function createLockedHitState(
  document: ShallowRef<DamageCalculatorDocument | undefined>,
  project: ComputedRef<Project | undefined>,
  actorId: ComputedRef<string>,
  actor: ComputedRef<Project['candidate']['actors'][number] | undefined>,
  hitChoices: ComputedRef<CalculatorHitChoice[]>,
  picker: Ref<CalculatorPicker | undefined>,
) {
  const lockedHit = shallowRef<ReverseLockedHit>();
  const lockedHitDamage = ref<DamageRequest>(emptyDamageRequest());

  const lockedHitChoice = computed(() => {
    const locked = lockedHit.value;
    if (!locked || locked.kind !== 'hit') return undefined;
    return hitChoices.value.find(c => c.ref.hitId === locked.hitId && definitionKey(c.ref.definition) === definitionKey(locked.hitRef.definition));
  });

  const lockedStandalone = computed<ProjectReaction | undefined>(() => {
    const locked = lockedHit.value;
    if (!locked || locked.kind !== 'reaction' || !actor.value) return undefined;
    const el = locked.element ?? (
      isTransformative(locked.family)
        ? defaultTransformativeElement(project.value?.candidate.actors ?? [], locked.family)
        : locked.family === 'stellar-swirl' ? 'anemo' : singleContributorLunarElements[locked.family]
    );
    return { family: locked.family, element: el, triggerActorId: actor.value.id, coefficient: locked.coefficient, contributors: [{ actorId: actor.value.id, qualified: true, crit: 'noncritical' }] };
  });

  const selectedBinding = computed(() => (lockedHit.value?.kind === 'hit' ? findBuildHit(actor.value?.build, lockedHit.value.hitRef) : undefined));
  const hitInputs = computed(() => calculatorApplicableHitInputs(selectedBinding.value, actor.value?.build));
  const extraEventFields = computed(() => (actor.value ? calculatorMainPageEventFields(selectedBinding.value, actor.value.id, actor.value.build?.constellation ?? 0) : []));
  const selectableRadianceSpec = computed(() => calculatorSelectableRadiance(selectedBinding.value, actor.value?.build));
  const lockedRadianceMode = computed({
    get: () => {
      const spec = selectableRadianceSpec.value;
      if (!spec || !actor.value) return '';
      const cur = readCalculatorRadiance(lockedHitDamage.value, actor.value.id);
      return cur && spec.validOptions.includes(cur) ? cur : spec.defaultValue;
    },
    set: (value: string) => { if (actor.value) writeCalculatorRadiance(lockedHitDamage.value, actor.value.id, value); },
  });
  const lockedStellarStage = computed(() => stellarStages.find(s => s.element === lockedStandalone.value?.element && stellarSwirlCoefficients[s.id] === lockedStandalone.value.coefficient));

  function selectLockedHit(choice: CalculatorHitChoice) {
    if (!choice.available || !project.value || !actorId.value) return;
    picker.value = undefined;
    lockedHit.value = { kind: 'hit', hitRef: choice.ref, hitId: choice.ref.hitId };
    const draft = { ...emptyDamageRequest(), hit: clonePlain(choice.ref) };
    lockedHitDamage.value = reconcileCalculatorHitState(project.value, actorId.value, draft, 0).damage;
  }

  async function selectLockedReaction(family: SingleContributorReaction) {
    if (!document.value || !actorId.value) return;
    picker.value = undefined;
    const el = isTransformative(family)
      ? defaultTransformativeElement(document.value.project.candidate.actors, family)
      : family === 'stellar-swirl' ? 'anemo' : singleContributorLunarElements[family];
    if (!document.value.project.reactionRules) {
      try {
        const rules = await getReactionCalculationBundle();
        document.value = { ...document.value, project: { ...document.value.project, reactionRules: rules } };
      } catch { /* ignore */ }
    }
    lockedHit.value = { kind: 'reaction', family, element: el, ...(family === 'stellar-swirl' ? { coefficient: stellarSwirlCoefficients.initialAnemo } : {}) };
    lockedHitDamage.value = emptyDamageRequest();
  }

  function clearLockedHit() {
    lockedHit.value = undefined;
    lockedHitDamage.value = emptyDamageRequest();
  }

  function setLockedInput(id: string, rawValue: number) {
    const inp = hitInputs.value.find(c => c.id === id);
    if (!inp || !Number.isFinite(rawValue)) return;
    const max = talentInputMaximum(inp, actor.value?.build?.constellation ?? 0);
    let value = Math.max(inp.min, Math.min(max, rawValue));
    if (inp.integer) value = Math.round(value);
    putHitFact(lockedHitDamage.value.facts ??= [], { kind: 'event' }, id, { ...inp.type, value });
  }

  function setLockedExtraEventField(id: string, rawValue: string | number) {
    const field = extraEventFields.value.find(c => c.key === id);
    if (!field) return;
    if (field.type.kind === 'enum') {
      putHitFact(lockedHitDamage.value.facts ??= [], { kind: 'event' }, id, { kind: 'enum', value: String(rawValue) });
    } else if (field.type.kind === 'quantity') {
      const n = Number(rawValue);
      if (!Number.isFinite(n)) return;
      let val = field.integer ? Math.round(n) : n;
      if (field.min !== undefined) val = Math.max(field.min, val);
      if (field.max !== undefined) val = Math.min(field.max, val);
      putHitFact(lockedHitDamage.value.facts ??= [], { kind: 'event' }, id, { ...field.type, value: val });
    }
  }

  function setLockedReactionElement(el: string) {
    if (lockedHit.value?.kind === 'reaction') lockedHit.value = { ...lockedHit.value, element: el as ProjectReaction['element'] };
  }

  function setLockedStellarStage(stageId: string) {
    if (lockedHit.value?.kind !== 'reaction' || lockedHit.value.family !== 'stellar-swirl') return;
    const stage = stellarStages.find(e => e.id === stageId);
    if (stage) lockedHit.value = { ...lockedHit.value, element: stage.element, coefficient: stellarSwirlCoefficients[stage.id] };
  }

  return {
    lockedHit, lockedHitChoice, lockedStandalone, lockedHitDamage, selectedBinding, hitInputs, extraEventFields,
    selectableRadianceSpec, lockedRadianceMode, lockedStellarStage,
    selectLockedHit, selectLockedReaction, clearLockedHit,
    setLockedInput, setLockedExtraEventField, setLockedReactionElement, setLockedStellarStage,
  };
}

/** Manage reverse-damage state, shared calculator sources, constraints, live estimation, and streaming Worker. */
export function useDamageReverse(accountId?: string) {
  const account = useAccountStore();
  const loadouts = useCharacterLoadoutsStore();
  const calculatorSession = useCalculatorSessionStore();
  const ownerAccountId = accountId || account.account.id;

  const document = shallowRef<DamageCalculatorDocument>();
  const picker = ref<CalculatorPicker>();
  const error = ref('');
  const hitTime = ref(0);
  let sourceRead = 0;

  const targetDamageInput = ref<string | number>('');
  const critFilter = ref<ReverseCritFilter>('any');
  const damageGroups = ref<ReverseDamageGroupFilter[]>([]);
  const includeStandaloneReactions = ref(true);
  const reactions = ref<ReverseOrdinaryReaction[]>([]);
  const elements = ref<Element[]>([]);
  const partyInfusion = ref<'any' | 'none' | PartyInfusionElement>('any');
  const personalInfusion = ref<'any' | 'true' | 'false'>('any');
  const absorbedElement = ref<'any' | 'none' | Element>('any');
  const buffConstraints = ref<Record<string, ReverseBuffConstraint>>({});
  const enableBinarySearchStacks = ref(true);
  const enemy = ref<Enemy>(defaultEnemy(100));

  const worker = createReverseWorkerRunner();

  const project = computed(() => document.value?.project);
  const actorId = computed(() => document.value?.actorId ?? '');
  const actor = computed(() => document.value?.project.candidate.actors.find(entry => entry.id === document.value!.actorId));
  const queryCharacter = computed(() => actor.value?.build?.character);
  const character = computed<AccountCharacter | undefined>(() => (actor.value?.build ? {
    id: actor.value.id,
    name: actor.value.build.character.identity.name,
    attack: 0,
    weapon: actor.value.build.weapon?.name ?? '',
    equipment: {},
    build: actor.value.build,
  } : undefined));

  const hitChoices = computed<CalculatorHitChoice[]>(() => {
    if (!queryCharacter.value || !project.value) return [];
    return calculatorHitChoices(
      queryCharacter.value,
      actor.value?.build,
      createTalentRankReader(project.value.candidate.actors),
      queryCharacter.value.metadata.calculator,
      project.value.candidate.actors,
      actor.value?.id,
    );
  });

  const locked = createLockedHitState(document, project, actorId, actor, hitChoices, picker);

  function resetCharacterConstraints() {
    damageGroups.value = [];
    locked.clearLockedHit();
    reactions.value = [];
    elements.value = [];
    partyInfusion.value = 'any';
    personalInfusion.value = 'any';
    absorbedElement.value = 'any';
    buffConstraints.value = {};
    worker.clearResult();
  }

  function installDocument(next: DamageCalculatorDocument) {
    const clonedProject = clonePlain(next.project);
    clonedProject.timeline = [];
    clonedProject.buffs = [];
    clonedProject.effectRevisions = undefined;
    document.value = {
      kind: 'damage-calculator',
      ...(next.team ? { team: { ...next.team } } : {}),
      project: clonedProject,
      actorId: next.actorId,
    };
    enemy.value = clonedProject.enemy ? clonePlain(clonedProject.enemy) : defaultEnemy(100);
    error.value = '';
    resetCharacterConstraints();
  }

  function clearSourceDocument() {
    document.value = undefined;
    enemy.value = defaultEnemy(100);
    error.value = '';
    resetCharacterConstraints();
  }

  const sources = useCalculatorSources({
    stores: { account, loadouts },
    draft: { document, damage: locked.lockedHitDamage, hitTime },
    feedback: { error, picker },
    target: { actor, hitOwner: actor, queryCharacter, selectedLabel: computed(() => '') },
    persistence: { requestLeave: action => { void action(); }, bumpSourceRead: () => ++sourceRead, getSourceRead: () => sourceRead },
    actions: {
      prepareDocument: () => document.value,
      install: next => installDocument(next),
      clearCalculation: () => {
        sources.clearPendingTeam();
        clearSourceDocument();
      },
      calculate: async () => { worker.clearResult(); },
      showError: cause => { error.value = cause instanceof Error ? cause.message : '操作失败。'; },
    },
  });

  const liveCalculatorSnapshot = computed(() => calculatorSession.snapshotFor(ownerAccountId));
  const entries = computed(() => teamArtifactEntries(actor.value?.build, account.account));
  const basis = computed(() => buildRollBasis(actor.value?.build));
  const configurationName = computed(() => {
    const build = actor.value?.build;
    return build && equipmentConfigurationLabel(entries.value.flatMap(e => e.item ?? []), sources.effectiveStats(build.character.identity.name), build.sets, basis.value, build.weapon?.name ?? '未配武器');
  });

  const availableInfusionOptions = computed(() => computeAvailableInfusionOptions(project.value, actor.value, locked.selectedBinding.value, hitChoices.value));
  const availableElements = computed(() => computeAvailableElements(actor.value, hitChoices.value, availableInfusionOptions.value, includeStandaloneReactions.value));
  const availableReactions = computed(() => computeAvailableReactions(actor.value, locked.selectedBinding.value, hitChoices.value, availableElements.value));

  const buffCardsBundle = computed(() => (project.value && actorId.value
    ? collectTeamReverseBuffCards(project.value, actorId.value, locked.lockedHit.value, locked.lockedHit.value?.kind === 'hit' ? locked.lockedHitDamage.value : undefined)
    : { groups: [], cards: [], choices: [], actorNames: new Map<string, string>() }));
  const buffSummary = computed(() => summarizeReverseBuffConstraints(buffCardsBundle.value.cards, buffConstraints.value));
  const targetDamageNumber = computed(() => parseTargetDamageInput(targetDamageInput.value));

  const buildInput = (targetDamage: number, baseProject: Project): ReverseDamageInput => {
    const lockedHitPayload: ReverseLockedHit | undefined = locked.lockedHit.value?.kind === 'hit'
      ? { ...locked.lockedHit.value, damage: locked.lockedHitDamage.value }
      : locked.lockedHit.value;
    const options: ReverseDamageOptions = {
      targetDamage,
      critFilter: critFilter.value,
      includeStandaloneReactions: includeStandaloneReactions.value,
      ...(damageGroups.value.length ? { damageGroups: [...damageGroups.value] } : {}),
      ...(reactions.value.length ? { reactions: [...reactions.value] } : {}),
      ...(elements.value.length ? { elements: [...elements.value] } : {}),
      buffConstraints: buffConstraints.value,
      enableBinarySearchStacks: enableBinarySearchStacks.value,
    };
    return {
      project: baseProject,
      actorId: actorId.value,
      ...(document.value?.team ? { team: { id: document.value.team.id, name: document.value.team.name } } : {}),
      options,
      ...(lockedHitPayload ? { lockedHit: lockedHitPayload } : {}),
      infusion: { party: partyInfusion.value, personal: personalInfusion.value, absorbed: absorbedElement.value },
      maxResults: 6,
      maxEvaluations: 25_000,
    };
  };

  const searchEstimate = computed<ReverseSearchEstimate>(() => (project.value && actorId.value
    ? estimateReverseSearchSpace(buildInput(0, project.value), buffCardsBundle.value.cards)
    : { candidateHits: 0, scenarioCount: 0, unknownBuffCount: 0, lockedOnCount: 0, lockedOffCount: 0, estimatedCombinations: 0 }));

  const canStart = computed(() => Boolean(project.value && actor.value?.build && Number.isFinite(targetDamageNumber.value) && targetDamageNumber.value > 0 && !worker.running.value));
  const activeHighlightElement = computed<Element | null>(() => {
    if (locked.lockedStandalone.value) return locked.lockedStandalone.value.element as Element;
    if (locked.selectedBinding.value && project.value && actor.value) return calculatorHitElement(project.value, locked.lockedHitDamage.value, locked.selectedBinding.value, actor.value.id, 0) as Element;
    return elements.value.length === 1 ? elements.value[0] : null;
  });

  async function startReverse() {
    if (!document.value || !actorId.value || !Number.isFinite(targetDamageNumber.value)) return;
    error.value = '';
    const baseProject = clonePlain(document.value.project);
    baseProject.enemy = clonePlain(enemy.value);
    if (!baseProject.reactionRules && (includeStandaloneReactions.value || locked.lockedHit.value?.kind === 'reaction')) {
      try {
        baseProject.reactionRules = await getReactionCalculationBundle();
        document.value = { ...document.value, project: { ...document.value.project, reactionRules: baseProject.reactionRules } };
      } catch { /* ignore */ }
    }
    worker.run(clonePlain(buildInput(targetDamageNumber.value, baseProject)));
  }

  return {
    account, document, project, actorId, actor, character, queryCharacter, configurationName, entries, basis,
    sources, picker, error, liveCalculatorSnapshot, hitChoices, targetDamageInput, targetDamageNumber,
    critFilter, damageGroups, includeStandaloneReactions,
    lockedHit: locked.lockedHit, lockedHitChoice: locked.lockedHitChoice, lockedStandalone: locked.lockedStandalone,
    lockedHitDamage: locked.lockedHitDamage, hitInputs: locked.hitInputs, extraEventFields: locked.extraEventFields,
    selectableRadianceSpec: locked.selectableRadianceSpec, lockedRadianceMode: locked.lockedRadianceMode, lockedStellarStage: locked.lockedStellarStage,
    reactions, elements, partyInfusion, personalInfusion, absorbedElement, buffConstraints, enableBinarySearchStacks, enemy,
    availableInfusionOptions, availableElements, availableReactions, buffCardsBundle, buffSummary,
    searchEstimate, activeHighlightElement, canStart,
    running: worker.running, progress: worker.progress, workerError: worker.workerError, result: worker.result,
    startReverse, cancelReverse: worker.cancelReverse, clearResult: worker.clearResult,
    resetAll: () => {
      sourceRead++;
      sources.clearSourceState();
      targetDamageInput.value = '';
      critFilter.value = 'any';
      includeStandaloneReactions.value = true;
      enableBinarySearchStacks.value = true;
      clearSourceDocument();
    },
    loadFromCalculator: () => {
      const snap = liveCalculatorSnapshot.value;
      if (snap) {
        sources.clearSourceState();
        installDocument(snap.document);
      }
    },
    selectLockedHit: locked.selectLockedHit, selectLockedReaction: locked.selectLockedReaction, clearLockedHit: locked.clearLockedHit,
    setLockedInput: locked.setLockedInput, setLockedExtraEventField: locked.setLockedExtraEventField,
    setLockedReactionElement: locked.setLockedReactionElement, setLockedStellarStage: locked.setLockedStellarStage,
    applyBuffConstraints: (next: Record<string, ReverseBuffConstraint>) => {
      buffConstraints.value = next;
      picker.value = undefined;
    },
    onEnemyChange: (nextEnemy: Enemy) => { enemy.value = nextEnemy; },
  };
}
