import { actorConditions, combatStateFields, createFieldPresenceReader, type CombatConditions, type CombatStateField, type CombatStateInterval, type CombatStateRead, type Project } from '@leyline/schema';

type RecordEntry = Pick<Project['timeline'][number], 'actor' | 'id' | 'timeMs' | 'kind' | 'damage'> & { order?: number };

/** Build a per-run index. All intervals and overrides must already pass projectSchema. */
export function createCombatStateReader(project: Project) {
  const presence = createFieldPresenceReader(project);
  const fields = new Map<string, CombatStateInterval[]>();
  for (const interval of project.combatStates ?? []) {
    for (const field of combatStateFields) {
      if (interval.values[field] === undefined) continue;
      const key = JSON.stringify([interval.actor, field]);
      const entries = fields.get(key) ?? [];
      entries.push(interval);
      fields.set(key, entries);
    }
  }
  for (const entries of fields.values()) entries.sort((a, b) => a.startMs - b.startMs);
  const cache = new Map<string, { conditions: CombatConditions; reads: CombatStateRead[] }>();
  return (actor: string, record: RecordEntry) => {
    const key = JSON.stringify([actor, record.id, record.timeMs, record.order]);
    const cached = cache.get(key);
    if (cached) return cached;
    const conditions: CombatConditions = {};
    const reads: CombatStateRead[] = [];
    function readField(field: CombatStateField) {
      const entries = fields.get(JSON.stringify([actor, field])) ?? [];
      let left = 0;
      let right = entries.length;
      while (left < right) {
        const middle = (left + right) >>> 1;
        if (entries[middle].startMs <= record.timeMs) left = middle + 1;
        else right = middle;
      }
      const candidate = entries[left - 1];
      const interval = candidate && record.timeMs < candidate.endMs ? candidate : undefined;
      const override = record.kind === 'damage' ? actorConditions(record.damage?.facts, actor)[field] : undefined;
      if (field === 'onField') {
        const state = presence(actor,record.timeMs,record.order,false,record.damage?.facts);
        if (state) conditions.onField = state.value;
        reads.push({ actor, field, timeMs: record.timeMs, recordId: record.id, value: state?.value ?? null,
          source: state?.source === 'default' ? 'preset' : state?.source ?? 'unknown',
          intervalId: state?.source === 'interval' ? state.id : interval?.id ?? null,
          ...(state?.source === 'default' ? { provenance: 'preset' as const } : {}),
          ...(state?.source === 'switch' || state?.source === 'action' ? { sourceEventId: state.id } : {}) });
        return;
      }
      const baseline = project.combatBaseline?.mode === 'standard' ? project.combatBaseline[field] : undefined;
      const value = override !== undefined ? override : interval ? interval.values[field] : baseline;
      if (value !== undefined) Object.assign(conditions, { [field]: value });
      reads.push({ actor, field, timeMs: record.timeMs, recordId: record.id, value: value ?? null,
        source: override !== undefined ? 'override' : interval ? 'interval' : baseline !== undefined ? 'preset' : 'unknown', intervalId: interval?.id ?? null,
        ...(override === undefined && !interval && baseline !== undefined ? { provenance: 'preset' as const } : {}) });
    }
    for (const field of combatStateFields) readField(field);
    const result = { conditions, reads };
    cache.set(key, result);
    return result;
  };
}
