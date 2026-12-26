import {
  putHitFact,
  subjectFacts,
  type DamageRequest,
  type FactSubject,
  type Project,
  type TimelineBuff,
  type Value,
} from '@leyline/schema';
import {
  calculatorFactPreset,
  derivedTeamFactKeys,
  type NumericRelation,
} from '../../calculation/runtime/condition-presets';
import { createSingleHitScalarEvaluator, type SingleHitScalarEvaluator } from '../../calculation/project/project';
import { calculationEffectInstanceId } from '../../calculation/runtime/effects';
import {
  type ReverseBuffAssignment,
  type ReverseBuffAtom,
  type ReverseBuffChoice,
  type ReverseBuffLock,
  type ReverseScenarioInput,
  type ReverseSearchMatch,
  type ReverseSearchProgress,
  assignVar,
  buildGroupedBuffVariables,
  buildVarMap,
  collectMitmPicks,
  getAtomStackField,
  resolveLinkedAtomLocks,
  type ReverseBuffVariable,
} from './variables';

const DEFAULT_MAX_RESULTS = 6;
const DEFAULT_MAX_EVALUATIONS = 25_000;
const DEFAULT_MAX_TIME_MS = 10_000;
const ZERO_EPSILON = 1e-4;
const PRUNE_EPSILON = 0.05;
const PROGRESS_INTERVAL_MS = 60;
const PROTECTED_RESET_FACTS = new Set(['onField', 'shielded', 'hpRatio', 'targetHpRatio', 'targetsHit', 'targetsDamaged', 'nearbyEnemies']);

type ScenarioState = ReturnType<typeof prepareScenarioState>;
type EvaluatedScalar = ReturnType<typeof buildEvaluatedScenario>;

function cloneDamageFast(damage: DamageRequest): DamageRequest {
  return {
    ...damage,
    ...(damage.facts ? { facts: damage.facts.map(row => ({ subject: row.subject, values: { ...row.values } })) } : {}),
    ...(damage.effectApplications ? { effectApplications: damage.effectApplications.map(app => ({ ...app })) } : {}),
  };
}

function readDamageFact(damage: DamageRequest, key: string, ownerId: string, subject?: FactSubject): unknown {
  return subjectFacts(damage.facts, subject ?? { kind: 'actor' as const, id: ownerId })?.[key]?.value?.value;
}

function hpSatisfyValue(relation: NumericRelation, threshold: number): number {
  if (relation === 'lt') return Math.max(0, Number((threshold - 0.1).toFixed(2)));
  if (relation === 'lte' || relation === 'eq') return threshold;
  return Math.min(1, relation === 'gt' ? Math.max(threshold + 0.1, 1) : Math.max(threshold, 1));
}

function hpDisableValue(relation: NumericRelation, threshold: number): number {
  if (relation === 'lt' || relation === 'lte') return Math.min(1, Math.max(threshold + 0.1, 1));
  if (relation === 'gt' || relation === 'gte') return Math.max(0, Number((threshold - 0.1).toFixed(2)));
  return threshold === 1 ? 0.5 : 1;
}

function enableChoiceOnDraft(choice: ReverseBuffChoice, draft: DamageRequest, changes: Map<string, boolean>): void {
  const facts = draft.facts ??= [];
  if (choice.toggleKey) {
    putHitFact(facts, choice.toggleSubject ?? { kind: 'actor', id: choice.ownerId }, choice.toggleKey, { kind: 'boolean', value: true }, 'explicit');
  }
  for (const req of choice.requirements) {
    putHitFact(facts, req.subject ?? { kind: 'actor', id: choice.ownerId }, req.key, req.value, 'explicit');
  }
  for (const group of choice.anyRequirements ?? []) {
    const satisfied = group.some(branch => branch.every(req => readDamageFact(draft, req.key, choice.ownerId, req.subject) === req.value.value));
    if (!satisfied && group[0]) {
      for (const req of group[0]) putHitFact(facts, req.subject ?? { kind: 'actor', id: choice.ownerId }, req.key, req.value, 'explicit');
    }
  }
  if (choice.hp) {
    putHitFact(facts, choice.hp.subject ?? { kind: 'actor', id: choice.ownerId }, 'hpRatio', { kind: 'quantity', unit: 'scalar', value: hpSatisfyValue(choice.hp.relation, choice.hp.threshold) }, 'explicit');
  }
  if (choice.stacks) {
    const cur = readDamageFact(draft, choice.stacks.key, choice.ownerId, choice.stacks.subject);
    if (typeof cur !== 'number' || (!choice.stacks.allowZero && cur <= 0)) {
      putHitFact(facts, choice.stacks.subject ?? { kind: 'actor', id: choice.ownerId }, choice.stacks.key, { kind: 'quantity', unit: 'count', value: choice.stacks.defaultValue ?? choice.stacks.max }, 'explicit');
    }
  }
  changes.set(choice.id, true);
}

function disableChoiceOnDraft(choice: ReverseBuffChoice, draft: DamageRequest, changes: Map<string, boolean>): void {
  const facts = draft.facts ??= [];
  const resetFact = (key: string, subject: FactSubject | undefined, kind: 'boolean' | 'quantity' | 'enum') => {
    if (PROTECTED_RESET_FACTS.has(key) || (subject?.kind === 'team' && derivedTeamFactKeys.has(key))) return;
    const target = subject ?? { kind: 'actor' as const, id: choice.ownerId };
    if (kind === 'boolean') putHitFact(facts, target, key, { kind: 'boolean', value: false }, 'explicit');
    else if (kind === 'quantity') putHitFact(facts, target, key, { kind: 'quantity', unit: 'count', value: 0 }, 'explicit');
    else {
      const field = choice.fields.find(f => f.key === key);
      if (field?.type.kind === 'enum' && field.type.values.includes('none')) putHitFact(facts, target, key, { kind: 'enum', value: 'none' }, 'explicit');
    }
  };
  const resetReq = (req: ReverseBuffChoice['requirements'][number]) => {
    if (req.value.kind === 'boolean') resetFact(req.key, req.subject, 'boolean');
    else if (req.value.kind === 'quantity' && req.value.unit === 'count') resetFact(req.key, req.subject, 'quantity');
    else if (req.value.kind === 'enum') resetFact(req.key, req.subject, 'enum');
  };
  if (choice.toggleKey) resetFact(choice.toggleKey, choice.toggleSubject, 'boolean');
  for (const req of choice.requirements) resetReq(req);
  for (const group of choice.anyRequirements ?? []) for (const branch of group) for (const req of branch) resetReq(req);
  if (choice.stacks) resetFact(choice.stacks.key, choice.stacks.subject, 'quantity');
  if (choice.hp && !choice.explicit) {
    putHitFact(facts, choice.hp.subject ?? { kind: 'actor', id: choice.ownerId }, 'hpRatio', { kind: 'quantity', unit: 'scalar', value: hpDisableValue(choice.hp.relation, choice.hp.threshold) }, 'explicit');
  }
  changes.set(choice.id, false);
}

