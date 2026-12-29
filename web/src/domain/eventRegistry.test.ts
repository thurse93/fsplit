import { describe, expect, it } from 'vitest';
import {
  DOMAIN_EVENT_REGISTRY,
  isKnownDomainEventType,
  type DomainEventRegistry,
} from './eventRegistry';
import {
  parseDomainEventPayload,
  parseEntryDeleteData,
  projectGroupState,
  DomainError,
  extractGroupMetadataPatch,
  validateDomainEventPayload,
} from './index';

describe('parseEntryDeleteData', () => {
  it('parses and trims a valid entryId while ignoring extra fields', () => {
    expect(parseEntryDeleteData({ entryId: '  entry-1  ', extraField: true })).toEqual({
      entryId: 'entry-1',
    });
  });

  it('rejects non-objects, missing fields, blank strings, and overlong IDs', () => {
    expect(parseEntryDeleteData(null)).toBeNull();
    expect(parseEntryDeleteData(undefined)).toBeNull();
    expect(parseEntryDeleteData('entry-1')).toBeNull();
    expect(parseEntryDeleteData(['entry-1'])).toBeNull();
    expect(parseEntryDeleteData({})).toBeNull();
    expect(parseEntryDeleteData({ entryId: 123 })).toBeNull();
    expect(parseEntryDeleteData({ entryId: '   ' })).toBeNull();
    expect(parseEntryDeleteData({ entryId: 'a'.repeat(129) })).toBeNull();
  });
});

