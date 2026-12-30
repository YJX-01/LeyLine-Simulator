import type {
  CombatFrame,
  DamageRequest,
  DefinitionRef,
  EffectDefinition,
  FactSubject,
  Project,
  Value,
} from '@leyline/schema';
import {
  type CalculatorFactField,
  type CalculatorFactSetting,
} from '../../calculation/runtime/condition-presets';
import { derivedTeamFactKeys, type NumericRelation } from '../../calculation/runtime/effect-predicates';

export interface ReverseBuffChoice {
  id: string;
  ownerId: string;
  effect: DefinitionRef;
  explicit: boolean;
  triggerKind?: 'skill' | 'confirm' | 'guaranteed';
  durationMs?: number;
  toggleKey?: string;
  toggleSubject?: FactSubject;
  requirements: readonly CalculatorFactSetting[];
  anyRequirements?: readonly (readonly (readonly CalculatorFactSetting[])[])[];
  fields: readonly CalculatorFactField[];
  stacks?: {
    key: string;
    max: number;
    subject?: FactSubject;
    allowZero?: boolean;
    defaultValue?: number;
  };
  fieldMaxes?: Readonly<Record<string, number>>;
  hp?: { relation: NumericRelation; threshold: number; subject?: FactSubject };
  checked: boolean;
}

export interface ReverseBuffAtom {
  key: string;
  primary: ReverseBuffChoice;
  items: readonly ReverseBuffChoice[];
  relevant: boolean;
  locked: boolean;
  tiers?: readonly {
    id: string;
    label: string;
    activeIds: readonly string[];
    inactiveIds: readonly string[];
    facts: readonly CalculatorFactSetting[];
  }[];
  defaultTierId?: string;
  ownerConstellation?: number;
  appliesTo?: EffectDefinition['appliesTo'];
}

export interface ReverseBuffAssignment {
  kind: 'off' | 'on' | 'tier' | 'stack' | 'branch';
  tierId?: string;
  tierLabel?: string;
  stackKey?: string;
  stackSubject?: FactSubject;
  stackUnit?: string;
  stackValue?: number;
  stackLabel?: string;
  branchId?: string;
  branchCardKeys?: readonly string[];
}

export interface ReverseBuffLock {
  cardKey: string;
  state: 'unknown' | 'on' | 'off';
  activeTierId?: string;
  factOverrides?: Readonly<Record<string, Value>>;
}

export interface ReverseScenarioInput {
  id: string;
  label: string;
  progressLabel: string;
  actorId: string;
  recordId: string;
  crit: 'critical' | 'noncritical';
  project: Project;
  damage: DamageRequest;
  hitFrame?: CombatFrame['hit'];
  teammateChoiceIds?: ReadonlySet<string>;
}

export interface ReverseSearchProgress {
  phase: 'preparing' | 'scanning-hits' | 'searching-buffs' | 'refining-matches' | 'completed';
  hitsTotal: number;
  hitsScanned: number;
  hitsPruned: number;
  stageDone: number;
  stageTotal: number;
  currentLabel?: string;
  evaluated: number;
  pruned: number;
  matchesFound: number;
  bestAbsDelta?: number;
  ratio: number;
}

export interface ReverseSearchMatch {
  sig: string;
  scenarioId: string;
  predictedDamage: number;
  absDelta: number;
  activeBuffCount: number;
  assignments: Map<string, ReverseBuffAssignment>;
  preparedProject: Project;
  damage: DamageRequest;
  lockedOnKeys: readonly string[];
  inherentKeys: readonly string[];
  unknownKeys: readonly string[];
  effectiveLocks: Readonly<Record<string, ReverseBuffLock>>;
}

const SMALL_TIER_MAX = 4;
const SMALL_STACK_MAX = 6;

const GENERIC_BUFF_FACTS = new Set([
  'onField',
  'shielded',
  'hpRatio',
  'targetHpRatio',
  'targetsHit',
  'targetsDamaged',
  'nearbyEnemies',
  'critMode',
  'reactionMode',
]);

const STATIC_FACT_MAXIMUMS: Readonly<Record<string, number>> = {
  'vesna.disciplineStacks': 6,
  'world.timeMinutes': 1439,
  'furina.excessFanfare': 400,
};

export interface ReverseBuffVariable {
  id: string;
  atom: ReverseBuffAtom;
  atoms: ReverseBuffAtom[];
  options: ReverseBuffAssignment[];
  rangeStack?: { key: string; subject?: FactSubject; unit: string; min: number; max: number; label: string };
  impact: number;
  nonMonotonic: boolean;
}

