import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { decryptEvent } from '../crypto';
import { DomainError, type DomainEventPayload } from '../domain';
import { FsplitStorage, openFsplitStorage } from '../storage';
import { FsplitApiClient, SyncEngine } from './index';

describe('SyncEngine write-path validation & metadata patching', () => {
  const unusedApi: FsplitApiClient = {
    async createGroup() {
      throw new Error('Unexpected createGroup call');
    },
    async listEvents() {
      throw new Error('Unexpected listEvents call');
    },
    async appendEvents() {
      throw new Error('Unexpected appendEvents call');
    },
    async fetchMeta() {
      throw new Error('Unexpected fetchMeta call');
    },
  };

  let storage: FsplitStorage | undefined;

  afterEach(() => {
    storage?.close();
    storage = undefined;
  });

  it('rejects invalid payloads fail-fast before encryption, outbox write, or cachedName change', async () => {
    storage = await openFsplitStorage(`fsplit-wp02-${crypto.randomUUID()}`);
    let idCalls = 0;
    const engine = new SyncEngine({
      storage,
      api: unusedApi,
      generateId: () => {
        idCalls += 1;
        return `00000000-0000-4000-8000-${String(idCalls).padStart(12, '0')}`;
      },
    });

    const created = await engine.createLocalGroup({
      name: 'Original Trip',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });

    const outboxCountBefore = await storage.countOutboxEvents(created.group.groupId);
    const idCallsBefore = idCalls;

    // Mix a valid group.meta.update with an invalid payload to verify atomicity / fail-fast.
    const invalidBatch: readonly DomainEventPayload[] = [
      { type: 'group.meta.update', data: { name: 'Should Not Persist' } },
      { type: 'group.meta.update', data: { name: '   ' } },
    ];

    let caught: unknown;
    try {
      await engine.enqueueGroupEvents(created.group.groupId, invalidBatch, 0);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DomainError);
    expect((caught as DomainError).code).toBe('invalid_event_payload');

    // No event IDs were generated (nothing reached encryptEvent) and storage remained untouched.
    expect(idCalls).toBe(idCallsBefore);
    expect(await storage.countOutboxEvents(created.group.groupId)).toBe(outboxCountBefore);
    const storedGroup = await storage.getGroup(created.group.groupId);
    expect(storedGroup?.cachedName).toBe('Original Trip');
  });

  it('rejects invalid entry.upsert payloads before touching IndexedDB', async () => {
    storage = await openFsplitStorage(`fsplit-wp02-${crypto.randomUUID()}`);
    const engine = new SyncEngine({ storage, api: unusedApi });

    const created = await engine.createLocalGroup({
      name: 'Dinner Club',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });

    const outboxCountBefore = await storage.countOutboxEvents(created.group.groupId);

    const invalidExpense: DomainEventPayload = {
      type: 'entry.upsert',
      data: {
        entryId: crypto.randomUUID(),
        kind: 'expense',
        description: 'Zero amount expense',
        date: '2026-08-02',
        amount: 0,
        payers: [{ participantId: created.group.selfParticipantId ?? 'p1', amount: 0 }],
        split: {
          mode: 'equal',
          participants: [{ participantId: created.group.selfParticipantId ?? 'p1' }],
        },
        updatedAt: '2026-08-02T12:00:00Z',
      },
    };

    await expect(
      engine.enqueueGroupEvent(created.group.groupId, invalidExpense, 0),
    ).rejects.toMatchObject({
      name: 'DomainError',
      code: 'invalid_event_payload',
    });

    expect(await storage.countOutboxEvents(created.group.groupId)).toBe(outboxCountBefore);
  });

  it('persists identical normalized values in both encrypted outbox payload and cachedName patch', async () => {
    storage = await openFsplitStorage(`fsplit-wp02-${crypto.randomUUID()}`);
    const engine = new SyncEngine({ storage, api: unusedApi });

    const created = await engine.createLocalGroup({
      name: '  Italy 2026  ',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['  Alex  ', '  Sam  '],
      selfParticipantIndex: 0,
    });

    expect(created.group.cachedName).toBe('Italy 2026');
    expect(created.state.name).toBe('Italy 2026');
    expect(created.state.activeParticipants.map((p) => p.name)).toEqual(['Alex', 'Sam']);

    const enqueued = await engine.enqueueGroupEvents(
      created.group.groupId,
      [
        { type: 'group.meta.update', data: { name: '  First Rename  ' } },
        { type: 'group.meta.update', data: { name: '  Toskana 2026  ' } },
      ],
      0,
    );

    expect(enqueued).toHaveLength(2);
    const secondEnvelope = enqueued[1];
    if (!secondEnvelope) {
      throw new Error('Expected second enqueued outbox envelope.');
    }

    const decryptedPayload = await decryptEvent(created.keys, secondEnvelope);
    expect(decryptedPayload).toEqual({
      type: 'group.meta.update',
      data: { name: 'Toskana 2026' },
    });

    const storedGroup = await storage.getGroup(created.group.groupId);
    expect(storedGroup?.cachedName).toBe('Toskana 2026');
  });

  it('does not alter cachedName when enqueuing non-metadata events', async () => {
    storage = await openFsplitStorage(`fsplit-wp02-${crypto.randomUUID()}`);
    const engine = new SyncEngine({ storage, api: unusedApi });

    const created = await engine.createLocalGroup({
      name: 'Weekend Cabin',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });

    const enqueued = await engine.enqueueGroupEvent(
      created.group.groupId,
      {
        type: 'participant.upsert',
        data: {
          participantId: crypto.randomUUID(),
          name: '  Chris  ',
        },
      },
      0,
    );

    const decryptedPayload = await decryptEvent(created.keys, enqueued);
    expect(decryptedPayload).toMatchObject({
      type: 'participant.upsert',
      data: { name: 'Chris' },
    });

    const storedGroup = await storage.getGroup(created.group.groupId);
    expect(storedGroup?.cachedName).toBe('Weekend Cabin');
  });

  it('validates createLocalGroup inputs fail-fast without persisting anything on invalid data', async () => {
    storage = await openFsplitStorage(`fsplit-wp02-${crypto.randomUUID()}`);
    const engine = new SyncEngine({ storage, api: unusedApi });

    await expect(
      engine.createLocalGroup({
        name: '   ',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: 0,
      }),
    ).rejects.toMatchObject({
      name: 'DomainError',
      code: 'invalid_event_payload',
    });

    await expect(
      engine.createLocalGroup({
        name: 'Valid Group',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', '   '],
        selfParticipantIndex: 0,
      }),
    ).rejects.toMatchObject({
      name: 'DomainError',
      code: 'invalid_event_payload',
    });

    expect(await storage.listGroups()).toHaveLength(0);
  });
});
