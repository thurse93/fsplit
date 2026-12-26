import type { ActiveAnnouncement } from '../sync/engine';

export interface AnnouncementControllerOptions {
  readonly fetchAnnouncement: () => Promise<ActiveAnnouncement | null>;
  readonly dismissAnnouncement: (announcementId: string) => Promise<void>;
  readonly onChange: (announcement: ActiveAnnouncement | null) => void;
}

/**
 * Coordinates announcement fetching and dismissal while preventing stale
 * in-flight responses from overwriting newer refreshes or resurrecting
 * an already dismissed announcement.
 */
export class AnnouncementController {
  private readonly fetchAnnouncement: () => Promise<ActiveAnnouncement | null>;
  private readonly dismissAnnouncement: (announcementId: string) => Promise<void>;
  private readonly onChange: (announcement: ActiveAnnouncement | null) => void;

  private requestSeq = 0;
  private disposed = false;
  private current: ActiveAnnouncement | null = null;
  private readonly locallyDismissedIds = new Set<string>();

  constructor(options: AnnouncementControllerOptions) {
    this.fetchAnnouncement = options.fetchAnnouncement;
    this.dismissAnnouncement = options.dismissAnnouncement;
    this.onChange = options.onChange;
  }

  async refresh(): Promise<void> {
    if (this.disposed) {
      return;
    }

    const seq = this.requestSeq + 1;
    this.requestSeq = seq;

    let fetched: ActiveAnnouncement | null;
    try {
      fetched = await this.fetchAnnouncement();
    } catch {
      fetched = null;
    }

    if (this.disposed || seq !== this.requestSeq) {
      return;
    }

    const next = fetched && !this.locallyDismissedIds.has(fetched.id) ? fetched : null;
    this.setCurrent(next);
  }

  async dismiss(): Promise<void> {
    if (this.disposed || !this.current) {
      return;
    }

    const idToDismiss = this.current.id;
    this.locallyDismissedIds.add(idToDismiss);
    // Invalidate any in-flight refresh so it cannot resurrect the dismissed banner.
    this.requestSeq += 1;
    this.setCurrent(null);

    try {
      await this.dismissAnnouncement(idToDismiss);
    } catch {
      // Keep the banner hidden for this session even if persistence fails.
    }
  }

  dispose(): void {
    this.disposed = true;
    this.requestSeq += 1;
  }

  private setCurrent(next: ActiveAnnouncement | null): void {
    const unchanged =
      this.current === next ||
      (this.current !== null &&
        next !== null &&
        this.current.id === next.id &&
        this.current.text === next.text);
    if (unchanged) {
      return;
    }

    this.current = next;
    this.onChange(next);
  }
}
