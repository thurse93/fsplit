import { describe, expect, it } from 'vitest';
import { MAX_GROUP_NAME_LENGTH, MAX_PARTICIPANT_NAME_LENGTH } from '../domain/types';
import {
  MAX_OTHER_PARTICIPANTS,
  validateGroupName,
  validateNewGroupSubmission,
  validateOtherParticipantAddition,
  validateSelfName,
} from './newGroupValidation';

describe('newGroupValidation', () => {
  it('validates group name length bounds after trimming', () => {
    expect(validateGroupName('')).toBe('required');
    expect(validateGroupName('   ')).toBe('required');
    expect(validateGroupName('Italy 2026')).toBeNull();
    expect(validateGroupName('a'.repeat(MAX_GROUP_NAME_LENGTH))).toBeNull();
    expect(validateGroupName('a'.repeat(MAX_GROUP_NAME_LENGTH + 1))).toBe('too_long');
  });

  it('validates required self name length bounds after trimming', () => {
    expect(validateSelfName('')).toBe('required');
    expect(validateSelfName('   ')).toBe('required');
    expect(validateSelfName('Alex')).toBeNull();
    expect(validateSelfName('a'.repeat(MAX_PARTICIPANT_NAME_LENGTH))).toBeNull();
    expect(validateSelfName('a'.repeat(MAX_PARTICIPANT_NAME_LENGTH + 1))).toBe('too_long');
  });

  it('validates other participant additions against length and total 50-participant limit', () => {
    expect(validateOtherParticipantAddition('   ', 0)).toBe('empty');
    expect(validateOtherParticipantAddition('a'.repeat(MAX_PARTICIPANT_NAME_LENGTH + 1), 0)).toBe(
      'too_long',
    );
    expect(validateOtherParticipantAddition('Sam', MAX_OTHER_PARTICIPANTS)).toBe('max_reached');
    expect(validateOtherParticipantAddition('Sam', MAX_OTHER_PARTICIPANTS - 1)).toBeNull();
  });

  it('places self name at index 0 and auto-includes a valid non-empty draft participant on submit', () => {
    const result = validateNewGroupSubmission({
      rawName: '  Weekend Trip  ',
      rawSelfName: '  Alex  ',
      otherParticipants: [],
      rawDraftParticipant: '  Sam  ',
    });

    expect(result).toEqual({
      ok: true,
      value: {
        name: 'Weekend Trip',
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: 0,
      },
    });
  });

  it('rejects submissions with missing group name, missing self name, and no other participants', () => {
    const result = validateNewGroupSubmission({
      rawName: '  ',
      rawSelfName: '  ',
      otherParticipants: [],
      rawDraftParticipant: '',
    });

    expect(result).toEqual({
      ok: false,
      errors: {
        name: 'required',
        selfName: 'required',
        participants: 'min_required',
      },
    });
  });

  it('rejects submissions exceeding 31 other participants (50 total including self)', () => {
    const fortyNine = Array.from({ length: MAX_OTHER_PARTICIPANTS }, (_, i) => ({
      id: `p-${i}`,
      name: `P${i + 1}`,
    }));

    const atLimit = validateNewGroupSubmission({
      rawName: 'Big Trip',
      rawSelfName: 'Alex',
      otherParticipants: fortyNine,
      rawDraftParticipant: '',
    });
    expect(atLimit.ok).toBe(true);
    if (atLimit.ok) {
      expect(atLimit.value.participantNames).toHaveLength(32);
      expect(atLimit.value.selfParticipantIndex).toBe(0);
    }

    const overLimitViaDraft = validateNewGroupSubmission({
      rawName: 'Big Trip',
      rawSelfName: 'Alex',
      otherParticipants: fortyNine,
      rawDraftParticipant: 'Overflow',
    });
    expect(overLimitViaDraft).toEqual({
      ok: false,
      errors: {
        participantInput: 'max_reached',
      },
    });
  });
});
