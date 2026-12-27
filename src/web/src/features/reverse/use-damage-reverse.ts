import {
  SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS,
  calculatorAbsorbedElementSpec,
  calculatorApplicableHitInputs,
  calculatorHitElement,
  calculatorMainPageEventFields,
  calculatorPartyInfusionOptions,
  calculatorPersonalInfusion,
  calculatorSelectableRadiance,
  createDefaultEnemy,
  readCalculatorRadiance,
  reconcileCalculatorHitState,
  writeCalculatorRadiance,
  type ReverseCritFilter,
  type ReverseDamageGroupFilter,
  type ReverseLockedHit,
  type ReverseOrdinaryReaction,
  type ReverseSearchEstimate,
  type ReverseSearchProgress,
  type SingleContributorReaction,
} from '@leyline/engine';
import { computed, reactive, ref, shallowRef, watch, type ComputedRef, type Ref, type ShallowRef } from 'vue';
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
import type { AccountCharacter } from '../../entities/account/model/account';
import { equipmentConfigurationLabel } from '../../entities/account/model/loadouts';
import { buildRollBasis } from '../../entities/account/model/artifacts';
import { teamArtifactEntries } from '../../entities/account/model/team-members';
import {
  buffDisplayName,
  buffOriginTone,
  calculatorHitChoices,
  defaultTransformativeElement,
  emptyDamageRequest,
  isBuffCardLocked,
  stellarStages,
  type CalculatorHitChoice,
} from '../../entities/combat';
import { collectTeamReverseBuffCards, estimateReverseSearchSpace } from './reverse-damage';
import type {
  ReverseBuffConstraint,
  ReverseDamageInput,
  ReverseDamageOptions,
  ReverseDamageResult,
  ReverseWorkerRequest,
  ReverseWorkerResponse,
} from './types';
import { useAccountStore } from '../../entities/account/stores/account';
import { useAccountSessionGuard } from '../../entities/account/stores/account-lifecycle';
import { useCharacterLoadoutsStore } from '../../entities/account/stores/character-loadouts';
import { useCalculatorSessionStore } from '../../entities/project/stores/calculator-session';
import { useCalculatorSources, type CalculatorPicker } from '../../entities/project/ui/use-calculator-sources';
import { unwrapReactivePlain } from '../../shared/lib/clone-reactive';
import { createAnalysisWorkerSession } from '../../entities/project/analysis/use-analysis-worker';

const ALL_ORDINARY_REACTIONS: readonly ReverseOrdinaryReaction[] = ['none', 'vaporize', 'melt', 'aggravate', 'spread'];
const ELEMENT_ORDER: readonly Element[] = ['pyro', 'hydro', 'anemo', 'electro', 'dendro', 'cryo', 'geo', 'physical'];

interface ReverseFilterState {
  targetDamageInput: string | number;
  critFilter: ReverseCritFilter;
  damageGroups: ReverseDamageGroupFilter[];
  includeStandaloneReactions: boolean;
  reactions: ReverseOrdinaryReaction[];
  elements: Element[];
  partyInfusion: 'any' | 'none' | PartyInfusionElement;
  personalInfusion: 'any' | 'true' | 'false';
  absorbedElement: 'any' | 'none' | Element;
  buffConstraints: Record<string, ReverseBuffConstraint>;
  enableBinarySearchStacks: boolean;
}

function createInitialFilters(): ReverseFilterState {
  return {
    targetDamageInput: '',
    critFilter: 'any',
    damageGroups: [],
    includeStandaloneReactions: true,
    reactions: [],
    elements: [],
    partyInfusion: 'any',
    personalInfusion: 'any',
    absorbedElement: 'any',
    buffConstraints: {},
    enableBinarySearchStacks: true,
  };
}

