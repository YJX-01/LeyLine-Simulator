import type { FactSubject, Project } from '@leyline/schema';
import { isGenericBuffFact, resolveCalculatorFactMax, type CalculatorBuffCard } from '../calculator/worker';
import type { ReverseBuffConstraint } from './types';

export const SMALL_TIER_MAX = 4;
export const SMALL_STACK_MAX = 6;

export interface StackFieldSpec {
  key: string;
  subject?: FactSubject;
  unit: string;
  min: number;
  max: number;
  label: string;
}

export interface BuffAssignment {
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

export interface BuffVariable {
  id: string;
  card: CalculatorBuffCard;
  cards: CalculatorBuffCard[];
  options: BuffAssignment[];
  rangeStack?: StackFieldSpec;
  impact: number;
  nonMonotonic: boolean;
}

export interface SurrogateOpt {
  opt: BuffAssignment;
  logMin: number;
  logMid: number;
  logMax: number;
}

export interface SurrogateVar {
  idx: number;
  opts: SurrogateOpt[];
}

function ownerConstellation(card: CalculatorBuffCard, project?: Project): number | undefined {
  return project?.candidate.actors.find(entry => entry.id === card.primary.ownerId)?.build?.constellation;
}

export function getCardStackField(card: CalculatorBuffCard, project?: Project): StackFieldSpec | undefined {
  if (card.tiers?.length) return undefined;
  const constellation = ownerConstellation(card, project);
  const stacks = card.primary.stacks;
  if (stacks && Number.isFinite(stacks.max) && stacks.max > 0) {
    const field = card.primary.fields.find(entry => entry.key === stacks.key);
    const resolvedMax = resolveCalculatorFactMax(card.primary, { key: stacks.key, subject: stacks.subject }, constellation) ?? stacks.max;
    return {
      key: stacks.key,
      subject: stacks.subject,
      unit: field?.type.kind === 'quantity' ? field.type.unit : 'count',
      min: stacks.allowZero ? 0 : 1,
      max: Math.floor(resolvedMax),
      label: field?.label ?? '层数',
    };
  }
  for (const field of card.primary.fields) {
    if (field.fromTrigger || field.key === 'hpRatio' || field.type.kind !== 'quantity') continue;
    if (field.type.unit !== 'count' && field.type.unit !== 'scalar') continue;
    const scopedMax = resolveCalculatorFactMax(card.primary, field, constellation);
    if (scopedMax !== undefined && Number.isFinite(scopedMax) && scopedMax > 1) {
      return { key: field.key, subject: field.subject, unit: field.type.unit, min: 1, max: Math.floor(scopedMax), label: field.label ?? '数值' };
    }
  }
  return undefined;
}

function normalizedSubject(card: CalculatorBuffCard, subject?: FactSubject): FactSubject {
  return subject ?? { kind: 'actor', id: card.primary.ownerId };
}

function cardStackGroupSig(card: CalculatorBuffCard, project?: Project): { sig: string; spec: StackFieldSpec } | undefined {
  const spec = getCardStackField(card, project);
  if (!spec) return undefined;
  return { sig: JSON.stringify([normalizedSubject(card, spec.subject), spec.key]), spec };
}

function cardReferencedStackSigs(card: CalculatorBuffCard): string[] {
  const sigs: string[] = [];
  for (const field of card.primary.fields) {
    if (field.fromTrigger || isGenericBuffFact(field.key, field.subject) || field.type.kind !== 'quantity') continue;
    if (field.type.unit === 'count' || field.type.unit === 'scalar') {
      sigs.push(JSON.stringify([normalizedSubject(card, field.subject), field.key]));
    }
  }
  return sigs;
}

function cardToggleGroupSig(card: CalculatorBuffCard): string | undefined {
  if (card.tiers?.length) return undefined;
  if (card.primary.toggleFact && !isGenericBuffFact(card.primary.toggleFact, card.primary.toggleSubject)) {
    return JSON.stringify([normalizedSubject(card, card.primary.toggleSubject), card.primary.toggleFact]);
  }
  const hasEnumReq = card.primary.requirements.some(r => r.value.kind === 'enum');
  if (hasEnumReq) return undefined;
  const specificBools = card.primary.requirements.filter(
    r => r.value.kind === 'boolean' && r.value.value === true && !isGenericBuffFact(r.key, r.subject),
  );
  if (specificBools.length === 1) {
    const req = specificBools[0];
    return JSON.stringify([normalizedSubject(card, req.subject), req.key]);
  }
  return undefined;
}

function cardEnumBranch(card: CalculatorBuffCard): { enumSig: string; enumVal: string } | undefined {
  if (card.tiers?.length) return undefined;
  const enumReqs = card.primary.requirements.filter(r => r.value.kind === 'enum');
  if (enumReqs.length !== 1) return undefined;
  const req = enumReqs[0];
  return {
    enumSig: JSON.stringify([normalizedSubject(card, req.subject), req.key]),
    enumVal: String(req.value.value),
  };
}

function buildLinkedSiblingGroups(allCards: readonly CalculatorBuffCard[], project?: Project): Map<string, CalculatorBuffCard[]> {
  const groups = new Map<string, CalculatorBuffCard[]>();
  const add = (sig: string, card: CalculatorBuffCard) => {
    const list = groups.get(sig);
    if (list) { if (!list.includes(card)) list.push(card); }
    else groups.set(sig, [card]);
  };
  const knownStackSigs = new Set<string>();
  for (const card of allCards) {
    const st = cardStackGroupSig(card, project);
    if (st) { knownStackSigs.add(st.sig); add(`stack:${st.sig}`, card); }
  }
  for (const card of allCards) {
    for (const sig of cardReferencedStackSigs(card)) if (knownStackSigs.has(sig)) add(`stack:${sig}`, card);
    const tog = cardToggleGroupSig(card);
    if (tog && !cardStackGroupSig(card, project)) add(`toggle:${tog}`, card);
  }
  return groups;
}

/** Return all buff cards (including `card` itself) linked by the same underlying stack or state fact. */
export function linkedBuffCards(
  allCards: readonly CalculatorBuffCard[],
  card: CalculatorBuffCard,
  project?: Project,
): CalculatorBuffCard[] {
  const siblings = new Set<CalculatorBuffCard>([card]);
  for (const group of buildLinkedSiblingGroups(allCards, project).values()) {
    if (group.length >= 2 && group.includes(card)) {
      for (const entry of group) siblings.add(entry);
    }
  }
  return [...siblings];
}

/** Propagate explicit user locks across sibling cards that share the exact same underlying stack or state fact. */
export function resolveLinkedConstraints(
  allCards: readonly CalculatorBuffCard[],
  constraints: Readonly<Record<string, ReverseBuffConstraint>>,
  project?: Project,
): Record<string, ReverseBuffConstraint> {
  const resolved: Record<string, ReverseBuffConstraint> = { ...constraints };
  for (const siblings of buildLinkedSiblingGroups(allCards, project).values()) {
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

function buildStackVariable(id: string, cards: CalculatorBuffCard[], spec: StackFieldSpec): BuffVariable {
  const suffix = spec.unit === 'count' ? '层' : '点';
  if (spec.max <= SMALL_STACK_MAX) {
    const options: BuffAssignment[] = [{ kind: 'off' }];
    for (let v = spec.min; v <= spec.max; v++) {
      options.push({ kind: 'stack', stackKey: spec.key, stackSubject: spec.subject, stackUnit: spec.unit, stackValue: v, stackLabel: `${v}${suffix}` });
    }
    return { id, card: cards[0], cards, options, impact: 0, nonMonotonic: false };
  }
  const mid = Math.max(1, Math.round(spec.max / 2));
  return {
    id,
    card: cards[0],
    cards,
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

/** Group unknown buff cards by shared stack facts, mutually exclusive enum branches, and shared boolean state facts. */
export function buildGroupedBuffVariables(cards: readonly CalculatorBuffCard[], project?: Project): BuffVariable[] {
  const assigned = new Set<string>();
  const vars: BuffVariable[] = [];

  // 1. Shared stack-fact groups (e.g. Odette A1/C2/C6 sharing odette.splendorStacks).
  const stackGroups = new Map<string, { cards: CalculatorBuffCard[]; spec: StackFieldSpec }>();
  for (const card of cards) {
    const st = cardStackGroupSig(card, project);
    if (!st) continue;
    const prev = stackGroups.get(st.sig);
    if (prev) {
      prev.cards.push(card);
      prev.spec = { ...prev.spec, min: Math.min(prev.spec.min, st.spec.min), max: Math.max(prev.spec.max, st.spec.max) };
    } else {
      stackGroups.set(st.sig, { cards: [card], spec: { ...st.spec } });
    }
    assigned.add(card.key);
  }
  for (const card of cards) {
    if (assigned.has(card.key)) continue;
    const matchedSig = cardReferencedStackSigs(card).find(sig => stackGroups.has(sig));
    if (matchedSig) {
      stackGroups.get(matchedSig)!.cards.push(card);
      assigned.add(card.key);
    }
  }
  for (const [sig, group] of stackGroups) {
    vars.push(buildStackVariable(`stack:${sig}`, group.cards, group.spec));
  }

  // 2. Mutually exclusive enum branches (e.g. radiance = stellar-conduct vs stellar-swirl).
  const enumGroups = new Map<string, Map<string, CalculatorBuffCard[]>>();
  for (const card of cards) {
    if (assigned.has(card.key)) continue;
    const br = cardEnumBranch(card);
    if (!br) continue;
    let byVal = enumGroups.get(br.enumSig);
    if (!byVal) enumGroups.set(br.enumSig, byVal = new Map());
    const list = byVal.get(br.enumVal);
    if (list) list.push(card);
    else byVal.set(br.enumVal, [card]);
  }
  for (const [enumSig, byVal] of enumGroups) {
    if (byVal.size < 2) continue;
    const allBranchCards: CalculatorBuffCard[] = [];
    const options: BuffAssignment[] = [{ kind: 'off' }];
    for (const [val, list] of byVal) {
      for (const c of list) { allBranchCards.push(c); assigned.add(c.key); }
      options.push({ kind: 'branch', branchId: val, branchCardKeys: list.map(c => c.key) });
    }
    vars.push({ id: `enum:${enumSig}`, card: allBranchCards[0], cards: allBranchCards, options, impact: 0, nonMonotonic: true });
  }

  // 3. Shared non-generic boolean state facts (e.g. 4pc Heart of the Furnace, Odette Q swanDream).
  const toggleGroups = new Map<string, CalculatorBuffCard[]>();
  for (const card of cards) {
    if (assigned.has(card.key)) continue;
    const tog = cardToggleGroupSig(card);
    if (!tog) continue;
    const list = toggleGroups.get(tog);
    if (list) list.push(card);
    else toggleGroups.set(tog, [card]);
    assigned.add(card.key);
  }
  for (const [tog, group] of toggleGroups) {
    vars.push({ id: `toggle:${tog}`, card: group[0], cards: group, options: [{ kind: 'off' }, { kind: 'on' }], impact: 0, nonMonotonic: false });
  }

  // 4. Standalone cards (including tiered cards and independent trigger buffs).
  for (const card of cards) {
    if (assigned.has(card.key)) continue;
    if (card.tiers?.length) {
      const options: BuffAssignment[] = [{ kind: 'off' }];
      const tiers = card.tiers.length <= SMALL_TIER_MAX ? card.tiers
        : card.tiers[0].id === card.tiers[card.tiers.length - 1].id ? [card.tiers[0]] : [card.tiers[0], card.tiers[card.tiers.length - 1]];
      for (const tier of tiers) options.push({ kind: 'tier', tierId: tier.id, tierLabel: tier.label });
      vars.push({ id: card.key, card, cards: [card], options, impact: 0, nonMonotonic: false });
    } else {
      vars.push({ id: card.key, card, cards: [card], options: [{ kind: 'off' }, { kind: 'on' }], impact: 0, nonMonotonic: false });
    }
  }
  return vars;
}

export function assignVar(map: Map<string, BuffAssignment>, v: BuffVariable, opt: BuffAssignment) {
  if (opt.kind === 'branch') {
    const activeSet = new Set(opt.branchCardKeys ?? []);
    for (const c of v.cards) map.set(c.key, activeSet.has(c.key) ? { kind: 'on' } : { kind: 'off' });
    return;
  }
  for (const c of v.cards) map.set(c.key, opt);
}

export function buildVarMap(
  vars: readonly BuffVariable[],
  chosen: readonly BuffAssignment[],
  extra?: readonly [BuffVariable, BuffAssignment][],
): Map<string, BuffAssignment> {
  const map = new Map<string, BuffAssignment>();
  for (let i = 0; i < vars.length; i++) if (chosen[i]) assignVar(map, vars[i], chosen[i]);
  if (extra) for (const [v, opt] of extra) assignVar(map, v, opt);
  return map;
}

/** Log-space Meet-in-the-Middle global ranking across sparse, mid, and dense multiplier regimes. */
export function collectMitmPicks(
  svars: readonly SurrogateVar[],
  baseVal: number,
  target: number,
  binSpan: number,
): Map<number, BuffAssignment>[] {
  if (!svars.length || baseVal <= 0 || target <= 0) return [];
  const left: SurrogateVar[] = [];
  const right: SurrogateVar[] = [];
  let lProd = 1;
  let rProd = 1;
  for (const sv of svars) {
    const len = sv.opts.length;
    if (lProd <= rProd && lProd * len <= 2048) { left.push(sv); lProd *= len; }
    else if (rProd * len <= 2048) { right.push(sv); rProd *= len; }
  }
  const buildHalf = (half: readonly SurrogateVar[], key: 'logMin' | 'logMid' | 'logMax') => {
    let acc: { log: number; picks: [number, BuffAssignment][] }[] = [{ log: 0, picks: [] }];
    for (const sv of half) {
      const next: { log: number; picks: [number, BuffAssignment][] }[] = [];
      for (const a of acc) for (const o of sv.opts) next.push({ log: a.log + o[key], picks: [...a.picks, [sv.idx, o.opt]] });
      acc = next;
    }
    return acc;
  };
  const goal = Math.log(target / baseVal);
  const out = new Map<string, { err: number; map: Map<number, BuffAssignment> }>();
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
      const map = new Map<number, BuffAssignment>([...p.l.picks, ...p.r.picks]);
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
