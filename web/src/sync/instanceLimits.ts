import { parseMetaLimits } from './apiClient';
import type { InstanceLimits } from './engine';

export const UNKNOWN_INSTANCE_LIMITS: InstanceLimits = {
  groupTtlDays: null,
  groupMaxEvents: null,
};

/**
 * Parses the JSON-serialized limits cached in `appState`.
 */
export function parseStoredInstanceLimits(raw: string | undefined): InstanceLimits {
  if (!raw) {
    return UNKNOWN_INSTANCE_LIMITS;
  }

  try {
    return parseMetaLimits(JSON.parse(raw) as unknown);
  } catch {
    return UNKNOWN_INSTANCE_LIMITS;
  }
}