function parseTargetDamageInput(raw: string | number): number {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : NaN;
  const trimmed = String(raw ?? '').replace(/,/g, '').trim();
  if (!trimmed) return NaN;
  const value = Number(trimmed);
  return Number.isFinite(value) && value > 0 ? value : NaN;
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
    : hitChoices
      .filter(c => c.available && !c.teamRequirement)
      .map(c => findBuildHit(actor.build, c.ref))
      .filter((e): e is NonNullable<typeof e> => Boolean(e));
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
    : hitChoices
      .filter(c => c.available && !c.teamRequirement)
      .map(c => findBuildHit(actor.build, c.ref))
      .filter((e): e is NonNullable<typeof e> => Boolean(e));
  for (const binding of bindings) {
    for (const r of hitOrdinaryReactions(binding.hit, binding.hit.element)) allowed.add(r as ReverseOrdinaryReaction);
    if (binding.hit.element === 'physical' || binding.hit.elementBy) {
      for (const el of availableElements) {
        for (const r of hitOrdinaryReactions(binding.hit, el)) allowed.add(r as ReverseOrdinaryReaction);
      }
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
  const lockedOnIcons: {
    id: string;
    icon: ReturnType<typeof collectTeamReverseBuffCards>['cards'][number]['primary']['icon'];
    tone: ReturnType<typeof buffOriginTone>;
    label: string;
  }[] = [];
  for (const card of cards) {
    const constraint = constraints[card.key];
    if (constraint?.state === 'on' || (!constraint && isBuffCardLocked(card))) {
      lockedOn++;
      lockedOnIcons.push({
        id: card.key,
        icon: card.primary.icon,
        tone: buffOriginTone(card.primary),
        label: `${card.primary.source} ${buffDisplayName(card.primary)}`,
      });
    } else if (constraint?.state === 'off') lockedOff++;
    else if (card.relevant) unknown++;
  }
  return { lockedOn, lockedOff, unknown, lockedOnIcons };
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
    return hitChoices.value.find(c =>
      c.ref.hitId === locked.hitId && definitionKey(c.ref.definition) === definitionKey(locked.hitRef.definition),
    );
  });

  const lockedStandalone = computed<ProjectReaction | undefined>(() => {
    const locked = lockedHit.value;
    if (!locked || locked.kind !== 'reaction' || !actor.value) return undefined;
    const el = locked.element ?? (
      isTransformative(locked.family)
        ? defaultTransformativeElement(project.value?.candidate.actors ?? [], locked.family)
        : locked.family === 'stellar-swirl' ? 'anemo' : SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS[locked.family]
    );
    return {
      family: locked.family,
      element: el,
      triggerActorId: actor.value.id,
      coefficient: locked.coefficient,
      contributors: [{ actorId: actor.value.id, qualified: true, crit: 'noncritical' }],
    };
  });

  const selectedBinding = computed(() =>
    lockedHit.value?.kind === 'hit' ? findBuildHit(actor.value?.build, lockedHit.value.hitRef) : undefined,
  );
  const hitInputs = computed(() => calculatorApplicableHitInputs(selectedBinding.value, actor.value?.build));
  const extraEventFields = computed(() =>
    actor.value
      ? calculatorMainPageEventFields(selectedBinding.value, actor.value.id, actor.value.build?.constellation ?? 0)
      : [],
  );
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
  const lockedStellarStage = computed(() =>
    stellarStages.find(s =>
      s.element === lockedStandalone.value?.element && stellarSwirlCoefficients[s.id] === lockedStandalone.value.coefficient,
    ),
  );

  function selectLockedHit(choice: CalculatorHitChoice) {
    if (!choice.available || !project.value || !actorId.value) return;
    picker.value = undefined;
    lockedHit.value = { kind: 'hit', hitRef: choice.ref, hitId: choice.ref.hitId };
    const draft = { ...emptyDamageRequest(), hit: unwrapReactivePlain(choice.ref) };
    lockedHitDamage.value = reconcileCalculatorHitState(project.value, actorId.value, draft, 0).damage;
  }

  async function selectLockedReaction(family: SingleContributorReaction) {
    if (!document.value || !actorId.value) return;
    picker.value = undefined;
    const el = isTransformative(family)
      ? defaultTransformativeElement(document.value.project.candidate.actors, family)
      : family === 'stellar-swirl' ? 'anemo' : SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS[family];
    if (!document.value.project.reactionRules) {
      try {
        const rules = await getReactionCalculationBundle();
        document.value = { ...document.value, project: { ...document.value.project, reactionRules: rules } };
      } catch { /* ignore */ }
    }
    lockedHit.value = {
      kind: 'reaction',
      family,
      element: el,
      ...(family === 'stellar-swirl' ? { coefficient: stellarSwirlCoefficients.initialAnemo } : {}),
    };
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
    if (lockedHit.value?.kind === 'reaction') {
      lockedHit.value = { ...lockedHit.value, element: el as ProjectReaction['element'] };
    }
  }

  function setLockedStellarStage(stageId: string) {
    if (lockedHit.value?.kind !== 'reaction' || lockedHit.value.family !== 'stellar-swirl') return;
    const stage = stellarStages.find(e => e.id === stageId);
    if (stage) {
      lockedHit.value = { ...lockedHit.value, element: stage.element, coefficient: stellarSwirlCoefficients[stage.id] };
    }
  }

  return {
    lockedHit,
    lockedHitChoice,
    lockedStandalone,
    lockedHitDamage,
    selectedBinding,
    hitInputs,
    extraEventFields,
    selectableRadianceSpec,
    lockedRadianceMode,
    lockedStellarStage,
    selectLockedHit,
    selectLockedReaction,
    clearLockedHit,
    setLockedInput,
    setLockedExtraEventField,
    setLockedReactionElement,
    setLockedStellarStage,
  };
}