function applyAtomAssignment(
  atom: ReverseBuffAtom,
  mode: 'off' | 'on' | 'tier' | 'stack',
  draft: DamageRequest,
  changes: Map<string, boolean>,
  opts?: { tierId?: string; stackKey?: string; stackSubject?: FactSubject; stackUnit?: string; stackValue?: number; factOverrides?: Readonly<Record<string, Value>> },
): void {
  if (mode === 'off') {
    for (const item of atom.items) disableChoiceOnDraft(item, draft, changes);
    return;
  }
  const facts = draft.facts ??= [];
  const owner = { kind: 'actor' as const, id: atom.primary.ownerId };
  if (mode === 'tier' && atom.tiers?.length) {
    const tier = atom.tiers.find(e => e.id === opts?.tierId) ?? atom.tiers.find(e => e.id === atom.defaultTierId) ?? atom.tiers[atom.tiers.length - 1];
    const activeIds = new Set(tier.activeIds);
    const inactiveIds = new Set(tier.inactiveIds);
    for (const item of atom.items) if (inactiveIds.has(item.id)) disableChoiceOnDraft(item, draft, changes);
    for (const item of atom.items) if (activeIds.has(item.id)) enableChoiceOnDraft(item, draft, changes);
    for (const f of tier.facts) putHitFact(facts, f.subject ?? owner, f.key, f.value, 'explicit');
  } else {
    for (const item of atom.items) enableChoiceOnDraft(item, draft, changes);
  }
  if (mode === 'stack' && opts?.stackKey && opts.stackValue !== undefined) {
    putHitFact(
      facts,
      opts.stackSubject ?? owner,
      opts.stackKey,
      { kind: 'quantity', unit: (opts.stackUnit ?? 'count') as Extract<Value, { kind: 'quantity' }>['unit'], value: opts.stackValue },
      'explicit',
    );
  }
  if (opts?.factOverrides) {
    for (const [keySig, val] of Object.entries(opts.factOverrides)) {
      try {
        const parsed = JSON.parse(keySig) as [FactSubject | undefined, string];
        if (Array.isArray(parsed) && typeof parsed[1] === 'string') {
          putHitFact(facts, parsed[0] ?? owner, parsed[1], val, 'explicit');
        }
      } catch {
        // Ignore malformed fact override keys.
      }
    }
  }
}

function buildEvaluatedScenario(
  state: ScenarioState,
  assignments: ReadonlyMap<string, ReverseBuffAssignment>,
  evaluator: SingleHitScalarEvaluator,
): { value: number | null; project: Project; damage: DamageRequest } {
  const { scenario, allAtoms, allChoices, lockedOn, inherent, unknown, effectiveLocks } = state;
  const draft = cloneDamageFast(scenario.damage);
  const changes = new Map<string, boolean>();

  for (const atom of allAtoms) {
    const lock = effectiveLocks[atom.key];
    const asgn = assignments.get(atom.key);
    if (lock?.state === 'off' || asgn?.kind === 'off' || (!lock && !asgn && !atom.locked)) {
      applyAtomAssignment(atom, 'off', draft, changes);
    }
  }
  for (const atom of inherent) applyAtomAssignment(atom, 'on', draft, changes);
  for (const atom of lockedOn) {
    const lock = effectiveLocks[atom.key];
    applyAtomAssignment(atom, atom.tiers?.length && lock?.activeTierId ? 'tier' : 'on', draft, changes, { tierId: lock?.activeTierId, factOverrides: lock?.factOverrides });
  }
  for (const atom of unknown) {
    const asgn = assignments.get(atom.key);
    if (asgn && asgn.kind !== 'off' && asgn.kind !== 'branch') applyAtomAssignment(atom, asgn.kind, draft, changes, asgn);
  }

  const projectBuffs: TimelineBuff[] = (scenario.project.buffs ?? []).map(b => ({ ...b, buff: { ...b.buff } }));
  let applications = [...(draft.effectApplications ?? [])];
  let revisions = scenario.project.effectRevisions ? scenario.project.effectRevisions.map(r => ({ ...r })) : [];
  let buffCounter = projectBuffs.length + 1;
  const allocId = () => `rev-buff-${buffCounter++}`;

  for (const choice of allChoices) {
    let enabled = changes.get(choice.id);
    if (enabled === undefined && choice.triggerKind === 'guaranteed' && choice.checked) enabled = true;
    if (enabled === undefined) continue;
    let id = choice.id;
    const existing = projectBuffs.find(e => calculationEffectInstanceId(e.actorId, e.buff, e.id) === choice.id);
    if ((choice.triggerKind === 'skill' || choice.triggerKind === 'confirm') && enabled) {
      const buffId = allocId();
      projectBuffs.push({ id: buffId, actorId: choice.ownerId, buff: { ...choice.effect }, startMs: 0, endMs: Math.max(1, Math.round(choice.durationMs ?? 12000)) });
      id = calculationEffectInstanceId(choice.ownerId, choice.effect, buffId);
    } else if (choice.triggerKind === 'guaranteed' && !enabled && !existing) {
      projectBuffs.push({ id: allocId(), actorId: choice.ownerId, buff: { ...choice.effect }, startMs: 0, endMs: Math.max(1, Math.round(choice.durationMs ?? 12000)), disabled: true });
      continue;
    } else if (existing && !enabled) {
      if (existing.parentId) existing.disabled = true;
      else {
        const idx = projectBuffs.indexOf(existing);
        if (idx >= 0) projectBuffs.splice(idx, 1);
        applications = applications.filter(e => e.instanceId !== choice.id);
        revisions = revisions.filter(e => e.instanceId !== choice.id);
      }
      continue;
    } else if (existing && enabled && existing.disabled) {
      delete existing.disabled;
    }
    if (choice.explicit) applications = [...applications.filter(e => e.instanceId !== id), { instanceId: id, active: enabled }];
    const toggleFalse = choice.toggleKey && readDamageFact(draft, choice.toggleKey, choice.ownerId, choice.toggleSubject) === false;
    const untriggered = (choice.triggerKind === 'skill' || choice.triggerKind === 'confirm') && !enabled;
    if (enabled || (!choice.explicit && !toggleFalse && !untriggered)) {
      const rev = revisions.find(e => e.instanceId === id);
      if (rev) {
        rev.disabled = !enabled;
        if (enabled && !rev.value) revisions = revisions.filter(e => e !== rev);
      } else if (!enabled) {
        revisions.push({ instanceId: id, disabled: true });
      }
    }
  }

  const nextDamage: DamageRequest = { ...draft, crit: scenario.crit, effectApplications: applications.length ? applications : undefined };
  for (const choice of allChoices) {
    if (!(changes.get(choice.id) ?? choice.checked)) continue;
    for (const field of choice.fields) {
      if (field.fromTrigger || field.inherited || !field.subject) continue;
      if (field.subject.kind === 'team' && derivedTeamFactKeys.has(field.key)) continue;
      if (field.subject.kind === 'event' && ['critMode', 'reactionMode'].includes(field.key)) continue;
      if (subjectFacts(nextDamage.facts, field.subject)?.[field.key]?.value != null) continue;
      putHitFact(nextDamage.facts ??= [], field.subject, field.key, calculatorFactPreset(field, scenario.actorId), 'preset');
    }
  }
  const baseRecord = scenario.project.timeline.find(e => e.id === scenario.recordId) ?? scenario.project.timeline[0];
  const evalRecord = baseRecord.reactionEvent
    ? {
        ...baseRecord,
        reactionEvent: {
          ...baseRecord.reactionEvent,
          facts: nextDamage.facts,
          effectApplications: nextDamage.effectApplications,
          contributors: baseRecord.reactionEvent.contributors.map(c => ({ ...c, crit: scenario.crit })),
        },
      }
    : { ...baseRecord, damage: nextDamage };

  const effectRevisions = revisions.length ? revisions : undefined;
  const value = evaluator.evaluateScalar(evalRecord, projectBuffs, effectRevisions);
  const preparedProject: Project = {
    ...scenario.project,
    timeline: scenario.project.timeline.map(e => (e.id === evalRecord.id ? evalRecord : e)),
    buffs: projectBuffs,
    effectRevisions,
  };
  return { value, project: preparedProject, damage: nextDamage };
}