describe('parseDomainEventPayload', () => {
  it('parses and normalizes every supported v1 event type', () => {
    expect(
      parseDomainEventPayload({
        type: 'group.init',
        data: {
          name: '  Ski Trip  ',
          currencyCode: 'EUR',
          minorUnitDigits: 2,
          createdAt: ' 2026-01-10T12:00:00Z ',
        },
      }),
    ).toEqual({
      type: 'group.init',
      data: {
        name: 'Ski Trip',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        createdAt: '2026-01-10T12:00:00Z',
      },
    });

    expect(
      parseDomainEventPayload({
        type: 'group.meta.update',
        data: { name: '  Alps 2026  ' },
      }),
    ).toEqual({
      type: 'group.meta.update',
      data: { name: 'Alps 2026' },
    });

    expect(
      parseDomainEventPayload({
        type: 'participant.upsert',
        data: { participantId: ' p1 ', name: ' Alice ' },
      }),
    ).toEqual({
      type: 'participant.upsert',
      data: { participantId: 'p1', name: 'Alice' },
    });

    expect(
      parseDomainEventPayload({
        type: 'participant.delete',
        data: { participantId: ' p1 ' },
      }),
    ).toEqual({
      type: 'participant.delete',
      data: { participantId: 'p1' },
    });

    expect(
      parseDomainEventPayload({
        type: 'entry.upsert',
        data: {
          entryId: ' e1 ',
          kind: 'expense',
          description: '  Dinner  ',
          date: '2026-01-10',
          amount: 2500,
          payers: [{ participantId: 'p1', amount: 2500 }],
          split: {
            mode: 'equal',
            participants: [{ participantId: 'p1' }, { participantId: 'p2' }],
          },
          updatedAt: '2026-01-10T20:00:00Z',
        },
      }),
    ).toEqual({
      type: 'entry.upsert',
      data: {
        entryId: 'e1',
        kind: 'expense',
        description: 'Dinner',
        date: '2026-01-10',
        amount: 2500,
        payers: [{ participantId: 'p1', amount: 2500 }],
        split: {
          mode: 'equal',
          participants: [{ participantId: 'p1' }, { participantId: 'p2' }],
        },
        updatedAt: '2026-01-10T20:00:00Z',
      },
    });

    expect(
      parseDomainEventPayload({
        type: 'entry.upsert',
        data: {
          entryId: 's1',
          kind: 'settlement',
          date: '2026-01-11',
          fromParticipantId: 'p2',
          toParticipantId: 'p1',
          amount: 1250,
          note: '  Bank transfer  ',
          updatedAt: '2026-01-11T09:00:00Z',
        },
      }),
    ).toEqual({
      type: 'entry.upsert',
      data: {
        entryId: 's1',
        kind: 'settlement',
        date: '2026-01-11',
        fromParticipantId: 'p2',
        toParticipantId: 'p1',
        amount: 1250,
        note: 'Bank transfer',
        updatedAt: '2026-01-11T09:00:00Z',
      },
    });

    expect(
      parseDomainEventPayload({
        type: 'entry.delete',
        data: { entryId: ' e1 ' },
      }),
    ).toEqual({
      type: 'entry.delete',
      data: { entryId: 'e1' },
    });
  });

  it('ignores unknown extra fields on both envelope and data for forward compatibility', () => {
    expect(
      parseDomainEventPayload({
        type: 'group.meta.update',
        schemaHint: 'v2',
        data: {
          name: '  Weekend  ',
          icon: 'mountain',
        },
      }),
    ).toEqual({
      type: 'group.meta.update',
      data: { name: 'Weekend' },
    });
  });

  it('returns null for malformed envelopes, invalid fields, unknown types, and prototype keys', () => {
    expect(parseDomainEventPayload(null)).toBeNull();
    expect(parseDomainEventPayload(undefined)).toBeNull();
    expect(parseDomainEventPayload('group.init')).toBeNull();
    expect(parseDomainEventPayload([])).toBeNull();
    expect(parseDomainEventPayload({})).toBeNull();
    expect(parseDomainEventPayload({ type: 42, data: {} })).toBeNull();
    expect(parseDomainEventPayload({ type: 'group.future.v2', data: { foo: 'bar' } })).toBeNull();
    expect(parseDomainEventPayload({ type: 'toString', data: {} })).toBeNull();
    expect(parseDomainEventPayload({ type: 'constructor', data: {} })).toBeNull();
    expect(parseDomainEventPayload({ type: '__proto__', data: {} })).toBeNull();

    // Known event types with invalid data payloads.
    expect(
      parseDomainEventPayload({
        type: 'group.init',
        data: { name: 'Trip', currencyCode: 'eur', minorUnitDigits: 2, createdAt: '2026-01-01' },
      }),
    ).toBeNull();
    expect(
      parseDomainEventPayload({
        type: 'group.meta.update',
        data: { name: '   ' },
      }),
    ).toBeNull();
    expect(
      parseDomainEventPayload({
        type: 'participant.upsert',
        data: { participantId: 'p1', name: '' },
      }),
    ).toBeNull();
    expect(
      parseDomainEventPayload({
        type: 'participant.delete',
        data: {},
      }),
    ).toBeNull();
    expect(
      parseDomainEventPayload({
        type: 'entry.upsert',
        data: { kind: 'expense', entryId: 'e1' },
      }),
    ).toBeNull();
    expect(
      parseDomainEventPayload({
        type: 'entry.delete',
        data: { entryId: '   ' },
      }),
    ).toBeNull();
  });
});

