import type {
  ActiveAnnouncement,
  InstanceLegalLinks,
  InstanceLimits,
  InstanceMetaResult,
} from '../sync/engine';
import { areCurrencyListsEqual } from '../sync/popularCurrencies';

export const EMPTY_INSTANCE_LEGAL_LINKS: InstanceLegalLinks = {
  privacyUrl: null,
  imprintUrl: null,
};

export interface InstanceMetaControllerOptions {
  readonly initialPopularCurrencies?: readonly string[];
  readonly fetchMeta: () => Promise<InstanceMetaResult>;
  readonly dismissAnnouncement: (announcementId: string) => Promise<void>;
  readonly onAnnouncementChange: (announcement: ActiveAnnouncement | null) => void;
  readonly onPopularCurrenciesChange: (codes: readonly string[] | undefined) => void;
  readonly onLegalChange: (legal: InstanceLegalLinks) => void;
  readonly onLimitsChange: (limits: InstanceLimits) => void;
}

/**
 * Coordinates `/api/v1/meta` refreshes for operator announcements, cached popular
 * currencies, and session-scoped legal links while preventing stale in-flight
 * responses from overwriting newer state or resurrecting dismissed announcements.
 */
export class InstanceMetaController {
  private readonly fetchMeta: () => Promise<InstanceMetaResult>;
  private readonly dismissAnnouncement: (announcementId: string) => Promise<void>;
  private readonly onAnnouncementChange: (announcement: ActiveAnnouncement | null) => void;
  private readonly onPopularCurrenciesChange: (codes: readonly string[] | undefined) => void;
  private readonly onLegalChange: (legal: InstanceLegalLinks) => void;
  private readonly onLimitsChange: (limits: InstanceLimits) => void;

  private metaSeq = 0;
  private announcementSeq = 0;
  private disposed = false;
  private currentAnnouncement: ActiveAnnouncement | null = null;
  private currentPopularCurrencies: readonly string[] | undefined;
  private currentLegal: InstanceLegalLinks = EMPTY_INSTANCE_LEGAL_LINKS;
  private readonly locallyDismissedIds = new Set<string>();

  constructor(options: InstanceMetaControllerOptions) {
    this.fetchMeta = options.fetchMeta;
    this.dismissAnnouncement = options.dismissAnnouncement;
    this.onAnnouncementChange = options.onAnnouncementChange;
    this.onPopularCurrenciesChange = options.onPopularCurrenciesChange;
    this.onLegalChange = options.onLegalChange;
    this.onLimitsChange = options.onLimitsChange;
    this.currentPopularCurrencies = options.initialPopularCurrencies;
  }

  async refresh(): Promise<void> {
    if (this.disposed) {
      return;
    }

    const metaSeq = this.metaSeq + 1;
    this.metaSeq = metaSeq;
    const announcementSeq = this.announcementSeq + 1;
    this.announcementSeq = announcementSeq;

    let result: InstanceMetaResult;
    try {
      result = await this.fetchMeta();
    } catch {
      result = { ok: false };
    }

    if (this.disposed || metaSeq !== this.metaSeq) {
      return;
    }

    if (!result.ok) {
      // Never show stale announcements offline, but retain cached popular currencies
      // and session-loaded legal links in memory.
      if (announcementSeq === this.announcementSeq) {
        this.setCurrentAnnouncement(null);
      }
      return;
    }

    if (result.popularCurrencies) {
      this.setCurrentPopularCurrencies(result.popularCurrencies);
    }

    this.setCurrentLegal(result.legal);
    this.onLimitsChange(result.limits);

    if (announcementSeq === this.announcementSeq) {
      const nextAnnouncement =
        result.announcement && !this.locallyDismissedIds.has(result.announcement.id)
          ? result.announcement
          : null;
      this.setCurrentAnnouncement(nextAnnouncement);
    }
  }

  async dismiss(): Promise<void> {
    if (this.disposed || !this.currentAnnouncement) {
      return;
    }

    const idToDismiss = this.currentAnnouncement.id;
    this.locallyDismissedIds.add(idToDismiss);
    // Invalidate any in-flight announcement update so it cannot resurrect the dismissed banner.
    this.announcementSeq += 1;
    this.setCurrentAnnouncement(null);

    try {
      await this.dismissAnnouncement(idToDismiss);
    } catch {
      // Keep the banner hidden for this session even if persistence fails.
    }
  }

  dispose(): void {
    this.disposed = true;
    this.metaSeq += 1;
    this.announcementSeq += 1;
  }

  private setCurrentAnnouncement(next: ActiveAnnouncement | null): void {
    const unchanged =
      this.currentAnnouncement === next ||
      (this.currentAnnouncement !== null &&
        next !== null &&
        this.currentAnnouncement.id === next.id &&
        this.currentAnnouncement.text === next.text);
    if (unchanged) {
      return;
    }

    this.currentAnnouncement = next;
    this.onAnnouncementChange(next);
  }

  private setCurrentPopularCurrencies(next: readonly string[] | undefined): void {
    if (areCurrencyListsEqual(this.currentPopularCurrencies, next)) {
      return;
    }

    this.currentPopularCurrencies = next;
    this.onPopularCurrenciesChange(next);
  }

  private setCurrentLegal(next: InstanceLegalLinks): void {
    if (
      this.currentLegal.privacyUrl === next.privacyUrl &&
      this.currentLegal.imprintUrl === next.imprintUrl
    ) {
      return;
    }

    this.currentLegal = next;
    this.onLegalChange(next);
  }
}
