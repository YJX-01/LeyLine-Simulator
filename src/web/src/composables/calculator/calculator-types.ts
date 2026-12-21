import type { ComputedRef, Ref, ShallowRef, WritableComputedRef } from 'vue';
import type {
  AxisResponse,
  CharacterDefinition,
  DamageCalculatorDocument,
  DamageRequest,
  Enemy,
  Project,
  ProjectReaction,
  findBuildHit,
} from '@leyline/schema';
import type {
  CalculatorBuff,
  CalculatorFactField,
  CalculatorHitChoice,
} from '../../domain/calculator';
import type { useAccountStore } from '../../stores/account/account';
import type { useCharacterLoadoutsStore } from '../../stores/library/character-loadouts';
import type { BeforeDialogClose } from '../ui/use-workbench-dialog-close';
import type { CalculatorEvaluationHooks } from './use-calculator-evaluation';

export type CalculatorPicker = 'team' | 'character' | 'candidate' | 'damage' | 'buff' | 'list';

type ResolvedHitBinding = NonNullable<ReturnType<typeof findBuildHit>>;
type ResolvedSkill = ResolvedHitBinding['talent'];

export type CalculatorActor = Project['candidate']['actors'][number];
export type CalculatorEvaluationPoint = AxisResponse['result']['points'][number];

export interface CalculatorDraftState {
  document: ShallowRef<DamageCalculatorDocument | undefined>;
  damage: Ref<DamageRequest>;
  enemy: Ref<Enemy>;
  hitTime: Ref<number>;
}

export interface CalculatorFeedbackState {
  error: Ref<string>;
  unreadDocument: Ref<string>;
  picker: Ref<CalculatorPicker | undefined>;
}

export interface CalculatorHitBindingState {
  actor: ComputedRef<CalculatorActor | undefined>;
  hitOwner: ComputedRef<CalculatorActor | undefined>;
  skill: ComputedRef<ResolvedSkill | undefined>;
  selectedHit: ComputedRef<ResolvedHitBinding['hit'] | undefined>;
  hitInputs: ComputedRef<NonNullable<NonNullable<ResolvedSkill>['inputs']>>;
  selectedChoice: ComputedRef<CalculatorHitChoice | undefined>;
}

export interface CalculatorHitModifiersState {
  standalone: ComputedRef<ProjectReaction | undefined>;
  editableStandaloneCrit: ComputedRef<boolean>;
  selectedLabel: ComputedRef<string>;
  buffs: ComputedRef<CalculatorBuff[]>;
  factFields: ComputedRef<(CalculatorFactField & { label: string })[]>;
}

export interface CalculatorReactionState {
  reactionType: WritableComputedRef<string>;
  reactionChoices: ComputedRef<readonly string[]>;
}

export interface CalculatorActionsSelection {
  binding: CalculatorHitBindingState;
  modifiers: CalculatorHitModifiersState;
  reaction: CalculatorReactionState;
}

export interface CalculatorActionsEvaluation {
  working: Ref<boolean>;
  result: ComputedRef<AxisResponse['result'] | undefined>;
  point: ComputedRef<CalculatorEvaluationPoint | undefined>;
  disposeWorker: () => void;
  invalidate: (options?: { preserveResults?: boolean }) => void;
  evaluate: (next: DamageCalculatorDocument, hooks: CalculatorEvaluationHooks) => Promise<void>;
}

export interface CalculatorActionsPersistenceHooks {
  documentSignature: ComputedRef<string>;
  signature: () => string;
  requestLeave: BeforeDialogClose;
  markReset: (saved?: boolean) => void;
  markSaved: (saved: boolean) => void;
}

export interface CalculatorActionsSourceHooks {
  clearActorLink: () => void;
  clearPendingTeam: () => void;
  clearSourceState: () => void;
}

export interface UseCalculatorActionsOptions {
  draft: CalculatorDraftState;
  feedback: CalculatorFeedbackState;
  selection: CalculatorActionsSelection;
  evaluation: CalculatorActionsEvaluation;
  persistence: CalculatorActionsPersistenceHooks;
  sources: CalculatorActionsSourceHooks;
}

export interface CalculatorPersistenceUi {
  accountId: ComputedRef<string>;
  error: Ref<string>;
  closePicker: () => void;
}

export interface CalculatorPersistenceMetadata {
  roleName: ComputedRef<string | undefined>;
  selectedLabel: ComputedRef<string>;
  standalone: ComputedRef<ProjectReaction | undefined>;
}

export interface CalculatorPersistenceResults {
  result: ComputedRef<AxisResponse['result'] | undefined>;
  criticalPoint: ComputedRef<CalculatorEvaluationPoint | undefined>;
  expectedPoint: ComputedRef<CalculatorEvaluationPoint | undefined>;
}

export interface CalculatorPersistenceActions {
  prepareDocument: () => DamageCalculatorDocument | undefined;
  install: (next: DamageCalculatorDocument, saved?: boolean) => void;
  calculate: () => Promise<void>;
  waitForCalculation: () => Promise<void>;
  isCalculating: () => boolean;
  showError: (cause: unknown) => void;
}

export interface UseCalculatorPersistenceOptions {
  draft: CalculatorDraftState;
  ui: CalculatorPersistenceUi;
  metadata: CalculatorPersistenceMetadata;
  results: CalculatorPersistenceResults;
  actions: CalculatorPersistenceActions;
}

export interface CalculatorSourcesStores {
  account: ReturnType<typeof useAccountStore>;
  loadouts: ReturnType<typeof useCharacterLoadoutsStore>;
}

export interface CalculatorSourcesTarget {
  actor: ComputedRef<CalculatorActor | undefined>;
  hitOwner: ComputedRef<CalculatorActor | undefined>;
  queryCharacter: ComputedRef<CharacterDefinition | undefined>;
  selectedLabel: ComputedRef<string>;
}

export interface CalculatorSourcesPersistenceHooks {
  requestLeave: BeforeDialogClose;
  bumpSourceRead: () => number;
  getSourceRead: () => number;
}

export interface CalculatorSourcesActionHooks {
  prepareDocument: () => DamageCalculatorDocument | undefined;
  install: (next: DamageCalculatorDocument, saved?: boolean) => void;
  clearCalculation: () => void;
  calculate: () => Promise<void>;
  showError: (cause: unknown) => void;
}

export interface UseCalculatorSourcesOptions {
  stores: CalculatorSourcesStores;
  draft: Pick<CalculatorDraftState, 'document' | 'damage' | 'hitTime'>;
  feedback: Pick<CalculatorFeedbackState, 'error' | 'picker'>;
  target: CalculatorSourcesTarget;
  persistence: CalculatorSourcesPersistenceHooks;
  actions: CalculatorSourcesActionHooks;
}

export interface CalculatorHitConditionsSelection {
  hitOwner: ComputedRef<CalculatorActor | undefined>;
  selectedBinding: ComputedRef<ReturnType<typeof findBuildHit>>;
  selectedHit: ComputedRef<ResolvedHitBinding['hit'] | undefined>;
  selectedChoice: ComputedRef<CalculatorHitChoice | undefined>;
  hitInputs: ComputedRef<NonNullable<NonNullable<ResolvedSkill>['inputs']>>;
  standalone: ComputedRef<ProjectReaction | undefined>;
}

export interface UseCalculatorHitConditionsOptions {
  draft: Pick<CalculatorDraftState, 'document' | 'damage' | 'hitTime'>;
  selection: CalculatorHitConditionsSelection;
  onCalculate: () => void;
}