function reverseFieldKey(field: { key: string; subject?: FactSubject }): string {
  return JSON.stringify([field.subject, field.key]);
}

function isGenericBuffFact(key: string, subject?: FactSubject): boolean {
  if (GENERIC_BUFF_FACTS.has(key)) return true;
  if (subject?.kind === 'team' && derivedTeamFactKeys.has(key)) return true;
  return false;
}

function resolveReverseFactMax(
  atom: ReverseBuffAtom,
  field: { key: string; subject?: FactSubject },
): number | undefined {
  const { primary, ownerConstellation } = atom;
  if (primary.stacks?.key === field.key) {
    let max = primary.stacks.max;
    if (field.key === 'odette.splendorStacks' && ownerConstellation !== undefined && ownerConstellation < 1) {
      max = Math.min(max, 4);
    }
    return max;
  }
  const scopedMax = primary.fieldMaxes?.[reverseFieldKey(field)];
  if (scopedMax !== undefined) return scopedMax;
  if (field.key === 'furina.fanfarePoints') {
    return ownerConstellation !== undefined && ownerConstellation < 1 ? 300 : 400;
  }
  return STATIC_FACT_MAXIMUMS[field.key];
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

export function getAtomStackField(atom: ReverseBuffAtom): ReverseBuffVariable['rangeStack'] {
  if (atom.tiers?.length) return undefined;
  const stacks = atom.primary.stacks;
  if (stacks && Number.isFinite(stacks.max) && stacks.max > 0) {
    const field = atom.primary.fields.find(entry => entry.key === stacks.key);
    const resolvedMax = resolveReverseFactMax(atom, { key: stacks.key, subject: stacks.subject }) ?? stacks.max;
    return {
      key: stacks.key,
      subject: stacks.subject,
      unit: field?.type.kind === 'quantity' ? field.type.unit : 'count',
      min: stacks.allowZero ? 0 : 1,
      max: Math.floor(resolvedMax),
      label: field?.label ?? '层数',
    };
  }
  for (const field of atom.primary.fields) {
    if (field.fromTrigger || field.key === 'hpRatio' || field.type.kind !== 'quantity') continue;
    if (field.type.unit !== 'count' && field.type.unit !== 'scalar') continue;
    const scopedMax = resolveReverseFactMax(atom, field);
    if (scopedMax !== undefined && Number.isFinite(scopedMax) && scopedMax > 1) {
      return {
        key: field.key,
        subject: field.subject,
        unit: field.type.unit,
        min: 1,
        max: Math.floor(scopedMax),
        label: field.label ?? '数值',
      };
    }
  }
  return undefined;
}

function normalizedSubject(atom: ReverseBuffAtom, subject?: FactSubject): FactSubject {
  return subject ?? { kind: 'actor', id: atom.primary.ownerId };
}

function atomStackGroupSig(atom: ReverseBuffAtom): { sig: string; spec: NonNullable<ReverseBuffVariable['rangeStack']> } | undefined {
  const spec = getAtomStackField(atom);
  if (!spec) return undefined;
  return { sig: JSON.stringify([normalizedSubject(atom, spec.subject), spec.key]), spec };
}

function atomReferencedStackSigs(atom: ReverseBuffAtom): string[] {
  const sigs: string[] = [];
  for (const field of atom.primary.fields) {
    if (field.fromTrigger || isGenericBuffFact(field.key, field.subject) || field.type.kind !== 'quantity') continue;
    if (field.type.unit === 'count' || field.type.unit === 'scalar') {
      sigs.push(JSON.stringify([normalizedSubject(atom, field.subject), field.key]));
    }
  }
  return sigs;
}

function atomToggleGroupSig(atom: ReverseBuffAtom): string | undefined {
  if (atom.tiers?.length) return undefined;
  if (atom.primary.toggleKey && !isGenericBuffFact(atom.primary.toggleKey, atom.primary.toggleSubject)) {
    return JSON.stringify([normalizedSubject(atom, atom.primary.toggleSubject), atom.primary.toggleKey]);
  }
  if (atom.primary.requirements.some(r => r.value.kind === 'enum')) return undefined;
  const specificBools = atom.primary.requirements.filter(
    r => r.value.kind === 'boolean' && r.value.value === true && !isGenericBuffFact(r.key, r.subject),
  );
  if (specificBools.length === 1) {
    const req = specificBools[0];
    return JSON.stringify([normalizedSubject(atom, req.subject), req.key]);
  }
  return undefined;
}

function atomEnumBranch(atom: ReverseBuffAtom): { enumSig: string; enumVal: string } | undefined {
  if (atom.tiers?.length) return undefined;
  const enumReqs = atom.primary.requirements.filter(r => r.value.kind === 'enum');
  if (enumReqs.length !== 1) return undefined;
  const req = enumReqs[0];
  return {
    enumSig: JSON.stringify([normalizedSubject(atom, req.subject), req.key]),
    enumVal: String(req.value.value),
  };
}

function buildLinkedSiblingGroups(allAtoms: readonly ReverseBuffAtom[]): Map<string, ReverseBuffAtom[]> {
  const groups = new Map<string, ReverseBuffAtom[]>();
  const add = (sig: string, atom: ReverseBuffAtom) => {
    const list = groups.get(sig);
    if (list) {
      if (!list.includes(atom)) list.push(atom);
    } else {
      groups.set(sig, [atom]);
    }
  };
  const knownStackSigs = new Set<string>();
  for (const atom of allAtoms) {
    const st = atomStackGroupSig(atom);
    if (st) {
      knownStackSigs.add(st.sig);
      add(`stack:${st.sig}`, atom);
    }
  }
  for (const atom of allAtoms) {
    for (const sig of atomReferencedStackSigs(atom)) {
      if (knownStackSigs.has(sig)) add(`stack:${sig}`, atom);
    }
    const tog = atomToggleGroupSig(atom);
    if (tog && !atomStackGroupSig(atom)) add(`toggle:${tog}`, atom);
  }
  return groups;
}

/** Return all buff atom keys (including `targetKey`) linked by the same underlying stack or state fact. */
export function linkedBuffAtomKeys(allAtoms: readonly ReverseBuffAtom[], targetKey: string): string[] {
  const target = allAtoms.find(a => a.key === targetKey);
  if (!target) return [targetKey];
  const siblings = new Set<string>([targetKey]);
  for (const group of buildLinkedSiblingGroups(allAtoms).values()) {
    if (group.length >= 2 && group.includes(target)) {
      for (const entry of group) siblings.add(entry.key);
    }
  }
  return [...siblings];
}

/** Propagate explicit user locks across sibling atoms sharing the exact same underlying stack or state fact. */
export function resolveLinkedAtomLocks(
  allAtoms: readonly ReverseBuffAtom[],
  locks: Readonly<Record<string, ReverseBuffLock>>,
): Record<string, ReverseBuffLock> {
  const resolved: Record<string, ReverseBuffLock> = { ...locks };
  for (const siblings of buildLinkedSiblingGroups(allAtoms).values()) {
    if (siblings.length < 2) continue;
    const lockedOn = siblings.find(c => resolved[c.key]?.state === 'on');
    if (lockedOn) {
      const src = resolved[lockedOn.key];
      for (const sib of siblings) {
        if (!resolved[sib.key] || resolved[sib.key].state === 'unknown') {
          resolved[sib.key] = {
            cardKey: sib.key,
            state: 'on',
            ...(src.factOverrides ? { factOverrides: { ...src.factOverrides } } : {}),
          };
        }
      }
      continue;
    }
    const lockedOff = siblings.find(c => resolved[c.key]?.state === 'off');
    if (lockedOff) {
      for (const sib of siblings) {
        if (!resolved[sib.key] || resolved[sib.key].state === 'unknown') {
          resolved[sib.key] = { cardKey: sib.key, state: 'off' };
        }
      }
    }
  }
  return resolved;
}

function buildStackVariable(id: string, atoms: ReverseBuffAtom[], spec: NonNullable<ReverseBuffVariable['rangeStack']>): ReverseBuffVariable {
  const suffix = spec.unit === 'count' ? '层' : '点';
  if (spec.max <= SMALL_STACK_MAX) {
    const options: ReverseBuffAssignment[] = [{ kind: 'off' }];
    for (let v = spec.min; v <= spec.max; v++) {
      options.push({
        kind: 'stack',
        stackKey: spec.key,
        stackSubject: spec.subject,
        stackUnit: spec.unit,
        stackValue: v,
        stackLabel: `${v}${suffix}`,
      });
    }
    return { id, atom: atoms[0], atoms, options, impact: 0, nonMonotonic: false };
  }
  const mid = Math.max(1, Math.round(spec.max / 2));
  return {
    id,
    atom: atoms[0],
    atoms,
    rangeStack: spec,
    impact: 0,
    nonMonotonic: false,
    options: [
      { kind: 'off' },
      ...(spec.min === 0 ? [{ kind: 'stack' as const, stackKey: spec.key, stackSubject: spec.subject, stackUnit: spec.unit, stackValue: 0, stackLabel: `0${suffix}` }] : []),
      ...(mid > 0 && mid < spec.max ? [{ kind: 'stack' as const, stackKey: spec.key, stackSubject: spec.subject, stackUnit: spec.unit, stackValue: mid, stackLabel: `${mid}${suffix}` }] : []),
      { kind: 'stack', stackKey: spec.key, stackSubject: spec.subject, stackUnit: spec.unit, stackValue: spec.max, stackLabel: `${spec.max}${suffix}` },
    ],
  };
}

/** Group unknown buff atoms by shared stack facts, mutually exclusive enum branches, and shared boolean state facts. */
export function buildGroupedBuffVariables(atoms: readonly ReverseBuffAtom[]): ReverseBuffVariable[] {
  const assigned = new Set<string>();
  const vars: ReverseBuffVariable[] = [];

  const stackGroups = new Map<string, { atoms: ReverseBuffAtom[]; spec: NonNullable<ReverseBuffVariable['rangeStack']> }>();
  for (const atom of atoms) {
    const st = atomStackGroupSig(atom);
    if (!st) continue;
    const prev = stackGroups.get(st.sig);
    if (prev) {
      prev.atoms.push(atom);
      prev.spec = { ...prev.spec, min: Math.min(prev.spec.min, st.spec.min), max: Math.max(prev.spec.max, st.spec.max) };
    } else {
      stackGroups.set(st.sig, { atoms: [atom], spec: { ...st.spec } });
    }
    assigned.add(atom.key);
  }
  for (const atom of atoms) {
    if (assigned.has(atom.key)) continue;
    const matchedSig = atomReferencedStackSigs(atom).find(sig => stackGroups.has(sig));
    if (matchedSig) {
      stackGroups.get(matchedSig)!.atoms.push(atom);
      assigned.add(atom.key);
    }
  }
  for (const [sig, group] of stackGroups) {
    vars.push(buildStackVariable(`stack:${sig}`, group.atoms, group.spec));
  }

  const enumGroups = new Map<string, Map<string, ReverseBuffAtom[]>>();
  for (const atom of atoms) {
    if (assigned.has(atom.key)) continue;
    const br = atomEnumBranch(atom);
    if (!br) continue;
    let byVal = enumGroups.get(br.enumSig);
    if (!byVal) enumGroups.set(br.enumSig, byVal = new Map());
    const list = byVal.get(br.enumVal);
    if (list) list.push(atom);
    else byVal.set(br.enumVal, [atom]);
  }
  for (const [enumSig, byVal] of enumGroups) {
    if (byVal.size < 2) continue;
    const allBranchAtoms: ReverseBuffAtom[] = [];
    const options: ReverseBuffAssignment[] = [{ kind: 'off' }];
    for (const [val, list] of byVal) {
      for (const c of list) {
        allBranchAtoms.push(c);
        assigned.add(c.key);
      }
      options.push({ kind: 'branch', branchId: val, branchCardKeys: list.map(c => c.key) });
    }
    vars.push({ id: `enum:${enumSig}`, atom: allBranchAtoms[0], atoms: allBranchAtoms, options, impact: 0, nonMonotonic: true });
  }

  const toggleGroups = new Map<string, ReverseBuffAtom[]>();
  for (const atom of atoms) {
    if (assigned.has(atom.key)) continue;
    const tog = atomToggleGroupSig(atom);
    if (!tog) continue;
    const list = toggleGroups.get(tog);
    if (list) list.push(atom);
    else toggleGroups.set(tog, [atom]);
    assigned.add(atom.key);
  }
  for (const [tog, group] of toggleGroups) {
    vars.push({ id: `toggle:${tog}`, atom: group[0], atoms: group, options: [{ kind: 'off' }, { kind: 'on' }], impact: 0, nonMonotonic: false });
  }

  for (const atom of atoms) {
    if (assigned.has(atom.key)) continue;
    if (atom.tiers?.length) {
      const options: ReverseBuffAssignment[] = [{ kind: 'off' }];
      const tiers = atom.tiers.length <= SMALL_TIER_MAX
        ? atom.tiers
        : atom.tiers[0].id === atom.tiers[atom.tiers.length - 1].id
          ? [atom.tiers[0]]
          : [atom.tiers[0], atom.tiers[atom.tiers.length - 1]];
      for (const tier of tiers) options.push({ kind: 'tier', tierId: tier.id, tierLabel: tier.label });
      vars.push({ id: atom.key, atom, atoms: [atom], options, impact: 0, nonMonotonic: false });
    } else {
      vars.push({ id: atom.key, atom, atoms: [atom], options: [{ kind: 'off' }, { kind: 'on' }], impact: 0, nonMonotonic: false });
    }
  }
  return vars;
}

export function assignVar(map: Map<string, ReverseBuffAssignment>, v: ReverseBuffVariable, opt: ReverseBuffAssignment): void {
  if (opt.kind === 'branch') {
    const activeSet = new Set(opt.branchCardKeys ?? []);
    for (const c of v.atoms) map.set(c.key, activeSet.has(c.key) ? { kind: 'on' } : { kind: 'off' });
    return;
  }
  for (const c of v.atoms) map.set(c.key, opt);
}

export function buildVarMap(
  vars: readonly ReverseBuffVariable[],
  chosen: readonly ReverseBuffAssignment[],
  extra?: readonly [ReverseBuffVariable, ReverseBuffAssignment][],
): Map<string, ReverseBuffAssignment> {
  const map = new Map<string, ReverseBuffAssignment>();
  for (let i = 0; i < vars.length; i++) {
    if (chosen[i]) assignVar(map, vars[i], chosen[i]);
  }
  if (extra) {
    for (const [v, opt] of extra) assignVar(map, v, opt);
  }
  return map;
}

/** Log-space Meet-in-the-Middle global ranking across sparse, mid, and dense multiplier regimes. */
export function collectMitmPicks(
  svars: readonly { idx: number; opts: { opt: ReverseBuffAssignment; logMin: number; logMid: number; logMax: number }[] }[],
  baseVal: number,
  target: number,
  binSpan: number,
): Map<number, ReverseBuffAssignment>[] {
  if (!svars.length || baseVal <= 0 || target <= 0) return [];
  type SVar = (typeof svars)[number];
  const left: SVar[] = [];
  const right: SVar[] = [];
  let lProd = 1;
  let rProd = 1;
  for (const sv of svars) {
    const len = sv.opts.length;
    if (lProd <= rProd && lProd * len <= 2048) {
      left.push(sv);
      lProd *= len;
    } else if (rProd * len <= 2048) {
      right.push(sv);
      rProd *= len;
    }
  }
  const buildHalf = (half: readonly SVar[], key: 'logMin' | 'logMid' | 'logMax') => {
    let acc: { log: number; picks: [number, ReverseBuffAssignment][] }[] = [{ log: 0, picks: [] }];
    for (const sv of half) {
      const next: { log: number; picks: [number, ReverseBuffAssignment][] }[] = [];
      for (const a of acc) for (const o of sv.opts) next.push({ log: a.log + o[key], picks: [...a.picks, [sv.idx, o.opt]] });
      acc = next;
    }
    return acc;
  };
  const goal = Math.log(target / baseVal);
  const out = new Map<string, { err: number; map: Map<number, ReverseBuffAssignment> }>();
  for (const key of ['logMin', 'logMid', 'logMax'] as const) {
    const L = buildHalf(left, key);
    const R = buildHalf(right, key).sort((a, b) => a.log - b.log);
    const top: { err: number; l: typeof L[number]; r: typeof R[number] }[] = [];
    for (const l of L) {
      const need = binSpan > 0 ? goal - binSpan * 0.5 - l.log : goal - l.log;
      let lo = 0;
      let hi = R.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (R[m].log < need) lo = m + 1;
        else hi = m;
      }
      for (let k = Math.max(0, lo - 2); k <= Math.min(R.length - 1, lo + 2); k++) {
        const sum = l.log + R[k].log;
        const err = binSpan > 0
          ? (sum > goal ? sum - goal : sum < goal - binSpan ? (goal - binSpan) - sum : Math.abs(sum - (goal - binSpan * 0.5)) * 0.01)
          : Math.abs(sum - goal);
        if (top.length >= 18 && err >= top[top.length - 1].err) continue;
        top.push({ err, l, r: R[k] });
        top.sort((a, b) => a.err - b.err);
        if (top.length > 18) top.pop();
      }
    }
    for (const p of top) {
      const map = new Map<number, ReverseBuffAssignment>([...p.l.picks, ...p.r.picks]);
      const sig = [...map.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([i, o]) => `${i}:${o.kind}:${o.tierId ?? ''}:${o.stackValue ?? ''}:${o.branchId ?? ''}`)
        .join('|');
      const prev = out.get(sig);
      if (!prev || p.err < prev.err) out.set(sig, { err: p.err, map });
    }
  }
  return [...out.values()].sort((a, b) => a.err - b.err).slice(0, 40).map(e => e.map);
}
