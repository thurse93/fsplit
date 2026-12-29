export const MAX_ACTIVE_PARTICIPANTS = 32;

export const MIN_GROUP_NAME_LENGTH = 1;
export const MAX_GROUP_NAME_LENGTH = 100;

export const MIN_PARTICIPANT_NAME_LENGTH = 1;
export const MAX_PARTICIPANT_NAME_LENGTH = 60;

export const MIN_DESCRIPTION_LENGTH = 1;
export const MAX_DESCRIPTION_LENGTH = 200;

export const MAX_NOTE_LENGTH = 200;

export const MIN_MINOR_UNIT_DIGITS = 0;
export const MAX_MINOR_UNIT_DIGITS = 4;

export const MIN_POSITIVE_AMOUNT = 1;
export const MAX_AMOUNT = 999_999_999_999;

export interface EqualSplitParticipant {
  readonly participantId: string;
}

export interface ExactSplitParticipant {
  readonly participantId: string;
  readonly amount: number;
}

export interface SharesSplitParticipant {
  readonly participantId: string;
  readonly shares: number;
}

export interface EqualSplit {
  readonly mode: 'equal';
  readonly participants: readonly EqualSplitParticipant[];
}

export interface ExactSplit {
  readonly mode: 'exact';
  readonly participants: readonly ExactSplitParticipant[];
}

export interface SharesSplit {
  readonly mode: 'shares';
  readonly participants: readonly SharesSplitParticipant[];
}

export type ExpenseSplit = EqualSplit | ExactSplit | SharesSplit;

export interface ExpensePayer {
  readonly participantId: string;
  readonly amount: number;
}

export interface ExpenseEntry {
  readonly entryId: string;
  readonly kind: 'expense';
  readonly description: string;
  readonly date: string;
  readonly amount: number;
  readonly payers: readonly ExpensePayer[];
  readonly split: ExpenseSplit;
  readonly updatedAt: string;
}

export interface SettlementEntry {
  readonly entryId: string;
  readonly kind: 'settlement';
  readonly date: string;
  readonly fromParticipantId: string;
  readonly toParticipantId: string;
  readonly amount: number;
  readonly note?: string;
  readonly updatedAt: string;
}

export type Entry = ExpenseEntry | SettlementEntry;

export interface GroupInitData {
  readonly name: string;
  readonly currencyCode: string;
  readonly minorUnitDigits: number;
  readonly createdAt: string;
}

export interface GroupInitEvent {
  readonly type: 'group.init';
  readonly data: GroupInitData;
}

export interface GroupMetaUpdateData {
  readonly name: string;
}

export interface GroupMetaUpdateEvent {
  readonly type: 'group.meta.update';
  readonly data: GroupMetaUpdateData;
}

export interface ParticipantUpsertData {
  readonly participantId: string;
  readonly name: string;
}

export interface ParticipantUpsertEvent {
  readonly type: 'participant.upsert';
  readonly data: ParticipantUpsertData;
}

export interface ParticipantDeleteData {
  readonly participantId: string;
}

export interface ParticipantDeleteEvent {
  readonly type: 'participant.delete';
  readonly data: ParticipantDeleteData;
}

export interface EntryUpsertEvent {
  readonly type: 'entry.upsert';
  readonly data: Entry;
}

export interface EntryDeleteData {
  readonly entryId: string;
}

export interface EntryDeleteEvent {
  readonly type: 'entry.delete';
  readonly data: EntryDeleteData;
}

export type DomainEventPayload =
  | GroupInitEvent
  | GroupMetaUpdateEvent
  | ParticipantUpsertEvent
  | ParticipantDeleteEvent
  | EntryUpsertEvent
  | EntryDeleteEvent;

export type DomainEventType = DomainEventPayload['type'];

export type DomainEventByType<T extends DomainEventType> = Extract<
  DomainEventPayload,
  { readonly type: T }
>;

export type DomainEventDataByType<T extends DomainEventType> = DomainEventByType<T>['data'];

export interface ConfirmedDomainEvent {
  readonly seq: number;
  readonly eventId: string;
  readonly payload: unknown;
}

export interface PendingDomainEvent {
  readonly localOrder: number;
  readonly eventId: string;
  readonly payload: unknown;
}

export interface Participant {
  readonly participantId: string;
  readonly name: string;
  readonly deleted: boolean;
}

export interface ProjectedEntryMetadata {
  readonly lastSeq: number | null;
  readonly orderIndex: number;
}

export type ProjectedExpenseEntry = ExpenseEntry & ProjectedEntryMetadata;
export type ProjectedSettlementEntry = SettlementEntry & ProjectedEntryMetadata;
export type ProjectedEntry = ProjectedExpenseEntry | ProjectedSettlementEntry;

export interface SplitAllocation {
  readonly participantId: string;
  readonly amount: number;
}

export interface ParticipantBalance {
  readonly participantId: string;
  readonly balance: number;
}

export interface SuggestedTransfer {
  readonly fromParticipantId: string;
  readonly toParticipantId: string;
  readonly amount: number;
}

export const PROJECTION_VERSION = 1 as const;

export interface GroupProjectionSnapshot {
  readonly projectionVersion: number;
  readonly projectedSeq: number;
  readonly nextOrderIndex: number;
  readonly initialized: boolean;
  readonly name: string;
  readonly currencyCode: string;
  readonly minorUnitDigits: number;
  readonly createdAt: string;
  readonly participants: readonly Participant[];
  readonly entries: readonly ProjectedEntry[];
}

export interface GroupState {
  readonly initialized: boolean;
  readonly name: string;
  readonly currencyCode: string;
  readonly minorUnitDigits: number;
  readonly createdAt: string;
  readonly participantsById: ReadonlyMap<string, Participant>;
  readonly activeParticipants: readonly Participant[];
  readonly visibleParticipants: readonly Participant[];
  readonly referencedParticipantIds: ReadonlySet<string>;
  readonly entries: readonly ProjectedEntry[];
  readonly totalExpenses: number;
  readonly balances: readonly ParticipantBalance[];
  readonly settlements: readonly SuggestedTransfer[];
}

export type DomainErrorCode =
  'safe_integer_overflow' | 'invalid_projection' | 'invalid_event_payload';

/**
 * Typed error raised by the fsplit domain calculation and projection layer.
 */
export class DomainError extends Error {
  readonly code: DomainErrorCode;

  constructor(code: DomainErrorCode, message: string) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
  }
}
