import { describe, expect, it } from 'vitest';
import type { ProjectReaction } from '@leyline/schema';
import { damageVisualAttrs, resolveDamagePresentation } from '../../../../src/web/src/domain/calculator';

function standaloneReaction(family: ProjectReaction['family'], element: ProjectReaction['element']): ProjectReaction {
  return {
    family,
    element,
    triggerActorId: 'a1',
    contributors: [{ actorId: 'a1', qualified: true, crit: 'expected' }],
  };
}

describe('resolveDamagePresentation', () => {
  it('resolves single-element hits without reaction glow', () => {
    expect(resolveDamagePresentation({ element: 'pyro' })).toEqual({ element: 'pyro' });
    expect(resolveDamagePresentation({ element: 'hydro' })).toEqual({ element: 'hydro' });
    expect(resolveDamagePresentation({ element: 'physical' })).toEqual({ element: 'physical' });
  });

  it('pairs amplifying and additive reactions with their partner element glow', () => {
    expect(resolveDamagePresentation({ element: 'pyro', reaction: 'vaporize' })).toEqual({
      element: 'pyro',
      reactionGlow: 'hydro',
    });
    expect(resolveDamagePresentation({ element: 'hydro', reaction: 'vaporize' })).toEqual({
      element: 'hydro',
      reactionGlow: 'pyro',
    });
    expect(resolveDamagePresentation({ element: 'pyro', reaction: 'melt' })).toEqual({
      element: 'pyro',
      reactionGlow: 'cryo',
    });
    expect(resolveDamagePresentation({ element: 'cryo', reaction: 'melt' })).toEqual({
      element: 'cryo',
      reactionGlow: 'pyro',
    });
    expect(resolveDamagePresentation({ element: 'electro', reaction: 'aggravate' })).toEqual({
      element: 'electro',
      reactionGlow: 'dendro',
    });
    expect(resolveDamagePresentation({ element: 'dendro', reaction: 'spread' })).toEqual({
      element: 'dendro',
      reactionGlow: 'electro',
    });
  });

  it('resolves transformative standalone reactions with primary damage element and partner glow', () => {
    expect(resolveDamagePresentation({ standalone: standaloneReaction('swirl', 'pyro') })).toEqual({
      element: 'pyro',
      reactionGlow: 'anemo',
    });
    expect(resolveDamagePresentation({ standalone: standaloneReaction('overloaded', 'pyro') })).toEqual({
      element: 'pyro',
      reactionGlow: 'electro',
    });
    expect(resolveDamagePresentation({ standalone: standaloneReaction('electro-charged', 'electro') })).toEqual({
      element: 'electro',
      reactionGlow: 'hydro',
    });
    expect(resolveDamagePresentation({ standalone: standaloneReaction('hyperbloom', 'dendro') })).toEqual({
      element: 'dendro',
      reactionGlow: 'electro',
    });
    expect(resolveDamagePresentation({ standalone: standaloneReaction('burgeon', 'dendro') })).toEqual({
      element: 'dendro',
      reactionGlow: 'pyro',
    });
    expect(resolveDamagePresentation({ standalone: standaloneReaction('shatter', 'physical') })).toEqual({
      element: 'physical',
      reactionGlow: 'cryo',
    });
  });

  it('maps lunar and stellar reactions to gradient presets both for standalone and direct hits', () => {
    expect(resolveDamagePresentation({ standalone: standaloneReaction('lunar-charged', 'electro') })).toEqual({
      element: 'electro',
      gradient: 'lunar-charged',
    });
    expect(resolveDamagePresentation({ standalone: standaloneReaction('lunar-crystallize', 'geo') })).toEqual({
      element: 'geo',
      gradient: 'lunar-crystallize',
    });
    expect(resolveDamagePresentation({ standalone: standaloneReaction('stellar-swirl', 'anemo') })).toEqual({
      element: 'anemo',
      gradient: 'stellar-swirl',
    });
    expect(resolveDamagePresentation({ element: 'dendro', family: 'lunar-bloom' })).toEqual({
      element: 'dendro',
      gradient: 'lunar-bloom',
    });
    expect(resolveDamagePresentation({ element: 'cryo', family: 'stellar-conduct' })).toEqual({
      element: 'cryo',
      gradient: 'stellar-conduct',
    });
  });

  it('serializes visual descriptors into data attributes', () => {
    expect(damageVisualAttrs({ element: 'pyro', reactionGlow: 'hydro' })).toEqual({
      'data-damage-element': 'pyro',
      'data-damage-gradient': undefined,
      'data-damage-reaction-glow': 'hydro',
    });
    expect(damageVisualAttrs(undefined)).toEqual({});
  });
});