describe('DOMAIN_EVENT_REGISTRY', () => {
  it('registers all v1 event types and enforces compile-time exhaustiveness', () => {
    expect(Object.keys(DOMAIN_EVENT_REGISTRY).sort()).toEqual([
      'entry.delete',
      'entry.upsert',
      'group.init',
      'group.meta.update',
      'participant.delete',
      'participant.upsert',
    ]);

    expect(isKnownDomainEventType('entry.delete')).toBe(true);
    expect(isKnownDomainEventType('unknown.event')).toBe(false);
    expect(isKnownDomainEventType('toString')).toBe(false);

    // Compile-time check: omitting any DomainEventPayload type must fail tsc --noEmit.
    // @ts-expect-error entry.delete is intentionally omitted to verify exhaustiveness.
    const incompleteRegistry: DomainEventRegistry = {
      'group.init': DOMAIN_EVENT_REGISTRY['group.init'],
      'group.meta.update': DOMAIN_EVENT_REGISTRY['group.meta.update'],
      'participant.upsert': DOMAIN_EVENT_REGISTRY['participant.upsert'],
      'participant.delete': DOMAIN_EVENT_REGISTRY['participant.delete'],
      'entry.upsert': DOMAIN_EVENT_REGISTRY['entry.upsert'],
    };
    void incompleteRegistry;
  });

  it('projects entry.delete via registry and silently ignores invalid or unknown events', () => {
    const state = projectGroupState([
      {
        seq: 1,
        eventId: 'ev-1',
        payload: {
          type: 'group.init',
          data: {
            name: 'Dinner',
            currencyCode: 'EUR',
            minorUnitDigits: 2,
            createdAt: '2026-01-10T10:00:00Z',
          },
        },
      },
      {
        seq: 2,
        eventId: 'ev-2',
        payload: { type: 'participant.upsert', data: { participantId: 'p1', name: 'Alice' } },
      },
      {
        seq: 3,
        eventId: 'ev-3',
        payload: { type: 'participant.upsert', data: { participantId: 'p2', name: 'Bob' } },
      },
      {
        seq: 4,
        eventId: 'ev-4',
        payload: {
          type: 'entry.upsert',
          data: {
            entryId: 'e1',
            kind: 'expense',
            description: 'Pizza',
            date: '2026-01-10',
            amount: 2000,
            payers: [{ participantId: 'p1', amount: 2000 }],
            split: {
              mode: 'equal',
              participants: [{ participantId: 'p1' }, { participantId: 'p2' }],
            },
            updatedAt: '2026-01-10T12:00:00Z',
          },
        },
      },
      {
        seq: 5,
        eventId: 'ev-5',
        payload: { type: 'toString', data: { entryId: 'e1' } },
      },
      {
        seq: 6,
        eventId: 'ev-6',
        payload: { type: 'entry.delete', data: { entryId: '   ' } },
      },
      {
        seq: 7,
        eventId: 'ev-7',
        payload: { type: 'entry.delete', data: { entryId: '  e1  ', extra: 'ignored' } },
      },
    ]);

    expect(state.initialized).toBe(true);
    expect(state.entries).toEqual([]);
    expect(state.totalExpenses).toBe(0);
  });
});

describe('validateDomainEventPayload & extractGroupMetadataPatch', () => {
  it('validates and normalizes valid payloads via the central registry', () => {
    const normalized = validateDomainEventPayload({
      type: 'group.meta.update',
      data: { name: '  Toskana 2026  ', extraField: 'ignored' },
    });

    expect(normalized).toEqual({
      type: 'group.meta.update',
      data: { name: 'Toskana 2026' },
    });
  });

  it('throws DomainError(invalid_event_payload) on malformed payloads or unknown event types', () => {
    let caught: unknown;
    try {
      validateDomainEventPayload({
        type: 'group.meta.update',
        data: { name: '   ' },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DomainError);
    expect((caught as DomainError).code).toBe('invalid_event_payload');

    expect(() =>
      validateDomainEventPayload({
        type: 'future.unknown',
        data: {},
      }),
    ).toThrow(DomainError);
  });

  it('extracts normalized cached metadata patches for group.init and group.meta.update', () => {
    expect(
      extractGroupMetadataPatch({
        type: 'group.init',
        data: {
          name: '  Italy Trip  ',
          currencyCode: 'EUR',
          minorUnitDigits: 2,
          createdAt: '2026-08-01T10:15:00Z',
        },
      }),
    ).toEqual({
      cachedName: 'Italy Trip',
      cachedCurrency: 'EUR',
    });

    expect(
      extractGroupMetadataPatch({
        type: 'group.meta.update',
        data: { name: '  Rome 2026  ' },
      }),
    ).toEqual({
      cachedName: 'Rome 2026',
    });
  });

  it('returns null for non-metadata events, unknown types, and invalid metadata payloads', () => {
    expect(
      extractGroupMetadataPatch({
        type: 'participant.upsert',
        data: { participantId: 'p1', name: 'Alex' },
      }),
    ).toBeNull();

    expect(
      extractGroupMetadataPatch({
        type: 'entry.delete',
        data: { entryId: 'e1' },
      }),
    ).toBeNull();

    expect(
      extractGroupMetadataPatch({
        type: 'group.meta.update',
        data: { name: '   ' },
      }),
    ).toBeNull();

    expect(
      extractGroupMetadataPatch({
        type: 'unknown.event',
        data: { name: 'Ignored' },
      }),
    ).toBeNull();
  });
});
