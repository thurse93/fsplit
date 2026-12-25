import { describe, expect, it } from 'vitest';
import {
  MAX_ACTIVE_PARTICIPANTS,
  MAX_GROUP_NAME_LENGTH,
  MAX_PARTICIPANT_NAME_LENGTH,
} from '../domain';
import {
  MIN_ACTIVE_PARTICIPANTS,
  canDeleteParticipant,
  getParticipantDeleteBlockReason,
  validateAddParticipant,
  validateEditedGroupName,
  validateParticipantName,
} from './groupSettingsValidation';

describe('groupSettingsValidation', () => {
  it('validates group name bounds and trimming', () => {
    expect(validateEditedGroupName('   ')).toBe('required');
    expect(validateEditedGroupName('a'.repeat(MAX_GROUP_NAME_LENGTH + 1))).toBe('too_long');
    expect(validateEditedGroupName('  Urlaub 2026  ')).toBeNull();
  });

  it('validates participant names for rename and self-add', () => {
    expect(validateParticipantName('')).toBe('required');
    expect(validateParticipantName('a'.repeat(MAX_PARTICIPANT_NAME_LENGTH + 1))).toBe('too_long');
    expect(validateParticipantName('Alex')).toBeNull();
  });

  it('enforces the 50 active participant limit before name validation', () => {
    expect(validateAddParticipant('Alex', MAX_ACTIVE_PARTICIPANTS)).toBe('max_reached');
    expect(validateAddParticipant('', MAX_ACTIVE_PARTICIPANTS)).toBe('max_reached');
    expect(validateAddParticipant('Alex', MAX_ACTIVE_PARTICIPANTS - 1)).toBeNull();
    expect(validateAddParticipant('   ', 3)).toBe('required');
  });

  it('blocks deleting referenced participants and enforces minimum active participant count', () => {
    const referenced = new Set(['p1']);

    expect(getParticipantDeleteBlockReason('p1', referenced, 4)).toBe('referenced');
    expect(canDeleteParticipant('p1', referenced, 4)).toBe(false);

    expect(getParticipantDeleteBlockReason('p2', referenced, 3)).toBeNull();
    expect(canDeleteParticipant('p2', referenced, 3)).toBe(true);

    expect(getParticipantDeleteBlockReason('p2', referenced, MIN_ACTIVE_PARTICIPANTS)).toBe(
      'min_participants',
    );
    expect(canDeleteParticipant('p2', referenced, MIN_ACTIVE_PARTICIPANTS)).toBe(false);

    expect(getParticipantDeleteBlockReason('p2', referenced, 1)).toBe('min_participants');
    expect(getParticipantDeleteBlockReason('p1', referenced, MIN_ACTIVE_PARTICIPANTS)).toBe(
      'referenced',
    );
  });
});
