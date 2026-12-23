import { MAX_ACTIVE_PARTICIPANTS } from '../domain';
import {
  MAX_GROUP_NAME_LENGTH,
  MAX_PARTICIPANT_NAME_LENGTH,
  MIN_GROUP_NAME_LENGTH,
  MIN_PARTICIPANT_NAME_LENGTH,
} from '../domain/types';

export const MIN_GROUP_PARTICIPANTS = 2;

export interface DraftParticipant {
  readonly id: string;
  readonly name: string;
}

export type GroupNameError = 'required' | 'too_long';
export type ParticipantInputError = 'empty' | 'too_long' | 'max_reached';
export type ParticipantsSectionError = 'min_required' | 'max_exceeded';

export interface NewGroupValidationErrors {
  readonly name?: GroupNameError;
  readonly participantInput?: ParticipantInputError;
  readonly participants?: ParticipantsSectionError;
}

export interface ValidatedNewGroupDraft {
  readonly name: string;
  readonly participantNames: readonly string[];
  readonly selfParticipantIndex?: number;
}

export type NewGroupValidationResult =
  | { readonly ok: true; readonly value: ValidatedNewGroupDraft }
  | { readonly ok: false; readonly errors: NewGroupValidationErrors };

/**
 * Validates the group name field (1..100 trimmed characters).
 */
export function validateGroupName(rawName: string): GroupNameError | null {
  const trimmed = rawName.trim();
  if (trimmed.length < MIN_GROUP_NAME_LENGTH) {
    return 'required';
  }
  if (trimmed.length > MAX_GROUP_NAME_LENGTH) {
    return 'too_long';
  }
  return null;
}

/**
 * Validates a single participant name before adding it to the list.
 */
export function validateParticipantAddition(
  rawName: string,
  currentCount: number,
): ParticipantInputError | null {
  if (currentCount >= MAX_ACTIVE_PARTICIPANTS) {
    return 'max_reached';
  }
  const trimmed = rawName.trim();
  if (trimmed.length < MIN_PARTICIPANT_NAME_LENGTH) {
    return 'empty';
  }
  if (trimmed.length > MAX_PARTICIPANT_NAME_LENGTH) {
    return 'too_long';
  }
  return null;
}

/**
 * Validates the complete "New group" form on submission.
 * If the participant text field still contains a non-empty valid draft name,
 * it is included automatically so mobile users do not lose their last typed name.
 */
export function validateNewGroupSubmission(input: {
  readonly rawName: string;
  readonly participants: readonly DraftParticipant[];
  readonly rawDraftParticipant: string;
  readonly selfParticipantId: string | null;
}): NewGroupValidationResult {
  const errors: {
    name?: GroupNameError;
    participantInput?: ParticipantInputError;
    participants?: ParticipantsSectionError;
  } = {};

  const nameError = validateGroupName(input.rawName);
  if (nameError) {
    errors.name = nameError;
  }

  const trimmedDraft = input.rawDraftParticipant.trim();
  const resolvedParticipants: DraftParticipant[] = [...input.participants];

  if (trimmedDraft.length > 0) {
    if (trimmedDraft.length > MAX_PARTICIPANT_NAME_LENGTH) {
      errors.participantInput = 'too_long';
    } else if (resolvedParticipants.length >= MAX_ACTIVE_PARTICIPANTS) {
      errors.participantInput = 'max_reached';
    } else {
      resolvedParticipants.push({ id: '__draft__', name: trimmedDraft });
    }
  }

  if (resolvedParticipants.length < MIN_GROUP_PARTICIPANTS) {
    errors.participants = 'min_required';
  } else if (resolvedParticipants.length > MAX_ACTIVE_PARTICIPANTS) {
    errors.participants = 'max_exceeded';
  }

  if (errors.name || errors.participantInput || errors.participants) {
    return { ok: false, errors };
  }

  const selfIndex =
    input.selfParticipantId !== null
      ? resolvedParticipants.findIndex((p) => p.id === input.selfParticipantId)
      : -1;

  return {
    ok: true,
    value: {
      name: input.rawName.trim(),
      participantNames: resolvedParticipants.map((p) => p.name.trim()),
      ...(selfIndex >= 0 ? { selfParticipantIndex: selfIndex } : {}),
    },
  };
}
