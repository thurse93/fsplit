import { deriveGroupKeys, isValidGroupSecret } from '../crypto';
import type { FsplitStorage } from './db';
import {
  LINKS_EXPORT_FORMAT,
  LINKS_EXPORT_VERSION,
  type ExportedGroupLink,
  type GroupRecord,
  type LinksExportPayload,
  type LinksImportExecutionResult,
  type LinksImportValidationResult,
} from './types';

const MAX_SELF_PARTICIPANT_ID_LENGTH = 128;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeOrigin(rawOrigin: string): string | null {
  try {
    const parsed = new URL(rawOrigin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    // Reject strings containing paths, queries, fragments, or trailing slashes.
    if (parsed.origin !== rawOrigin) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Builds the versioned fsplit-links JSON payload bound strictly to the current origin.
 */
export function buildLinksExport(
  groups: readonly GroupRecord[],
  origin: string,
  exportedAt: string = new Date().toISOString(),
): LinksExportPayload {
  const normalizedOrigin = new URL(origin).origin;

  return {
    format: LINKS_EXPORT_FORMAT,
    version: LINKS_EXPORT_VERSION,
    origin: normalizedOrigin,
    exportedAt,
    groups: groups.map((group) => {
      const selfParticipantId = group.selfParticipantId?.trim();
      return {
        name: group.cachedName,
        v: LINKS_EXPORT_VERSION,
        secret: group.secret,
        ...(selfParticipantId ? { selfParticipantId } : {}),
      };
    }),
  };
}

/**
 * Strictly validates an imported fsplit-links JSON string against schema, version,
 * origin binding, per-group secret syntax, and optional selfParticipantId.
 * Rejects the entire import on any violation.
 */
export function parseAndValidateLinksImport(
  rawJson: string,
  expectedOrigin: string,
): LinksImportValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      code: 'invalid_json',
      message: 'Import data is not valid JSON.',
    };
  }

  if (!isRecord(parsed)) {
    return {
      ok: false,
      code: 'invalid_format',
      message: 'Import payload must be a JSON object.',
    };
  }

  if (parsed.format !== LINKS_EXPORT_FORMAT) {
    return {
      ok: false,
      code: 'invalid_format',
      message: 'Unsupported or missing export format.',
    };
  }

  if (typeof parsed.version !== 'number' || !Number.isInteger(parsed.version)) {
    return {
      ok: false,
      code: 'invalid_format',
      message: 'Export version must be an integer.',
    };
  }

  if (parsed.version !== LINKS_EXPORT_VERSION) {
    return {
      ok: false,
      code: 'unsupported_version',
      message: `Unsupported export version: ${String(parsed.version)}.`,
    };
  }

  if (typeof parsed.origin !== 'string') {
    return {
      ok: false,
      code: 'invalid_origin',
      message: 'Export origin is missing or invalid.',
    };
  }

  const normalizedImportOrigin = normalizeOrigin(parsed.origin);
  if (!normalizedImportOrigin) {
    return {
      ok: false,
      code: 'invalid_origin',
      message: 'Export origin must be a canonical http(s) origin without path.',
    };
  }

  const normalizedExpectedOrigin = new URL(expectedOrigin).origin;
  if (normalizedImportOrigin !== normalizedExpectedOrigin) {
    return {
      ok: false,
      code: 'origin_mismatch',
      message: `Export belongs to ${normalizedImportOrigin}, expected ${normalizedExpectedOrigin}.`,
      importOrigin: normalizedImportOrigin,
      expectedOrigin: normalizedExpectedOrigin,
    };
  }

  if (!Array.isArray(parsed.groups)) {
    return {
      ok: false,
      code: 'invalid_groups',
      message: 'Export groups field must be an array.',
    };
  }

  const validatedGroups: ExportedGroupLink[] = [];
  for (const item of parsed.groups) {
    if (!isRecord(item)) {
      return {
        ok: false,
        code: 'invalid_groups',
        message: 'Every group entry must be an object.',
      };
    }

    if (typeof item.name !== 'string') {
      return {
        ok: false,
        code: 'invalid_groups',
        message: 'Every group entry must include a string name.',
      };
    }

    if (item.v !== LINKS_EXPORT_VERSION) {
      return {
        ok: false,
        code: 'invalid_groups',
        message: 'Group entry has an unsupported or invalid protocol version.',
      };
    }

    if (typeof item.secret !== 'string' || !isValidGroupSecret(item.secret)) {
      return {
        ok: false,
        code: 'invalid_groups',
        message: 'Group entry contains an invalid group secret.',
      };
    }

    let selfParticipantId: string | undefined;
    if (item.selfParticipantId !== undefined) {
      if (typeof item.selfParticipantId !== 'string') {
        return {
          ok: false,
          code: 'invalid_groups',
          message: 'Group entry selfParticipantId must be a string when present.',
        };
      }

      const trimmedSelfId = item.selfParticipantId.trim();
      if (trimmedSelfId.length === 0 || trimmedSelfId.length > MAX_SELF_PARTICIPANT_ID_LENGTH) {
        return {
          ok: false,
          code: 'invalid_groups',
          message: 'Group entry contains an invalid selfParticipantId.',
        };
      }

      selfParticipantId = trimmedSelfId;
    }

    validatedGroups.push({
      name: item.name.trim(),
      v: LINKS_EXPORT_VERSION,
      secret: item.secret,
      ...(selfParticipantId !== undefined ? { selfParticipantId } : {}),
    });
  }

  const exportedAt = typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '';

  return {
    ok: true,
    payload: {
      format: LINKS_EXPORT_FORMAT,
      version: LINKS_EXPORT_VERSION,
      origin: normalizedImportOrigin,
      exportedAt,
      groups: validatedGroups,
    },
  };
}

/**
 * Validates an fsplit-links export payload, derives groupIds, skips already stored groups,
 * and inserts new groups into local storage ready for subsequent syncing.
 */
export async function importLinksIntoStorage(
  storage: FsplitStorage,
  rawJson: string,
  expectedOrigin: string,
  now: number = Date.now(),
): Promise<LinksImportExecutionResult> {
  const validation = parseAndValidateLinksImport(rawJson, expectedOrigin);
  if (!validation.ok) {
    return validation;
  }

  const seenGroupIds = new Set<string>();
  const records: GroupRecord[] = [];

  for (let i = 0; i < validation.payload.groups.length; i += 1) {
    const entry = validation.payload.groups[i];
    if (!entry) continue;

    const keys = await deriveGroupKeys(entry.secret);
    if (seenGroupIds.has(keys.groupId)) {
      continue;
    }
    seenGroupIds.add(keys.groupId);

    const record: GroupRecord = {
      groupId: keys.groupId,
      secret: entry.secret,
      status: 'active',
      lastSyncedSeq: 0,
      lastActivityAt: null,
      cachedName: entry.name,
      cachedCurrency: '',
      // Preserve import order slightly so the first exported group remains on top.
      lastOpenedAt: now - i,
      ...(entry.selfParticipantId !== undefined
        ? { selfParticipantId: entry.selfParticipantId }
        : {}),
    };
    records.push(record);
  }

  try {
    const result = await storage.importGroups(records);
    const duplicateCount = validation.payload.groups.length - records.length;
    return {
      ok: true,
      importedGroupIds: result.importedGroupIds,
      importedCount: result.importedGroupIds.length,
      skippedCount: result.skippedCount + duplicateCount,
    };
  } catch {
    return {
      ok: false,
      code: 'storage_error',
      message: 'Could not store imported groups.',
    };
  }
}