/** Manage reverse-damage state, shared calculator sources, constraints, live estimation, and streaming Worker. */
export function useDamageReverse(accountId?: string) {
  const account = useAccountStore();
  const loadouts = useCharacterLoadoutsStore();
  const calculatorSession = useCalculatorSessionStore();
  const ownerAccountId = accountId || account.account.id;
  const isCurrentSession = useAccountSessionGuard(ownerAccountId);

  const document = shallowRef<DamageCalculatorDocument>();
  const picker = ref<CalculatorPicker>();
  const error = ref('');
  const hitTime = ref(0);
  const lastTargetDamage = ref(0);
  const enemy = ref<Enemy>(createDefaultEnemy(100));
  const filters = reactive<ReverseFilterState>(createInitialFilters());
  let sourceRead = 0;

  const worker = createAnalysisWorkerSession<
    ReverseWorkerRequest,
    ReverseDamageResult,
    ReverseSearchProgress,
    ReverseWorkerResponse
  >({
    onProgress: (event, emit) => {
      if (event.kind !== 'reverse-progress') return false;
      emit(event.progress);
      return true;
    },
    extractResult: event => (event.kind === 'reverse-result'
      ? { matched: true, result: event.result, error: event.error }
      : { matched: false }),
    workerErrorMessage: '伤害反推进程未完成，请重试。',
    missingResultMessage: '伤害反推未返回结果。',
  });

  const project = computed(() => document.value?.project);
  const actorId = computed(() => document.value?.actorId ?? '');
  const actor = computed(() =>
    document.value?.project.candidate.actors.find(entry => entry.id === document.value!.actorId),
  );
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
    filters.damageGroups = [];
    locked.clearLockedHit();
    filters.reactions = [];
    filters.elements = [];
    filters.partyInfusion = 'any';
    filters.personalInfusion = 'any';
    filters.absorbedElement = 'any';
    filters.buffConstraints = {};
    worker.resetSession();
  }

  function installDocument(next: DamageCalculatorDocument) {
    const clonedProject = unwrapReactivePlain(next.project);
    clonedProject.timeline = [];
    clonedProject.buffs = [];
    clonedProject.effectRevisions = undefined;
    document.value = {
      kind: 'damage-calculator',
      ...(next.team ? { team: { ...next.team } } : {}),
      project: clonedProject,
      actorId: next.actorId,
    };
    enemy.value = clonedProject.enemy ? unwrapReactivePlain(clonedProject.enemy) : createDefaultEnemy(100);
    error.value = '';
    resetCharacterConstraints();
  }

  function clearSourceDocument() {
    document.value = undefined;
    enemy.value = createDefaultEnemy(100);
    error.value = '';
    resetCharacterConstraints();
  }

  const sources = useCalculatorSources({
    stores: { account, loadouts },
    draft: { document, damage: locked.lockedHitDamage, hitTime },
    feedback: { error, picker },
    target: { actor, hitOwner: actor, queryCharacter, selectedLabel: computed(() => '') },
    persistence: {
      requestLeave: action => { void action(); },
      bumpSourceRead: () => ++sourceRead,
      getSourceRead: () => sourceRead,
    },
    actions: {
      prepareDocument: () => document.value,
      install: next => installDocument(next),
      clearCalculation: () => {
        sources.clearPendingTeam();
        clearSourceDocument();
      },
      calculate: async () => { worker.resetSession(); },
      showError: cause => { error.value = cause instanceof Error ? cause.message : '操作失败。'; },
    },
  });

  const liveCalculatorSnapshot = computed(() =>
    isCurrentSession() ? calculatorSession.snapshotFor(ownerAccountId) : undefined,
  );
  watch(isCurrentSession, active => {
    if (!active) worker.dispose();
  }, { flush: 'sync' });
  const artifactEntries = computed(() => teamArtifactEntries(actor.value?.build, account.account));
  const basis = computed(() => buildRollBasis(actor.value?.build));
  const configurationName = computed(() => {
    const build = actor.value?.build;
    return build && equipmentConfigurationLabel(
      artifactEntries.value.flatMap(e => e.item ?? []),
      sources.effectiveStats(build.character.identity.name),
      build.sets,
      basis.value,
      build.weapon?.name ?? '未配武器',
    );
  });

  const availableInfusionOptions = computed(() =>
    computeAvailableInfusionOptions(project.value, actor.value, locked.selectedBinding.value, hitChoices.value),
  );
  const availableElements = computed(() =>
    computeAvailableElements(
      actor.value,
      hitChoices.value,
      availableInfusionOptions.value,
      filters.includeStandaloneReactions,
    ),
  );
  const availableReactions = computed(() =>
    computeAvailableReactions(actor.value, locked.selectedBinding.value, hitChoices.value, availableElements.value),
  );

  const buffCardsBundle = computed(() => (project.value && actorId.value
    ? collectTeamReverseBuffCards(
        project.value,
        actorId.value,
        locked.lockedHit.value,
        locked.lockedHit.value?.kind === 'hit' ? locked.lockedHitDamage.value : undefined,
      )
    : { groups: [], cards: [], choices: [], actorNames: new Map<string, string>() }));
  const buffSummary = computed(() =>
    summarizeReverseBuffConstraints(buffCardsBundle.value.cards, filters.buffConstraints),
  );
  const targetDamageNumber = computed(() => parseTargetDamageInput(filters.targetDamageInput));

  const buildInput = (targetDamage: number, baseProject: Project): ReverseDamageInput => {
    const lockedHitPayload: ReverseLockedHit | undefined = locked.lockedHit.value?.kind === 'hit'
      ? { ...locked.lockedHit.value, damage: locked.lockedHitDamage.value }
      : locked.lockedHit.value;
    const options: ReverseDamageOptions = {
      targetDamage,
      critFilter: filters.critFilter,
      includeStandaloneReactions: filters.includeStandaloneReactions,
      ...(filters.damageGroups.length ? { damageGroups: [...filters.damageGroups] } : {}),
      ...(filters.reactions.length ? { reactions: [...filters.reactions] } : {}),
      ...(filters.elements.length ? { elements: [...filters.elements] } : {}),
      buffConstraints: filters.buffConstraints,
      enableBinarySearchStacks: filters.enableBinarySearchStacks,
    };
    return {
      project: baseProject,
      actorId: actorId.value,
      ...(document.value?.team ? { team: { id: document.value.team.id, name: document.value.team.name } } : {}),
      options,
      ...(lockedHitPayload ? { lockedHit: lockedHitPayload } : {}),
      infusion: {
        party: filters.partyInfusion,
        personal: filters.personalInfusion,
        absorbed: filters.absorbedElement,
      },
      maxResults: 6,
      maxEvaluations: 25_000,
    };
  };

  const searchEstimate = computed<ReverseSearchEstimate>(() => (project.value && actorId.value
    ? estimateReverseSearchSpace(buildInput(0, project.value), buffCardsBundle.value.cards)
    : { candidateHits: 0, scenarioCount: 0, unknownBuffCount: 0, lockedOnCount: 0, lockedOffCount: 0, estimatedCombinations: 0 }));

  const canStart = computed(() => Boolean(
    project.value && actor.value?.build && Number.isFinite(targetDamageNumber.value) && targetDamageNumber.value > 0 && !worker.running.value,
  ));
  const activeHighlightElement = computed<Element | null>(() => {
    if (locked.lockedStandalone.value) return locked.lockedStandalone.value.element as Element;
    if (locked.selectedBinding.value && project.value && actor.value) {
      return calculatorHitElement(project.value, locked.lockedHitDamage.value, locked.selectedBinding.value, actor.value.id, 0) as Element;
    }
    return filters.elements.length === 1 ? filters.elements[0] : null;
  });

  async function startReverse() {
    if (!document.value || !actorId.value || !Number.isFinite(targetDamageNumber.value)) return;
    error.value = '';
    const baseProject = unwrapReactivePlain(document.value.project);
    baseProject.enemy = unwrapReactivePlain(enemy.value);
    if (!baseProject.reactionRules && (filters.includeStandaloneReactions || locked.lockedHit.value?.kind === 'reaction')) {
      try {
        baseProject.reactionRules = await getReactionCalculationBundle();
        document.value = { ...document.value, project: { ...document.value.project, reactionRules: baseProject.reactionRules } };
      } catch { /* ignore */ }
    }
    lastTargetDamage.value = targetDamageNumber.value;
    const taskId = worker.nextTask({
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
    void worker.dispatch(taskId, {
      taskId,
      kind: 'reverse',
      input: unwrapReactivePlain(buildInput(targetDamageNumber.value, baseProject)),
    });
  }

  return {
    account,
    project,
    actorId,
    actor,
    character,
    queryCharacter,
    configurationName,
    artifactEntries,
    basis,
    sources,
    picker,
    error,
    liveCalculatorSnapshot,
    hitChoices,
    filters,
    locked,
    enemy,
    lastTargetDamage,
    availableInfusionOptions,
    availableElements,
    availableReactions,
    buffCardsBundle,
    buffSummary,
    searchEstimate,
    activeHighlightElement,
    canStart,
    running: worker.running,
    progress: worker.progress,
    workerError: worker.error,
    result: worker.result,
    startReverse,
    cancelReverse: worker.cancel,
    clearResult: worker.resetSession,
    resetAll: () => {
      sourceRead++;
      sources.clearSourceState();
      Object.assign(filters, createInitialFilters());
      clearSourceDocument();
    },
    loadFromCalculator: () => {
      const snap = liveCalculatorSnapshot.value;
      if (snap) {
        sources.clearSourceState();
        installDocument(snap.document);
      }
    },
    applyBuffConstraints: (next: Record<string, ReverseBuffConstraint>) => {
      filters.buffConstraints = next;
      picker.value = undefined;
    },
    onEnemyChange: (nextEnemy: Enemy) => { enemy.value = nextEnemy; },
  };
}
