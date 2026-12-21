import {
  definitionKey,
  type CombatContext,
  type CombatFrame,
  type DefinitionRef,
  type Value,
} from '@leyline/schema';
import type { TraceOrigin } from '../core/session';

export const emptyDeps: string[] = [];
export const emptyReasons: string[] = [];
export const emptyInputs: Record<string, Value | null> = Object.freeze({});
export const emptyExcluded = new Set<string>();

/** Runtime-wide singleton WeakMap caches keyed by definition object identity. */
const defKeyCache = new WeakMap<DefinitionRef, string>();
const defPartKeyCache = new WeakMap<DefinitionRef, string>();
const originCache = new WeakMap<object, TraceOrigin>();

export const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

export const firstOwn = <T>(primary: Record<string, T>, secondary: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(primary, key) ? primary[key] : own(secondary, key);

export const part = (value: string | null | undefined): string =>
  value == null ? '-' : `${value.length}:${value}`;

export const fastDefinitionKey = (reference: DefinitionRef): string => {
  let key = defKeyCache.get(reference);
  if (key === undefined) {
    key = definitionKey(reference);
    defKeyCache.set(reference, key);
  }
  return key;
};

export const fastDefinitionPartKey = (reference: DefinitionRef): string => {
  let cached = defPartKeyCache.get(reference);
  if (cached === undefined) {
    cached = part(fastDefinitionKey(reference));
    defPartKeyCache.set(reference, cached);
  }
  return cached;
};

export const originOf = (definition: { identity: DefinitionRef; sources: string[] }, pointer = ''): TraceOrigin => {
  if (pointer === '') {
    let cached = originCache.get(definition);
    if (!cached) {
      cached = { definition, pointer: '' };
      originCache.set(definition, cached);
    }
    return cached;
  }
  return { definition, pointer };
};

export const subjectKey = (subject: CombatContext['factIntervals'][number]['subject'], key: string): string =>
  subject.kind === 'actor' ? `a:${part(subject.id)}:${part(key)}`
    : subject.kind === 'target' ? `g:${part(subject.id)}:${part(key)}`
      : subject.kind === 'team' ? `t:${part(key)}` : `e:${part(key)}`;

export const stateFrameKey = (
  subject: CombatContext['factIntervals'][number]['subject'],
  key: string,
  eventId: string,
  phase: CombatFrame['phase'],
): string => `${subjectKey(subject, key)}|${part(eventId)}|${phase}`;
