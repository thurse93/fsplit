import { MAX_ACTIVE_PARTICIPANTS } from '../domain';
import { MAX_GROUP_NAME_LENGTH, MAX_PARTICIPANT_NAME_LENGTH } from '../domain/types';

export const MIN_GROUP_PARTICIPANTS = 2;
export const MIN_OTHER_PARTICIPANTS = MIN_GROUP_PARTICIPANTS - 1;
export const MAX_OTHER_PARTICIPANTS = MAX_ACTIVE_PARTICIPANTS - 1;

export interface DraftParticipant {
  readonly id: string;
  readonly name: string;
}

export type GroupNameError = 'required' | 'too_long';
export type SelfNameError = 'required' | 'too_long';
export type ParticipantInputError = 'empty' | 'too_long' | 'max_reached';
export type ParticipantsListError = 'min_required' | 'max_exceeded';

export interface NewGroupValidationErrors {
  readonly name?: GroupNameError;
  readonly selfName?: SelfNameError;
  readonly participantInput?: ParticipantInputError;
  readonly participants?: ParticipantsListError;
}

export interface NewGroupSubmissionInput {
  readonly rawName: string;
  readonly rawSelfName: string;
  readonly otherParticipants: readonly DraftParticipant[];
  readonly rawDraftParticipant: string;
}

export interface ValidatedNewGroupSubmission {
  readonly name: string;
  readonly participantNames: readonly string[];
  readonly selfParticipantIndex: 0;
}

export type NewGroupValidationResult =
  | {
      readonly ok: true;
      readonly value: ValidatedNewGroupSubmission;
    }
  | {
      readonly ok: false;
      readonly errors: NewGroupValidationErrors;
    };

export function validateGroupName(rawName: string): GroupNameError | null {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    return 'required';
  }
  if (trimmed.length > MAX_GROUP_NAME_LENGTH) {
    return 'too_long';
  }
  return null;
}

export function validateSelfName(rawSelfName: string): SelfNameError | null {
  const trimmed = rawSelfName.trim();
  if (trimmed.length === 0) {
    return 'required';
  }
  if (trimmed.length > MAX_PARTICIPANT_NAME_LENGTH) {
    return 'too_long';
  }
  return null;
}

export function validateOtherParticipantAddition(
  rawName: string,
  currentOtherCount: number,
): ParticipantInputError | null {
  if (currentOtherCount >= MAX_OTHER_PARTICIPANTS) {
    return 'max_reached';
  }
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    return 'empty';
  }
  if (trimmed.length > MAX_PARTICIPANT_NAME_LENGTH) {
    return 'too_long';
  }
  return null;
}

/**
 * Validates the complete "New group" form submission:
 * - Group name (1..100 chars)
 * - Creator's own name (1..60 chars, becomes participant index 0 / selfParticipantId)
 * - Other participants (1..31 entries, auto-including a valid non-empty draft input)
 */
export function validateNewGroupSubmission(
  input: NewGroupSubmissionInput,
): NewGroupValidationResult {
  const nameError = validateGroupName(input.rawName);
  const selfNameError = validateSelfName(input.rawSelfName);

  const otherNames: string[] = input.otherParticipants.map((p) => p.name.trim());
  let participantInputError: ParticipantInputError | undefined;
  let participantsError: ParticipantsListError | undefined;

  const trimmedDraft = input.rawDraftParticipant.trim();
  if (trimmedDraft.length > 0) {
    const draftError = validateOtherParticipantAddition(
      input.rawDraftParticipant,
      otherNames.length,
    );
    if (draftError) {
      participantInputError = draftError;
    } else {
      otherNames.push(trimmedDraft);
    }
  }

  if (otherNames.length < MIN_OTHER_PARTICIPANTS && !participantInputError) {
    participantsError = 'min_required';
  } else if (otherNames.length > MAX_OTHER_PARTICIPANTS) {
    participantsError = 'max_exceeded';
  }

  if (nameError || selfNameError || participantInputError || participantsError) {
    return {
      ok: false,
      errors: {
        ...(nameError ? { name: nameError } : {}),
        ...(selfNameError ? { selfName: selfNameError } : {}),
        ...(participantInputError ? { participantInput: participantInputError } : {}),
        ...(participantsError ? { participants: participantsError } : {}),
      },
    };
  }

  return {
    ok: true,
    value: {
      name: input.rawName.trim(),
      participantNames: [input.rawSelfName.trim(), ...otherNames],
      selfParticipantIndex: 0,
    },
  };
}
