import { describe, expect, it } from 'vitest';
import { MAX_ACTIVE_PARTICIPANTS } from '../domain';
import { MAX_GROUP_NAME_LENGTH, MAX_PARTICIPANT_NAME_LENGTH } from '../domain/types';
import {
  validateGroupName,
  validateNewGroupSubmission,
  validateParticipantAddition,
} from './newGroupValidation';

describe('newGroupValidation', () => {
  it('validates group name length bounds after trimming', () => {
    expect(validateGroupName('')).toBe('required');
    expect(validateGroupName('   ')).toBe('required');
    expect(validateGroupName('Italy 2026')).toBeNull();
    expect(validateGroupName('a'.repeat(MAX_GROUP_NAME_LENGTH))).toBeNull();
    expect(validateGroupName('a'.repeat(MAX_GROUP_NAME_LENGTH + 1))).toBe('too_long');
  });

  it('validates participant additions against length and max participant limit', () => {
    expect(validateParticipantAddition('   ', 0)).toBe('empty');
    expect(validateParticipantAddition('a'.repeat(MAX_PARTICIPANT_NAME_LENGTH + 1), 0)).toBe(
      'too_long',
    );
    expect(validateParticipantAddition('Alex', MAX_ACTIVE_PARTICIPANTS)).toBe('max_reached');
    expect(validateParticipantAddition('Alex', 1)).toBeNull();
  });

  it('automatically includes a valid non-empty draft participant on submit', () => {
    const result = validateNewGroupSubmission({
      rawName: '  Weekend Trip  ',
      participants: [{ id: 'p1', name: 'Alex' }],
      rawDraftParticipant: '  Sam  ',
      selfParticipantId: 'p1',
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

  it('rejects submissions with fewer than 2 participants and missing group name', () => {
    const result = validateNewGroupSubmission({
      rawName: '  ',
      participants: [{ id: 'p1', name: 'Alex' }],
      rawDraftParticipant: '',
      selfParticipantId: null,
    });

    expect(result).toEqual({
      ok: false,
      errors: {
        name: 'required',
        participants: 'min_required',
      },
    });
  });

  it('omits selfParticipantIndex when no participant is marked as self', () => {
    const result = validateNewGroupSubmission({
      rawName: 'Dinner',
      participants: [
        { id: 'p1', name: 'Alex' },
        { id: 'p2', name: 'Sam' },
      ],
      rawDraftParticipant: '',
      selfParticipantId: null,
    });

    expect(result).toEqual({
      ok: true,
      value: {
        name: 'Dinner',
        participantNames: ['Alex', 'Sam'],
      },
    });
  });
});