function prepareScenarioState(
  scenario: ReverseScenarioInput,
  teamAtoms: readonly ReverseBuffAtom[],
  locks: Readonly<Record<string, ReverseBuffLock>>,
) {
  const effectiveLocks = resolveLinkedAtomLocks(teamAtoms, locks);
  const lockedOn: ReverseBuffAtom[] = [];
  const inherent: ReverseBuffAtom[] = [];
  const unknown: ReverseBuffAtom[] = [];
  const conflictsWithHitFact = (atom: ReverseBuffAtom) => atom.primary.requirements.some(req => {
    if (req.value.kind !== 'enum') return false;
    const cur = readDamageFact(scenario.damage, req.key, atom.primary.ownerId, req.subject);
    return typeof cur === 'string' && cur !== 'none' && cur !== req.value.value;
  });
  for (const atom of teamAtoms) {
    const lock = effectiveLocks[atom.key];
    if (lock?.state === 'on') lockedOn.push(atom);
    else if (lock?.state === 'off') continue;
    else if (atom.locked) inherent.push(atom);
    else if (atom.relevant && !conflictsWithHitFact(atom)) unknown.push(atom);
  }
  const choiceMap = new Map<string, ReverseBuffChoice>();
  for (const atom of teamAtoms) for (const item of atom.items) if (!choiceMap.has(item.id)) choiceMap.set(item.id, item);
  return { scenario, allAtoms: teamAtoms, allChoices: [...choiceMap.values()], lockedOn, inherent, unknown, effectiveLocks };
}

const maxOpt = (v: ReverseBuffVariable): ReverseBuffAssignment => v.options[v.options.length - 1] ?? { kind: 'off' };
const withOverride = (base: ReadonlyMap<string, ReverseBuffAssignment>, v: ReverseBuffVariable, opt: ReverseBuffAssignment) => {
  const next = new Map(base);
  assignVar(next, v, opt);
  return next;
};
const makeStackOpt = (range: NonNullable<ReverseBuffVariable['rangeStack']>, val: number): ReverseBuffAssignment => ({
  kind: 'stack',
  stackKey: range.key,
  stackSubject: range.subject,
  stackUnit: range.unit,
  stackValue: val,
  stackLabel: `${val}${range.unit === 'count' ? '层' : '点'}`,
});

class ReverseSearchRunner {
  readonly topList: {
    sig: string; valueKey: string; stackSum: number; absDelta: number; activeBuffCount: number;
    label: string; state: ScenarioState; assignments: Map<string, ReverseBuffAssignment>; evaluated: EvaluatedScalar;
  }[] = [];
  private readonly topSigs = new Set<string>();
  private readonly bufferLimit: number;
  private lastProgressAt = 0;
  private maxEmittedRatio = 0;

  evaluatedCount = 0;
  prunedCount = 0;
  survivingHits = 0;
  hitsPruned = 0;
  budgetReached = false;
  aborted = false;
  scenarioEvals = 0;
  scenarioCap = Infinity;
  curPhase: ReverseSearchProgress['phase'] = 'scanning-hits';
  curScanned = 0;
  curRatio = 0;
  stageBase = 0.25;
  stageSpan = 0.45;
  stageDone = 0;
  stageTotal = 1;
  curLabel = '';

