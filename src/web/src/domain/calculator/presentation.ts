import { findBuildHit, transformativeElements, type AxisResponse, type Project, type RequiredInput, type DamageRequest, type TransformativeFamily } from '@leyline/schema';
import { calculatorHitFactFields, calculatorOnFieldActor, type CalculatorFactField } from './conditions';
import { calculatorSupportText } from './factors';
import { buffFactNames } from './buffs/labels';
import type { CalculatorBuff } from './buffs/types';

type CandidateActor = Project['candidate']['actors'][number];

const criticalFormat = new Intl.NumberFormat('zh-CN', { useGrouping: false, maximumFractionDigits: 0 });
const expectedFormat = new Intl.NumberFormat('zh-CN', { useGrouping: false, minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const radianceLabels: Record<string, string> = {
  none: '无',
  'stellar-conduct': '星超导',
  'stellar-swirl': '星扩散',
};

export const inputNames: Record<string, string> = {
  counterCharge: '反击档位',
  namisen: '浪闪层数',
  resolve: '施放时消耗的愿力',
  lightfallEnergy: '光降之剑能量层数',
};

export const stellarStages = [
  { id: 'initialAnemo', name: '初始风元素伤害', element: 'anemo' },
  { id: 'cryoLevel1', name: '一级风涡冰元素伤害', element: 'cryo' },
  { id: 'cryoLevel2', name: '二级风涡冰元素伤害', element: 'cryo' },
] as const;

const factLabels: Record<string, string> = {
  ...buffFactNames,
  ...inputNames,
  critMode: '暴击',
  reactionMode: '反应',
};

/** Format a headline critical damage figure as a whole number in zh-CN notation. */
export const formatCritical = (value?: number | null) =>
  value == null || !Number.isFinite(value) ? '—' : criticalFormat.format(value);

/** Format a headline expected damage figure with one decimal place in zh-CN notation. */
export const formatExpected = (value?: number | null) =>
  value == null || !Number.isFinite(value) ? '—' : expectedFormat.format(value);

/** Look up an entity-declared fact label across team builds, preferring the supplied actor. */
export function entityFactLabel(actors: readonly CandidateActor[], key: string, preferredActor?: CandidateActor): string | undefined {
  const ordered = preferredActor ? [preferredActor, ...actors.filter(member => member.id !== preferredActor.id)] : actors;
  for (const member of ordered) {
    const build = member.build;
    if (!build) continue;
    for (const entity of [build.character, build.weapon, ...build.sets]) {
      const label = entity?.metadata.facts?.[key]?.label;
      if (label) return label;
    }
  }
}

/** Translate an engine evaluation issue into a user-facing prompt indicating which condition is missing. */
export function formatCalculatorDiagnostic(
  message: string,
  options: {
    actors: readonly CandidateActor[];
    factFields: readonly (CalculatorFactField & { label?: string })[];
    requiredInputs?: RequiredInput[];
  },
): string {
  const prefix = '计算事实尚未明确：';
  if (!message.startsWith(prefix)) return calculatorSupportText(message);
  const key = message.slice(prefix.length);
  const { actors, factFields, requiredInputs } = options;
  const req = requiredInputs?.find(item => item.key === key && item.requiredBy.length)
    ?? requiredInputs?.find(item => item.key === key);
  const scope = req?.scope;
  if (scope) {
    const matchedActor = actors.find(member => member.id === scope)
      ?? actors.find(member => scope.endsWith(':' + member.id));
    if (matchedActor) {
      const matched = factFields.find(field => field.key === key
        && field.subject?.kind === 'actor' && field.subject.id === matchedActor.id)?.label;
      if (matched) return '需填写' + matched;
      const actorName = matchedActor.build?.character.identity.name ?? matchedActor.name;
      const label = entityFactLabel(actors, key, matchedActor) ?? factLabels[key] ?? key;
      return '需填写' + [actorName, label].filter(Boolean).join(' · ');
    }
    const subjectKind = scope === 'target' || scope.endsWith(':target') ? 'target'
      : scope === 'team' || scope.endsWith(':team') ? 'team'
      : scope === 'query' || scope.endsWith(':query') ? 'event'
      : undefined;
    if (subjectKind) {
      const matched = factFields.find(field => field.key === key && field.subject?.kind === subjectKind)?.label;
      if (matched) return '需填写' + matched;
      const label = entityFactLabel(actors, key) ?? factLabels[key] ?? key;
      if (subjectKind === 'event') return '需填写' + (factLabels[key] ?? label);
      return '需填写' + [subjectKind === 'target' ? '目标' : '队伍', label].join(' · ');
    }
  }
  return '需填写' + (factLabels[key] ?? factFields.find(field => field.key === key)?.label ?? entityFactLabel(actors, key) ?? key);
}

/** Produce fallback status text when a headline damage number could not be computed. */
export function formatCalculatorUnavailable(
  assessment: AxisResponse['result'] | undefined,
  record: AxisResponse['result']['points'][number] | undefined,
  options: {
    actors: readonly CandidateActor[];
    factFields: readonly (CalculatorFactField & { label?: string })[];
  },
): string {
  if (record?.real?.status === 'invalid' || assessment?.status === 'invalid') return '输入需修正';
  const missing = record?.real?.issues.find(issue => issue.code === 'unknown');
  if (missing) return formatCalculatorDiagnostic(missing.message, { ...options, requiredInputs: record?.real?.structured?.requiredInputs });
  if (record?.real?.issues.some(issue => issue.code === 'unsupported')) return '机制尚未支持';
  return '未取得计算结果';
}

/** Pick a default transformative element based on unique party element overlap or family fallback. */
export function defaultTransformativeElement(actors: readonly CandidateActor[], family: TransformativeFamily) {
  const allowed = transformativeElements[family];
  const partyElements = new Set(actors.map(actor => actor.build?.character.identity.element ?? actor.element));
  const matching = allowed.filter(element => partyElements.has(element));
  return matching.length === 1 ? matching[0] : allowed[0];
}

/** Collect deduplicated, labeled condition fact fields displayed in the buff picker modal. */
export function buildCalculatorFactFields(options: {
  project?: Project;
  selectedBinding: ReturnType<typeof findBuildHit>;
  hitOwner?: CandidateActor;
  damage: DamageRequest;
  hitTimeMs: number;
  recordId?: string;
  buffs: readonly CalculatorBuff[];
  mainPageFactKeys: ReadonlySet<string>;
}): (CalculatorFactField & { label: string })[] {
  const { project, selectedBinding, hitOwner, damage, hitTimeMs, recordId, buffs, mainPageFactKeys } = options;
  const owner = hitOwner?.id;
  if (!project || !owner) return [];
  const hit = selectedBinding?.hit;
  const fields = new Map<string, CalculatorFactField & { label: string }>();
  const partyFields: CalculatorFactField[] = hit?.coordinated
    ? project.candidate.actors.map(member => ({
      key: 'onField',
      type: { kind: 'boolean' },
      subject: { kind: 'actor', id: member.id },
    }))
    : [];
  const dealer = hit?.coordinated ? calculatorOnFieldActor(project, damage, hitTimeMs, recordId) : hitOwner;
  const ownerBuffFactKeys = new Set(
    buffs.flatMap(buff => buff.fields)
      .filter(field => !field.fromTrigger && field.subject?.kind === 'actor' && field.subject.id === owner)
      .map(field => field.key),
  );
  for (const field of [
    ...partyFields,
    ...calculatorHitFactFields(selectedBinding, owner, dealer?.id, hitOwner?.build?.constellation),
    ...buffs.flatMap(buff => buff.fields),
  ]) {
    const subject = field.subject;
    if (!subject) continue;
    const onOwnerOrEvent = subject.kind === 'event' || (subject.kind === 'actor' && subject.id === owner);
    if (onOwnerOrEvent && mainPageFactKeys.has(field.key)) continue;
    if (subject.kind === 'actor' && subject.id === owner && ['hpRatio', 'onField', 'shielded'].includes(field.key)
      && !(hit?.coordinated && field.key === 'onField') && !ownerBuffFactKeys.has(field.key)) continue;
    const name = subject.kind === 'actor' ? project.candidate.actors.find(member => member.id === subject.id)?.build?.character.identity.name
      : subject.kind === 'team' ? '队伍' : subject.kind === 'target' ? '目标' : '本击';
    const label = field.label ?? selectedBinding?.entity.metadata.facts?.[field.key]?.label ?? buffFactNames[field.key] ?? field.key;
    const own = subject.kind === 'actor' && subject.id === owner;
    const caption = field.key === 'hpRatio' ? '生命比例（%）' : label;
    fields.set(JSON.stringify([subject, field.key]), {
      ...field,
      label: own && ['hpRatio', 'onField', 'shielded'].includes(field.key) ? caption : [name, caption].filter(Boolean).join(' · '),
    });
  }
  return [...fields.values()];
}
