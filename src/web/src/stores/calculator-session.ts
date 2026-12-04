import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';
import type { AxisResponse, Build, DamageCalculatorDocument, Project, StatKey } from '@leyline/schema';
import type { TeamConfigurationRef } from '../domain/account/team-members';
import type { CalculatorBuff } from '../domain/calculator/buffs';

export interface CalculatorSessionSnapshot {
  revision: number;
  accountId: string;
  document: DamageCalculatorDocument;
  selectedLabel: string;
  roleName?: string;
  teamName?: string;
  standalone?: Project['timeline'][number]['reactionEvent'];
  buffs: readonly CalculatorBuff[];
  criticalPoint?: AxisResponse['result']['points'][number];
  expectedPoint?: AxisResponse['result']['points'][number];
  baselineCriticalPoint?: AxisResponse['result']['points'][number];
  baselineExpectedPoint?: AxisResponse['result']['points'][number];
  working: boolean;
  effectiveStats: readonly StatKey[];
  linkedConfiguration?: TeamConfigurationRef;
  applyBuild?: (build: Build) => void;
}

/** Bridge the active calculator draft to analysis pages as a read-only session snapshot. */
export const useCalculatorSessionStore = defineStore('calculator-session', () => {
  const snapshot = shallowRef<CalculatorSessionSnapshot | undefined>();
  const revision = ref(0);
  let sequence = 0;

  function publish(data: Omit<CalculatorSessionSnapshot, 'revision'>) {
    const nextRevision = ++sequence;
    revision.value = nextRevision;
    snapshot.value = { ...data, revision: nextRevision };
  }

  function clear() {
    snapshot.value = undefined;
  }

  return { snapshot, revision, publish, clear };
});