  constructor(
    readonly target: number,
    readonly maxResults: number,
    readonly maxEvaluations: number,
    readonly deadline: number,
    readonly hitsTotal: number,
    readonly enableBinarySearchStacks: boolean,
    private readonly evaluator: SingleHitScalarEvaluator,
    private readonly hooks?: { onProgress?: (progress: ReverseSearchProgress) => void; shouldAbort?: () => boolean },
  ) {
    this.bufferLimit = maxResults + 4;
  }

  canContinue(): boolean {
    if (this.hooks?.shouldAbort?.()) {
      this.aborted = true;
      return false;
    }
    if (this.evaluatedCount >= this.maxEvaluations || Date.now() >= this.deadline) {
      this.budgetReached = true;
      return false;
    }
    return true;
  }

  canContinueScenario(): boolean {
    return this.canContinue() && this.scenarioEvals < this.scenarioCap;
  }

  dynamicBound(): number {
    return this.topList.length >= this.maxResults
      ? this.topList[this.maxResults - 1].absDelta + PRUNE_EPSILON
      : Infinity;
  }

  evalAndRecord(
    state: ScenarioState,
    activeVars: readonly ReverseBuffVariable[],
    map: ReadonlyMap<string, ReverseBuffAssignment>,
  ): EvaluatedScalar | null {
    const res = this.evalBudget(state, map);
    if (res) this.recordCandidate(state, activeVars, map, res);
    return res;
  }

  withinMonotonicBounds(lo: number | null, hi: number | null): boolean {
    const bound = this.dynamicBound();
    return lo === null || hi === null || !Number.isFinite(bound)
      || (this.target >= lo - bound && this.target <= hi + bound);
  }

  productCap(vars: readonly ReverseBuffVariable[], cap = 100_000): number {
    return vars.reduce((acc, v) => Math.min(cap, acc * v.options.length), 1);
  }

  emitProgress(
    phase: ReverseSearchProgress['phase'],
    scanned: number,
    ratio: number,
    done: number,
    total: number,
    label?: string,
    force = false,
  ): void {
    if (!this.hooks?.onProgress) return;
    const now = Date.now();
    if (!force && now - this.lastProgressAt < PROGRESS_INTERVAL_MS) return;
    this.lastProgressAt = now;
    const clamped = Math.max(this.maxEmittedRatio, Math.max(0, Math.min(1, ratio)));
    this.maxEmittedRatio = clamped;
    this.hooks.onProgress({
      phase,
      hitsTotal: this.hitsTotal,
      hitsScanned: scanned,
      hitsPruned: this.hitsPruned,
      stageDone: done,
      stageTotal: total,
      ...(label ? { currentLabel: label } : {}),
      evaluated: this.evaluatedCount,
      pruned: this.prunedCount,
      matchesFound: this.topList.length,
      ...(this.topList.length ? { bestAbsDelta: this.topList[0].absDelta } : {}),
      ratio: clamped,
    });
  }

  evalBudget(state: ScenarioState, map: ReadonlyMap<string, ReverseBuffAssignment>): EvaluatedScalar | null {
    if (!this.canContinueScenario()) return null;
    this.evaluatedCount++;
    this.scenarioEvals++;
    const res = buildEvaluatedScenario(state, map, this.evaluator);
    const inActiveStage = this.curPhase === 'searching-buffs' || this.curPhase === 'refining-matches';
    const liveRatio = inActiveStage
      ? this.stageBase + this.stageSpan * ((this.stageDone + Math.min(0.95, this.scenarioEvals / Math.max(1, this.scenarioCap))) / this.stageTotal)
      : this.curRatio;
    this.emitProgress(this.curPhase, this.curScanned, liveRatio, inActiveStage ? this.stageDone : this.curScanned, inActiveStage ? this.stageTotal : this.hitsTotal, this.curLabel);
    return res;
  }

  recordCandidate(state: ScenarioState, vars: readonly ReverseBuffVariable[], map: ReadonlyMap<string, ReverseBuffAssignment>, evalRes: EvaluatedScalar): void {
    if (evalRes.value === null) return;
    const absDelta = Math.abs(evalRes.value - this.target);
    if (this.topList.length >= this.maxResults && absDelta > this.topList[this.maxResults - 1].absDelta + PRUNE_EPSILON) return;
    const activeEntries: string[] = [];
    const activeKeys: string[] = [];
    let stackSum = 0;
    for (const v of vars) {
      for (const c of v.atoms) {
        const p = map.get(c.key);
        if (!p || p.kind === 'off') continue;
        activeKeys.push(c.key);
        activeEntries.push(`${c.key}=${p.kind}:${p.tierId ?? ''}:${p.stackValue ?? ''}`);
        if (p.stackValue !== undefined) stackSum += p.stackValue;
      }
    }
    activeEntries.sort();
    activeKeys.sort();
    const sig = activeEntries.length ? `${state.scenario.id}|${activeEntries.join('|')}` : state.scenario.id;
    if (this.topSigs.has(sig)) return;
    const dmgBucket = `${state.scenario.id}|${Math.round(evalRes.value * 1000)}`;
    const keySet = new Set(activeKeys);
    for (let i = this.topList.length - 1; i >= 0; i--) {
      const existing = this.topList[i];
      if (!existing.valueKey.startsWith(`${dmgBucket}|`)) continue;
      const exKeys = existing.valueKey.slice(dmgBucket.length + 1).split(',').filter(Boolean);
      const exSet = new Set(exKeys);
      const isSameOrSuperset = exKeys.every(k => keySet.has(k));
      const isSubset = activeKeys.every(k => exSet.has(k));
      if (isSameOrSuperset && (!isSubset || stackSum >= existing.stackSum)) return;
      if (isSubset) {
        this.topSigs.delete(existing.sig);
        this.topList.splice(i, 1);
      }
    }
    this.topList.push({
      sig, valueKey: `${dmgBucket}|${activeKeys.join(',')}`, stackSum, absDelta,
      activeBuffCount: state.lockedOn.length + activeKeys.length, label: state.scenario.label,
      state, assignments: new Map(map), evaluated: evalRes,
    });
    this.topSigs.add(sig);
    this.topList.sort((a, b) => (Math.abs(a.absDelta - b.absDelta) > 1e-6 ? a.absDelta - b.absDelta : a.activeBuffCount - b.activeBuffCount || a.label.localeCompare(b.label, 'zh-CN')));
    while (this.topList.length > this.bufferLimit) {
      const dropped = this.topList.pop();
      if (dropped) this.topSigs.delete(dropped.sig);
    }
  }

