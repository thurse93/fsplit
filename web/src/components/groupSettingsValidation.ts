import {
  MAX_ACTIVE_PARTICIPANTS,
  MAX_GROUP_NAME_LENGTH,
  MAX_PARTICIPANT_NAME_LENGTH,
} from '../domain';

export const MIN_ACTIVE_PARTICIPANTS = 2;

export type GroupNameValidationError = 'required' | 'too_long';
export type ParticipantNameValidationError = 'required' | 'too_long';
export type AddParticipantValidationError = 'required' | 'too_long' | 'max_reached';
export type ParticipantDeleteBlockReason = 'referenced' | 'min_participants';

export function validateEditedGroupName(rawName: string): GroupNameValidationError | null {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    return 'required';
  }
  if (trimmed.length > MAX_GROUP_NAME_LENGTH) {
    return 'too_long';
  }
  return null;
}

export function validateParticipantName(rawName: string): ParticipantNameValidationError | null {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    return 'required';
  }
  if (trimmed.length > MAX_PARTICIPANT_NAME_LENGTH) {
    return 'too_long';
  }
  return null;
}

export function validateAddParticipant(
  rawName: string,
  currentActiveCount: number,
): AddParticipantValidationError | null {
  if (currentActiveCount >= MAX_ACTIVE_PARTICIPANTS) {
    return 'max_reached';
  }
  return validateParticipantName(rawName);
}

/**
 * Returns the reason a participant cannot be deleted, or null if deletion is allowed.
 * - Participants referenced by at least one active entry cannot be deleted.
 * - Active participant count cannot drop below MIN_ACTIVE_PARTICIPANTS (2).
 */
export function getParticipantDeleteBlockReason(
  participantId: string,
  referencedParticipantIds: ReadonlySet<string>,
  activeParticipantCount: number,
): ParticipantDeleteBlockReason | null {
  if (referencedParticipantIds.has(participantId)) {
    return 'referenced';
  }
  if (activeParticipantCount <= MIN_ACTIVE_PARTICIPANTS) {
    return 'min_participants';
  }
  return null;
}

export function canDeleteParticipant(
  participantId: string,
  referencedParticipantIds: ReadonlySet<string>,
  activeParticipantCount: number,
): boolean {
  return (
    getParticipantDeleteBlockReason(
      participantId,
      referencedParticipantIds,
      activeParticipantCount,
    ) === null
  );
}
