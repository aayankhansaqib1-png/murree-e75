interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

type FullscreenDoc = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type FullscreenEl = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

type LockableOrientation = ScreenOrientation & {
  lock?: (orientation: 'landscape' | 'landscape-primary' | 'any') => Promise<void>;
};

export function isAppInstalled(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia?.('(display-mode: fullscreen)').matches ||
    window.matchMedia?.('(display-mode: standalone)').matches ||
    Boolean(nav.standalone)
  );
}

export function isFullscreenActive(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as FullscreenDoc;
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
}

/**
 * Safely requests fullscreen mode followed by landscape orientation lock.
 * Wrapped in try/catch so unsupported browsers (e.g. iOS Safari) degrade cleanly.
 */
export async function enterFullscreenLandscape(): Promise<boolean> {
  let entered = isFullscreenActive();

  if (!entered) {
    try {
      const root = document.documentElement as FullscreenEl;
      if (typeof root.requestFullscreen === 'function') {
        await root.requestFullscreen();
        entered = true;
      } else if (typeof root.webkitRequestFullscreen === 'function') {
        await root.webkitRequestFullscreen();
        entered = true;
      }
    } catch {
      // Gracefully ignore when browser blocks or does not support Fullscreen API
    }
  }

  try {
    const orientation = screen.orientation as LockableOrientation | undefined;
    if (orientation && typeof orientation.lock === 'function') {
      await orientation.lock('landscape');
    }
  } catch {
    // Gracefully ignore on iOS Safari / desktop browsers without orientation lock
  }

  return entered;
}

export async function toggleFullscreenLandscape(): Promise<boolean> {
  const doc = document as FullscreenDoc;
  if (isFullscreenActive()) {
    try {
      if (typeof doc.exitFullscreen === 'function') {
        await doc.exitFullscreen();
      } else if (typeof doc.webkitExitFullscreen === 'function') {
        await doc.webkitExitFullscreen();
      }
    } catch {
      // Ignore exit errors
    }
    return false;
  }
  return enterFullscreenLandscape();
}

export function registerServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Ignore registration failures in unsupported contexts
    });
  });
}

/**
 * Captures Chrome's `beforeinstallprompt` event and tracks installed state
 * so in-app "Install App" buttons appear only when installable and hide once installed.
 */
export class PwaInstallController {
  private deferredPrompt: BeforeInstallPromptEvent | null = null;
  private installed = isAppInstalled();
  private readonly listeners = new Set<(available: boolean) => void>();

  constructor() {
    if (typeof window === 'undefined') return;

    window.addEventListener('beforeinstallprompt', (e: Event) => {
      e.preventDefault();
      if (isAppInstalled()) {
        this.installed = true;
        this.deferredPrompt = null;
      } else {
        this.deferredPrompt = e as BeforeInstallPromptEvent;
      }
      this.notify();
    });

    window.addEventListener('appinstalled', () => {
      this.installed = true;
      this.deferredPrompt = null;
      this.notify();
    });

    const syncDisplayMode = (): void => {
      if (isAppInstalled()) {
        this.installed = true;
        this.deferredPrompt = null;
        this.notify();
      }
    };

    window.matchMedia?.('(display-mode: fullscreen)').addEventListener?.('change', syncDisplayMode);
    window.matchMedia?.('(display-mode: standalone)').addEventListener?.('change', syncDisplayMode);
  }

  public canInstall(): boolean {
    return !this.installed && !isAppInstalled() && this.deferredPrompt !== null;
  }

  public onAvailabilityChange(cb: (available: boolean) => void): void {
    this.listeners.add(cb);
    cb(this.canInstall());
  }

  public async promptInstall(): Promise<boolean> {
    if (!this.deferredPrompt) return false;
    const promptEvent = this.deferredPrompt;
    this.deferredPrompt = null;
    this.notify();

    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice.outcome === 'accepted') {
        this.installed = true;
        this.notify();
        return true;
      }
    } catch {
      // Ignore user cancellation / prompt errors
    }
    return false;
  }

  private notify(): void {
    const available = this.canInstall();
    for (const cb of this.listeners) {
      cb(available);
    }
  }
}