  runBinaryStackLeaf(
    state: ScenarioState, activeVars: readonly ReverseBuffVariable[], searchVars: readonly ReverseBuffVariable[],
    chosen: readonly ReverseBuffAssignment[], binVar: ReverseBuffVariable,
  ): { bestDiff: number; bestOpt: ReverseBuffAssignment } {
    const range = binVar.rangeStack!;
    const lowMap = buildVarMap(searchVars, chosen, [[binVar, { kind: 'off' }]]);
    const lowSt = this.evalBudget(state, lowMap);
    if (!lowSt || lowSt.value === null) return { bestDiff: Infinity, bestOpt: { kind: 'off' } };
    this.recordCandidate(state, activeVars, lowMap, lowSt);
    let bestDiff = Math.abs(lowSt.value - this.target);
    if (this.target < lowSt.value - this.dynamicBound()) return { bestDiff, bestOpt: { kind: 'off' } };

    const highMap = buildVarMap(searchVars, chosen, [[binVar, maxOpt(binVar)]]);
    const highSt = this.evalBudget(state, highMap);
    if (!highSt || highSt.value === null) return { bestDiff, bestOpt: { kind: 'off' } };
    this.recordCandidate(state, activeVars, highMap, highSt);
    const highDiff = Math.abs(highSt.value - this.target);
    let loIdx = range.min, hiIdx = range.max;
    if (this.target > highSt.value + this.dynamicBound() || highSt.value <= lowSt.value + ZERO_EPSILON) {
      return highDiff < bestDiff ? { bestDiff: highDiff, bestOpt: maxOpt(binVar) } : { bestDiff, bestOpt: { kind: 'off' } };
    }
    let bestOpt: ReverseBuffAssignment = highDiff < bestDiff ? maxOpt(binVar) : { kind: 'off' };
    if (highDiff < bestDiff) bestDiff = highDiff;
    let bestVal = loIdx;
    while (loIdx <= hiIdx && this.canContinueScenario()) {
      const mid = (loIdx + hiIdx) >> 1;
      const opt = makeStackOpt(range, mid);
      const mMap = buildVarMap(searchVars, chosen, [[binVar, opt]]);
      const mSt = this.evalBudget(state, mMap);
      if (!mSt || mSt.value === null) break;
      this.recordCandidate(state, activeVars, mMap, mSt);
      const diff = Math.abs(mSt.value - this.target);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestVal = mid;
        bestOpt = opt;
      }
      if (mSt.value < this.target) loIdx = mid + 1;
      else if (mSt.value > this.target) hiIdx = mid - 1;
      else break;
    }
    for (const n of [bestVal - 1, bestVal + 1]) {
      if (n < range.min || n > range.max) continue;
      const opt = makeStackOpt(range, n);
      const nMap = buildVarMap(searchVars, chosen, [[binVar, opt]]);
      const nSt = this.evalBudget(state, nMap);
      if (nSt && nSt.value !== null) {
        this.recordCandidate(state, activeVars, nMap, nSt);
        const diff = Math.abs(nSt.value - this.target);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestOpt = opt;
        }
      }
    }
    return { bestDiff, bestOpt };
  }

  probeAndMitm(item: {
    state: ScenarioState; rawVars: ReverseBuffVariable[]; allOff: Map<string, ReverseBuffAssignment>;
    allMax: Map<string, ReverseBuffAssignment>; minState: EvaluatedScalar; maxState: EvaluatedScalar; lo: number; hi: number;
  }) {
    const { state, rawVars, allOff, allMax, minState, maxState, lo, hi } = item;
    if (!this.withinMonotonicBounds(minState.value !== null ? lo * 0.8 : null, maxState.value !== null ? hi * 1.25 : null)) {
      this.hitsPruned++;
      this.prunedCount += Math.max(0, this.productCap(rawVars) - 2);
      return null;
    }

    const activeVars: ReverseBuffVariable[] = [];
    const rMinById = new Map<string, number>();
    const rMaxById = new Map<string, number>();
    const optRatiosById = new Map<string, Map<string, number>>();
    let hasNonMonotonic = false;
    const d0 = minState.value ?? 0;
    const dMaxVal = maxState.value ?? 0;

    for (const v of rawVars) {
      if (!this.canContinueScenario()) break;
      const withoutMax = this.evalBudget(state, withOverride(allMax, v, { kind: 'off' }));
      if (!withoutMax) break;
      const dMax = dMaxVal && withoutMax.value !== null ? dMaxVal - withoutMax.value : 0;
      const onlyMap = withOverride(allOff, v, maxOpt(v));
      const onlyOn = this.evalBudget(state, onlyMap);
      if (!onlyOn) break;
      const dMin = d0 && onlyOn.value !== null ? onlyOn.value - d0 : 0;
      let impact = Math.max(Math.abs(dMax), Math.abs(dMin));
      let hasNeg = dMax < -ZERO_EPSILON || dMin < -ZERO_EPSILON;
      if (Math.abs(dMin) > ZERO_EPSILON) this.recordCandidate(state, [v], onlyMap, onlyOn);

      if (v.options.some(o => o.kind === 'branch' || o.kind === 'tier') && v.options.length > 2) {
        const oMap = new Map<string, number>();
        const keptOpts: ReverseBuffAssignment[] = [v.options[0]];
        for (let i = 1; i < v.options.length; i++) {
          if (!this.canContinueScenario()) break;
          const opt = v.options[i];
          const isLast = i === v.options.length - 1;
          const midMap = isLast ? onlyMap : withOverride(allOff, v, opt);
          const mid = isLast ? onlyOn : this.evalBudget(state, midMap);
          if (!mid) break;
          const d = d0 && mid.value !== null ? mid.value - d0 : 0;
          impact = Math.max(impact, Math.abs(d));
          if (d < -ZERO_EPSILON) hasNeg = true;
          const key = opt.tierId ?? opt.branchId;
          if (Math.abs(d) > ZERO_EPSILON) {
            keptOpts.push(opt);
            if (d0 > 0 && mid.value && key) oMap.set(key, mid.value / d0);
            if (!isLast) this.recordCandidate(state, [v], midMap, mid);
          }
        }
        v.options = keptOpts;
        optRatiosById.set(v.id, oMap);
      }
      if (v.rangeStack && v.rangeStack.min === 0 && d0 > 0 && this.canContinueScenario()) {
        const zSt = this.evalBudget(state, withOverride(allOff, v, makeStackOpt(v.rangeStack, 0)));
        if (zSt?.value != null && Math.abs(zSt.value - d0) <= ZERO_EPSILON) {
          v.rangeStack = { ...v.rangeStack, min: 1 };
          v.options = v.options.filter(o => !(o.kind === 'stack' && o.stackValue === 0));
        }
      }
      if ((impact <= ZERO_EPSILON && minState.value !== null && maxState.value !== null) || v.options.length < 2) continue;
      v.impact = impact;
      v.nonMonotonic = v.nonMonotonic || hasNeg || (v.atom.tiers !== undefined && v.atom.tiers.length > 2);
      if (v.nonMonotonic) hasNonMonotonic = true;
      rMinById.set(v.id, d0 > 0 && onlyOn.value ? onlyOn.value / d0 : 1);
      rMaxById.set(
        v.id,
        withoutMax.value && withoutMax.value > 0 && dMaxVal > 0
          ? dMaxVal / withoutMax.value
          : (d0 > 0 && onlyOn.value ? onlyOn.value / d0 : 1),
      );
      activeVars.push(v);
    }
    if (!this.canContinue()) return null;
    if (!activeVars.length || (!hasNonMonotonic && !this.withinMonotonicBounds(minState.value, maxState.value))) {
      this.hitsPruned++;
      this.prunedCount += this.productCap(activeVars);
      return null;
    }

    this.survivingHits++;
    activeVars.sort((a, b) => Number(b.nonMonotonic) - Number(a.nonMonotonic) || b.impact - a.impact);
    const binVar = this.enableBinarySearchStacks
      ? activeVars.find(v => v.rangeStack && v.rangeStack.max > 12 && !v.nonMonotonic) ?? activeVars.find(v => v.rangeStack && !v.nonMonotonic)
      : undefined;
    const searchVars = binVar ? activeVars.filter(v => v !== binVar) : activeVars;
    const mitmBin = binVar?.rangeStack && binVar.rangeStack.max > 12 ? binVar : undefined;
    const activeMaxMap = buildVarMap(activeVars, activeVars.map(v => maxOpt(v)));
    const activeMaxSt = this.evalBudget(state, activeMaxMap);
    if (activeMaxSt) this.recordCandidate(state, activeVars, activeMaxMap, activeMaxSt);
    let bestDist = Math.min(
      minState.value !== null ? Math.abs(minState.value - this.target) : Infinity,
      activeMaxSt?.value != null ? Math.abs(activeMaxSt.value - this.target) : Infinity,
    );

    const svars: { idx: number; opts: { opt: ReverseBuffAssignment; logMin: number; logMid: number; logMax: number }[] }[] = [];
    for (let idx = 0; idx < activeVars.length; idx++) {
      const v = activeVars[idx];
      if (v === mitmBin) continue;
      const rMin = Math.max(1e-4, rMinById.get(v.id) ?? 1), rMax = Math.max(1e-4, rMaxById.get(v.id) ?? rMin);
      const stackSpec = v.rangeStack && v.rangeStack.max <= 12 ? v.rangeStack : getAtomStackField(v.atom);
      let rZero = 1;
      if (stackSpec && stackSpec.min === 0 && d0 > 0 && this.canContinueScenario()) {
        const zSt = this.evalBudget(state, withOverride(allOff, v, makeStackOpt(stackSpec, 0)));
        if (zSt?.value) rZero = zSt.value / d0;
      }
      const expandOpts: ReverseBuffAssignment[] = v.rangeStack && v.rangeStack.max <= 12
        ? [{ kind: 'off' }, ...Array.from({ length: v.rangeStack.max - v.rangeStack.min + 1 }, (_, k) => makeStackOpt(v.rangeStack!, v.rangeStack!.min + k))]
        : v.options;
      const oMap = optRatiosById.get(v.id);
      svars.push({
        idx,
        opts: expandOpts.map(opt => {
          let loR = 1, hiR = 1;
          if (opt.kind === 'on') {
            loR = rMin;
            hiR = rMax;
          }
          else if (opt.kind === 'tier' || opt.kind === 'branch') {
            const tR = (opt.tierId ?? opt.branchId) ? oMap?.get((opt.tierId ?? opt.branchId)!) : undefined;
            loR = tR ?? rMin;
            hiR = tR ? (1 + (tR - 1) * (rMax - 1) / Math.max(1e-4, rMin - 1)) : rMax;
          } else if (opt.kind === 'stack' && stackSpec) {
            const frac = stackSpec.max > stackSpec.min ? ((opt.stackValue ?? stackSpec.max) - stackSpec.min) / (stackSpec.max - stackSpec.min) : 1;
            loR = rZero + (rMin - rZero) * frac;
            hiR = rZero + (rMax - rZero) * frac;
          }
          const lm = Math.log(Math.max(1e-4, loR)), lx = Math.log(Math.max(1e-4, hiR));
          return { opt, logMin: lm, logMid: (lm + lx) * 0.5, logMax: lx };
        }),
      });
    }

    const mitmBinSpan = mitmBin
      ? Math.max(0, Math.log(Math.max(1e-4, Math.sqrt((rMinById.get(mitmBin.id) ?? 1) * (rMaxById.get(mitmBin.id) ?? 1)))))
      : 0;
    const picksList = d0 > 0 ? collectMitmPicks(svars, d0, this.target, mitmBinSpan) : [];
    const verifiedTop: { dist: number; cur: ReverseBuffAssignment[] }[] = [];

    for (const pickMap of picksList) {
      if (!this.canContinueScenario()) break;
      const cur = activeVars.map((_, i) => pickMap.get(i) ?? { kind: 'off' as const });
      let dist = Infinity;
      if (mitmBin) {
        const solved = this.runBinaryStackLeaf(state, activeVars, activeVars.filter(v => v !== mitmBin), cur.filter((_, i) => activeVars[i] !== mitmBin), mitmBin);
        dist = solved.bestDiff;
        cur[activeVars.indexOf(mitmBin)] = solved.bestOpt;
      } else {
        const map = buildVarMap(activeVars, cur);
        const st = this.evalBudget(state, map);
        if (st && st.value !== null) {
          this.recordCandidate(state, activeVars, map, st);
          dist = Math.abs(st.value - this.target);
        }
      }
      if (dist < bestDist) bestDist = dist;
      if (verifiedTop.length < 2 || dist < verifiedTop[verifiedTop.length - 1].dist) {
        verifiedTop.push({ dist, cur });
        verifiedTop.sort((a, b) => a.dist - b.dist);
        if (verifiedTop.length > 2) verifiedTop.pop();
      }
      if (bestDist <= 0.5 && this.topList.length >= this.maxResults && this.topList[this.maxResults - 1].absDelta <= 1) break;
    }

    const byImpact = activeVars.map((_, i) => i).sort((a, b) => activeVars[b].impact - activeVars[a].impact);
    for (const seed of verifiedTop) {
      if (seed.dist <= 0.5 || !this.canContinueScenario()) continue;
      const cur = [...seed.cur];
      let curDist = seed.dist;
      for (const idx of byImpact) {
        if (!this.canContinueScenario()) break;
        const v = activeVars[idx];
        if (this.enableBinarySearchStacks && v.rangeStack && !v.nonMonotonic) {
          const solved = this.runBinaryStackLeaf(
            state,
            activeVars,
            activeVars.filter((_, i) => i !== idx),
            cur.filter((_, i) => i !== idx),
            v,
          );
          if (solved.bestDiff + 1e-4 < curDist) {
            curDist = solved.bestDiff;
            cur[idx] = solved.bestOpt;
          }
          continue;
        }
        const curOpt = cur[idx];
        let bestOpt = curOpt;
        for (const opt of v.options) {
          const isSame = opt === curOpt || (
            opt.kind === curOpt.kind
            && opt.tierId === curOpt.tierId
            && opt.stackValue === curOpt.stackValue
            && opt.branchId === curOpt.branchId
          );
          if (isSame) continue;
          cur[idx] = opt;
          const st = this.evalAndRecord(state, activeVars, buildVarMap(activeVars, cur));
          if (!st || st.value === null) break;
          const d = Math.abs(st.value - this.target);
          if (d + 1e-4 < curDist) {
            curDist = d;
            bestOpt = opt;
          }
        }
        cur[idx] = bestOpt;
      }
      if (curDist < bestDist) bestDist = curDist;
    }
    return { item, activeVars, binVar, searchVars, hasNonMonotonic, bestDist };
  }

  refineDfs(entry: NonNullable<ReturnType<ReverseSearchRunner['probeAndMitm']>>): void {
    const { item: { state, minState, maxState }, activeVars, binVar, searchVars, hasNonMonotonic } = entry;
    if (!hasNonMonotonic && !this.withinMonotonicBounds(minState.value, maxState.value)) {
      this.prunedCount += this.productCap(activeVars);
      return;
    }
    const suffixMono = new Array<boolean>(searchVars.length + 1).fill(true);
    for (let i = searchVars.length - 1; i >= 0; i--) {
      suffixMono[i] = suffixMono[i + 1] && !searchVars[i].nonMonotonic;
    }
    const chosen = new Array<ReverseBuffAssignment>(searchVars.length);
    const dfs = (depth: number) => {
      if (!this.canContinueScenario()) return;
      if (depth >= searchVars.length) {
        if (binVar?.rangeStack) {
          this.runBinaryStackLeaf(state, activeVars, searchVars, chosen, binVar);
          return;
        }
        this.evalAndRecord(state, activeVars, buildVarMap(searchVars, chosen));
        return;
      }
      if ((binVar || searchVars.length - depth >= 3) && suffixMono[depth]) {
        const loMap = new Map<string, ReverseBuffAssignment>();
        const hiMap = new Map<string, ReverseBuffAssignment>();
        for (let i = 0; i < depth; i++) {
          assignVar(loMap, searchVars[i], chosen[i]);
          assignVar(hiMap, searchVars[i], chosen[i]);
        }
        for (let i = depth; i < searchVars.length; i++) {
          assignVar(loMap, searchVars[i], { kind: 'off' });
          assignVar(hiMap, searchVars[i], maxOpt(searchVars[i]));
        }
        if (binVar) {
          assignVar(loMap, binVar, { kind: 'off' });
          assignVar(hiMap, binVar, maxOpt(binVar));
        }
        const loSt = this.evalAndRecord(state, activeVars, loMap);
        if (!loSt) return;
        const hiSt = loSt.value !== null && this.target < loSt.value - this.dynamicBound()
          ? null
          : this.evalAndRecord(state, activeVars, hiMap);
        if (!hiSt || (hiSt.value !== null && this.target > hiSt.value + this.dynamicBound())) {
          this.prunedCount += this.productCap(searchVars.slice(depth), 50_000);
          return;
        }
      }
      const opts = searchVars[depth].options;
      for (let oi = opts.length - 1; oi >= 0; oi--) {
        if (!this.canContinueScenario()) return;
        chosen[depth] = opts[oi];
        dfs(depth + 1);
      }
    };
    dfs(0);
  }
}

