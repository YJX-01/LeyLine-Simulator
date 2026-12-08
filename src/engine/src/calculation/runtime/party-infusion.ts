import { partyInfusionFact, selectedPartyInfusion, type CombatContext, type CombatFrame, type StructuredBuild, type findBuildHit } from '@leyline/schema';
import { absorbedElements, resolveHitElement } from '@leyline/schema/hit-bindings';
import { evaluateCombatBindings } from './context';
import type { CompiledCalculation } from '../core/compile';

type Hit = NonNullable<ReturnType<typeof findBuildHit>>['hit'];

export function resolveCombatHitElement(program: CompiledCalculation, context: CombatContext, frame: CombatFrame,
  hit: Hit, family: string, normalTalent: boolean, build: StructuredBuild | undefined, builds: Iterable<StructuredBuild>) {
  let infused: boolean | undefined;
  if (hit.infusion?.minConstellation && (build?.constellation ?? 0) < hit.infusion.minConstellation) infused = false;
  else if (hit.infusion) {
    const read = evaluateCombatBindings(program, context, { infused: { kind: 'fact', scope: 'owner', key: hit.infusion.fact, type: { kind: 'boolean' } } }, frame).outputs.infused;
    if (read?.state === 'known' && read.value.kind === 'boolean') infused = read.value.value;
    else if (context.defaultResolution) infused = false;
  }
  const observed = context.events.find(event => event.id === frame.eventId)?.facts;
  const readFact = (key: string) => (frame.facts[key] ?? observed?.[key])?.value;
  const partyElement = normalTalent && family === 'ordinary' ? selectedPartyInfusion(hit, build?.weapon?.weaponType, builds, readFact(partyInfusionFact), infused) : undefined;
  const teamElements = context.actors.map(actor => actor.identity?.element);
  let elementFact = hit.elementBy ? readFact(hit.elementBy) : undefined;
  if (context.defaultResolution && hit.elementBy && elementFact == null) {
    if (hit.elementBy === 'absorbedElement') {
      const allyElements = context.actors.filter(actor => actor.id !== frame.ownerId).map(actor => actor.identity?.element);
      elementFact = { kind: 'enum', value: absorbedElements.find(element => allyElements.includes(element)) ?? 'none' };
    } else if (hit.elementBy === 'strikingHand') {
      elementFact = { kind: 'enum', value: 'left' };
    }
  }
  const resolved = resolveHitElement(hit, elementFact, teamElements, infused, partyElement);
  const finalElement: ReturnType<typeof resolveHitElement> = context.defaultResolution && resolved.missing
    ? {
      element: resolved.missing === 'partyPriorityElement'
        ? absorbedElements.find(element => teamElements.includes(element)) ?? hit.element
        : resolved.element,
    }
    : resolved;
  return { ...finalElement, missingInfusion: infused === undefined ? hit.infusion?.fact : undefined };
}
