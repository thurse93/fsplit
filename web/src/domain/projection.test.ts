import { describe, expect, it } from 'vitest';
import {
  applyConfirmedEventsToProjection,
  createInitialProjectionSnapshot,
  finalizeGroupProjection,
  isValidGroupProjectionSnapshot,
  projectGroupState,
  PROJECTION_VERSION,
  type ConfirmedDomainEvent,
  type PendingDomainEvent,
} from './index';

describe('incremental projection snapshot', () => {
  it('matches full projectGroupState across all event types, LWW, participant deletion conflict, and sequence gaps', () => {
    const confirmedBatch1: ConfirmedDomainEvent[] = [
      {
        seq: 1,
        eventId: 'ev-1',
        payload: {
          type: 'group.init',
          data: {
            name: 'Italy Trip',
            currencyCode: 'EUR',
            minorUnitDigits: 2,
            createdAt: '2026-08-01T10:00:00Z',
          },
        },
      },
      {
        seq: 2,
        eventId: 'ev-2',
        payload: {
          type: 'participant.upsert',
          data: { participantId: 'p-alice', name: 'Alice' },
        },
      },
      {
        seq: 3,
        eventId: 'ev-3',
        payload: {
          type: 'participant.upsert',
          data: { participantId: 'p-bob', name: 'Bob' },
        },
      },
      {
        seq: 4,
        eventId: 'ev-4',
        payload: {
          type: 'participant.upsert',
          data: { participantId: 'p-cara', name: 'Cara' },
        },
      },
      {
        seq: 5,
        eventId: 'ev-5',
        payload: {
          type: 'entry.upsert',
          data: {
            entryId: 'e-1',
            kind: 'expense',
            description: 'Dinner',
            date: '2026-08-02',
            amount: 3000,
            payers: [{ participantId: 'p-alice', amount: 3000 }],
            split: {
              mode: 'equal',
              participants: [
                { participantId: 'p-alice' },
                { participantId: 'p-bob' },
                { participantId: 'p-cara' },
              ],
            },
            updatedAt: '2026-08-02T19:00:00Z',
          },
        },
      },
      {
        seq: 6,
        eventId: 'ev-6',
        payload: {
          type: 'group.meta.update',
          data: { name: 'Tuscany 2026' },
        },
      },
    ];

    // Gap at seq 7 simulates a skipped unsupported_version or corrupt server envelope.
    const confirmedBatch2: ConfirmedDomainEvent[] = [
      {
        seq: 8,
        eventId: 'ev-8',
        payload: {
          type: 'entry.upsert',
          data: {
            entryId: 'e-1',
            kind: 'expense',
            description: 'Dinner (updated)',
            date: '2026-08-02',
            amount: 4500,
            payers: [{ participantId: 'p-alice', amount: 4500 }],
            split: {
              mode: 'exact',
              participants: [
                { participantId: 'p-alice', amount: 1500 },
                { participantId: 'p-bob', amount: 1500 },
                { participantId: 'p-cara', amount: 1500 },
              ],
            },
            updatedAt: '2026-08-02T20:00:00Z',
          },
        },
      },
      {
        seq: 9,
        eventId: 'ev-9',
        payload: {
          type: 'participant.delete',
          data: { participantId: 'p-cara' },
        },
      },
      {
        seq: 10,
        eventId: 'ev-10',
        payload: {
          type: 'entry.upsert',
          data: {
            entryId: 's-1',
            kind: 'settlement',
            date: '2026-08-03',
            fromParticipantId: 'p-bob',
            toParticipantId: 'p-alice',
            amount: 500,
            note: 'Cash',
            updatedAt: '2026-08-03T09:00:00Z',
          },
        },
      },
      {
        seq: 11,
        eventId: 'ev-11',
        payload: {
          type: 'entry.upsert',
          data: {
            entryId: 'e-temp',
            kind: 'expense',
            description: 'Deleted coffee',
            date: '2026-08-03',
            amount: 600,
            payers: [{ participantId: 'p-bob', amount: 600 }],
            split: {
              mode: 'equal',
              participants: [{ participantId: 'p-alice' }, { participantId: 'p-bob' }],
            },
            updatedAt: '2026-08-03T10:00:00Z',
          },
        },
      },
      {
        seq: 12,
        eventId: 'ev-12',
        payload: {
          type: 'entry.delete',
          data: { entryId: 'e-temp' },
        },
      },
    ];

    const pendingOutbox: PendingDomainEvent[] = [
      {
        localOrder: 1,
        eventId: 'out-1',
        payload: {
          type: 'entry.upsert',
          data: {
            entryId: 'e-outbox',
            kind: 'expense',
            description: 'Tickets',
            date: '2026-08-04',
            amount: 1000,
            payers: [{ participantId: 'p-bob', amount: 1000 }],
            split: {
              mode: 'shares',
              participants: [
                { participantId: 'p-alice', shares: 1 },
                { participantId: 'p-cara', shares: 2 },
              ],
            },
            updatedAt: '2026-08-04T08:00:00Z',
          },
        },
      },
      {
        localOrder: 2,
        eventId: 'out-2',
        payload: {
          type: 'participant.upsert',
          data: { participantId: 'p-bob', name: 'Bobby' },
        },
      },
    ];

    const snap1 = applyConfirmedEventsToProjection(
      createInitialProjectionSnapshot(),
      confirmedBatch1,
      7,
    );
    expect(snap1.projectedSeq).toBe(7);

    // Re-passing older confirmed events (seq <= projectedSeq) must be ignored.
    const snap2 = applyConfirmedEventsToProjection(
      snap1,
      [...confirmedBatch1, ...confirmedBatch2],
      12,
    );
    expect(snap2.projectedSeq).toBe(12);

    const snap2BeforeFinalize = structuredClone(snap2);
    const incrementalState = finalizeGroupProjection(snap2, pendingOutbox);
    const fullState = projectGroupState([...confirmedBatch1, ...confirmedBatch2], pendingOutbox);

    // Finalizing with pending outbox events must never mutate the confirmed snapshot.
    expect(snap2).toEqual(snap2BeforeFinalize);

    expect(incrementalState.initialized).toBe(fullState.initialized);
    expect(incrementalState.name).toBe(fullState.name);
    expect(incrementalState.currencyCode).toBe(fullState.currencyCode);
    expect(incrementalState.minorUnitDigits).toBe(fullState.minorUnitDigits);
    expect(incrementalState.createdAt).toBe(fullState.createdAt);
    expect(incrementalState.entries).toEqual(fullState.entries);
    expect(incrementalState.activeParticipants).toEqual(fullState.activeParticipants);
    expect(incrementalState.visibleParticipants).toEqual(fullState.visibleParticipants);
    expect(Array.from(incrementalState.participantsById.entries())).toEqual(
      Array.from(fullState.participantsById.entries()),
    );
    expect(Array.from(incrementalState.referencedParticipantIds)).toEqual(
      Array.from(fullState.referencedParticipantIds),
    );
    expect(incrementalState.totalExpenses).toBe(fullState.totalExpenses);
    expect(incrementalState.balances).toEqual(fullState.balances);
    expect(incrementalState.settlements).toEqual(fullState.settlements);
    expect(incrementalState.participantsById.get('p-cara')?.deleted).toBe(true);
    expect(incrementalState.visibleParticipants.some((p) => p.participantId === 'p-cara')).toBe(
      true,
    );
  });

  it('validates persisted projection snapshots strictly against PROJECTION_VERSION', () => {
    const valid = createInitialProjectionSnapshot();
    expect(isValidGroupProjectionSnapshot(valid)).toBe(true);
    expect(isValidGroupProjectionSnapshot(null)).toBe(false);
    expect(
      isValidGroupProjectionSnapshot({ ...valid, projectionVersion: PROJECTION_VERSION + 1 }),
    ).toBe(false);
    expect(isValidGroupProjectionSnapshot({ ...valid, projectedSeq: -1 })).toBe(false);
    expect(isValidGroupProjectionSnapshot({ ...valid, minorUnitDigits: 9 })).toBe(false);
    expect(isValidGroupProjectionSnapshot({ ...valid, participants: 'not-an-array' })).toBe(false);
  });
});
