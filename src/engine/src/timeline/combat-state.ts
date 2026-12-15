import { actorConditions, combatStateFields, createFieldPresenceReader, DEFAULT_COMBAT_BASELINE, type CombatConditions, type CombatStateField, type CombatStateRead, type Project } from '@leyline/schema';

type RecordEntry = Pick<Project['timeline'][number], 'actor' | 'id' | 'timeMs' | 'kind' | 'damage'> & { order?: number };

/** Build a per-run index. All overrides must already pass projectSchema. */
export function createCombatStateReader(project: Project) {
  const presence = createFieldPresenceReader(project);
  const cache = new Map<string, { conditions: CombatConditions; reads: CombatStateRead[] }>();
  return (actor: string, record: RecordEntry) => {
    const key = JSON.stringify([actor, record.id, record.timeMs, record.order]);
    const cached = cache.get(key);
    if (cached) return cached;
    const conditions: CombatConditions = {};
    const reads: CombatStateRead[] = [];
    function readField(field: CombatStateField) {
      const override = record.kind === 'damage' ? actorConditions(record.damage?.facts, actor)[field] : undefined;
      if (field === 'onField') {
        const state = presence(actor, record.timeMs, record.order, false, record.damage?.facts);
        if (state) conditions.onField = state.value;
        reads.push({ actor, field, timeMs: record.timeMs, recordId: record.id, value: state?.value ?? null,
          source: state?.source === 'default' ? 'preset' : state?.source ?? 'unknown',
          intervalId: null,
          ...(state?.source === 'default' ? { provenance: 'preset' as const } : {}),
          ...(state?.source === 'switch' ? { sourceEventId: state.id } : {}) });
        return;
      }
      const baseline = project.combatBaseline?.[field] ?? DEFAULT_COMBAT_BASELINE[field];
      const value = override !== undefined ? override : baseline;
      if (value !== undefined) Object.assign(conditions, { [field]: value });
      reads.push({ actor, field, timeMs: record.timeMs, recordId: record.id, value: value ?? null,
        source: override !== undefined ? 'override' : 'preset', intervalId: null,
        ...(override === undefined ? { provenance: 'preset' as const } : {}) });
    }
    for (const field of combatStateFields) readField(field);
    const result = { conditions, reads };
    cache.set(key, result);
    return result;
  };
}