/**
 * Pure numeric reverse damage search engine.
 * Compiles the team once into a trace-free scalar evaluator and runs bound scanning,
 * sensitivity probing, log-space MITM, binary stack search, and branch-and-bound DFS.
 */
export function runReverseSearch(
  baseProject: Project,
  scenarios: readonly ReverseScenarioInput[],
  teamAtoms: readonly ReverseBuffAtom[],
  config: {
    targetDamage: number;
    enableBinarySearchStacks: boolean;
    locks: Readonly<Record<string, ReverseBuffLock>>;
    maxResults?: number;
    maxEvaluations?: number;
    maxTimeMs?: number;
  },
  hooks?: {
    onProgress?: (progress: ReverseSearchProgress) => void;
    shouldAbort?: () => boolean;
  },
): {
  status: 'completed' | 'budget-reached' | 'aborted';
  matches: ReverseSearchMatch[];
  stats: { candidateHits: number; survivingHits: number; evaluated: number; pruned: number; elapsedMs: number; truncated: boolean };
} {
  const startedAt = Date.now();
  const target = config.targetDamage;
  const maxResults = Math.max(1, config.maxResults ?? DEFAULT_MAX_RESULTS);
  const maxEvaluations = Math.max(100, config.maxEvaluations ?? DEFAULT_MAX_EVALUATIONS);
  const deadline = startedAt + (config.maxTimeMs ?? DEFAULT_MAX_TIME_MS);
  const emptyStats = () => ({ candidateHits: scenarios.length, survivingHits: 0, evaluated: 0, pruned: 0, elapsedMs: Date.now() - startedAt, truncated: false });
  if (!Number.isFinite(target) || target <= 0 || !scenarios.length) return { status: 'completed', matches: [], stats: emptyStats() };

  const evaluator = createSingleHitScalarEvaluator(baseProject);
  if (!evaluator) return { status: 'completed', matches: [], stats: emptyStats() };

  const runner = new ReverseSearchRunner(target, maxResults, maxEvaluations, deadline, scenarios.length, config.enableBinarySearchStacks, evaluator, hooks);

  const pending: (Parameters<ReverseSearchRunner['probeAndMitm']>[0] & { intervalDist: number })[] = [];
  let scanned = 0;
  for (const scenario of scenarios) {
    if (!runner.canContinue()) break;
    runner.curPhase = 'scanning-hits';
    runner.curScanned = scanned;
    runner.curRatio = 0.25 * (scanned / runner.hitsTotal);
    runner.curLabel = scenario.progressLabel;
    const state = prepareScenarioState(scenario, teamAtoms, config.locks);
    const rawVars = buildGroupedBuffVariables(state.unknown);
    const allOff = buildVarMap(rawVars, rawVars.map(() => ({ kind: 'off' as const })));
    const minState = runner.evalBudget(state, allOff);
    if (!minState) break;
    runner.recordCandidate(state, rawVars, allOff, minState);
    if (!rawVars.length) {
      runner.survivingHits++;
      scanned++;
      runner.emitProgress('scanning-hits', scanned, 0.25 * (scanned / runner.hitsTotal), scanned, runner.hitsTotal, runner.curLabel);
      continue;
    }
    const allMax = buildVarMap(rawVars, rawVars.map(v => maxOpt(v)));
    const maxState = runner.evalBudget(state, allMax);
    if (!maxState) break;
    const hasBounds = minState.value !== null && maxState.value !== null;
    const lo = hasBounds ? Math.min(minState.value!, maxState.value!) : 0;
    const hi = hasBounds ? Math.max(minState.value!, maxState.value!) : Infinity;
    const intervalDist = !hasBounds ? 0 : target < lo ? lo - target : target > hi ? target - hi : 0;
    pending.push({ state, rawVars, allOff, allMax, minState, maxState, lo, hi, intervalDist });
    scanned++;
    runner.emitProgress('scanning-hits', scanned, 0.25 * (scanned / runner.hitsTotal), scanned, runner.hitsTotal, runner.curLabel);
  }

  const readyForDfs: NonNullable<ReturnType<ReverseSearchRunner['probeAndMitm']>>[] = [];
  pending.sort((a, b) => a.intervalDist - b.intervalDist);
  runner.stageBase = 0.25;
  runner.stageSpan = 0.45;
  runner.stageTotal = Math.max(1, pending.length);
  runner.stageDone = 0;
  for (const item of pending) {
    if (!runner.canContinue()) break;
    runner.curPhase = 'searching-buffs';
    runner.curScanned = scanned;
    runner.curLabel = item.state.scenario.progressLabel;
    runner.scenarioEvals = 0;
    runner.scenarioCap = 360;
    const ready = runner.probeAndMitm(item);
    if (ready) readyForDfs.push(ready);
    runner.stageDone++;
    runner.emitProgress(
      'searching-buffs',
      scanned,
      runner.stageBase + runner.stageSpan * (runner.stageDone / runner.stageTotal),
      runner.stageDone,
      runner.stageTotal,
      runner.curLabel,
    );
  }

  readyForDfs.sort((a, b) => a.bestDist - b.bestDist);
  runner.stageBase = 0.7;
  runner.stageSpan = 0.3;
  runner.stageTotal = Math.max(1, readyForDfs.length);
  runner.stageDone = 0;
  for (const entry of readyForDfs) {
    if (!runner.canContinue()) break;
    runner.curPhase = 'refining-matches';
    runner.curScanned = runner.hitsTotal;
    runner.curLabel = entry.item.state.scenario.progressLabel;
    runner.scenarioEvals = 0;
    runner.scenarioCap = Math.max(400, Math.floor((maxEvaluations - runner.evaluatedCount) / Math.max(1, readyForDfs.length - runner.stageDone)));
    runner.refineDfs(entry);
    runner.scenarioCap = Infinity;
    runner.stageDone++;
    runner.emitProgress(
      'refining-matches',
      runner.hitsTotal,
      runner.stageBase + runner.stageSpan * (runner.stageDone / runner.stageTotal),
      runner.stageDone,
      runner.stageTotal,
      runner.curLabel,
    );
  }

  runner.emitProgress('completed', runner.hitsTotal, 1, runner.hitsTotal, runner.hitsTotal, '正在汇总匹配结果', true);

  return {
    status: runner.aborted ? 'aborted' : runner.budgetReached ? 'budget-reached' : 'completed',
    matches: runner.topList.map(c => ({
      sig: c.sig,
      scenarioId: c.state.scenario.id,
      predictedDamage: c.evaluated.value!,
      absDelta: c.absDelta,
      activeBuffCount: c.activeBuffCount,
      assignments: c.assignments,
      preparedProject: c.evaluated.project,
      damage: c.evaluated.damage,
      lockedOnKeys: c.state.lockedOn.map(a => a.key),
      inherentKeys: c.state.inherent.map(a => a.key),
      unknownKeys: c.state.unknown.map(a => a.key),
      effectiveLocks: c.state.effectiveLocks,
    })),
    stats: {
      candidateHits: runner.hitsTotal,
      survivingHits: runner.survivingHits,
      evaluated: runner.evaluatedCount,
      pruned: runner.prunedCount,
      elapsedMs: Date.now() - startedAt,
      truncated: false,
    },
  };
}
