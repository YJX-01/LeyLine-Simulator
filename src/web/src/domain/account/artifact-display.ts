import type { AccountArtifact, ArtifactItem } from '@leyline/schema';
import { accountSlotLabels } from './account';
import { clonePlain } from '../shared/clone';

export interface DisplayArtifactOptions {
  id?: string;
  inventoryId?: null;
  rollSource?: AccountArtifact['rollSource'];
}

/** Convert an engine/projection ArtifactItem snapshot into an AccountArtifact display record without side effects. */
export function artifactItemToDisplayArtifact(
  item: ArtifactItem,
  setName?: string,
  options?: DisplayArtifactOptions,
): AccountArtifact {
  const real = clonePlain(item);
  const resolvedSetName = setName?.trim() || real.setId;
  const slotLabel = accountSlotLabels[real.slot];
  const hasRecordedRolls = real.substats.length > 0 && real.substats.every(sub => sub.rolls !== undefined);
  const rollSource = options?.rollSource ?? (hasRecordedRolls ? 'manual' : undefined);
  return {
    id: options?.id ?? `preview:${real.setId}:${real.slot}:${real.level}`,
    inventoryId: options && 'inventoryId' in options ? options.inventoryId : null,
    name: `${resolvedSetName} ${slotLabel}`,
    slot: real.slot,
    attack: 0,
    ...(rollSource ? { rollSource } : {}),
    real,
  };
}
