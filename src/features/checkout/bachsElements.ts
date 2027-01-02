/**
 * Loads Bachs Elements (`/v1/bachs.js`) for the embedded drop-in Payment Element.
 *
 * The script must be a plain `<script>` tag with NO `type="module"`: the SDK reads
 * `document.currentScript.src` to locate its iframe origin. Never load the old overlay script
 * (`/bachs.js`) alongside it — both define `window.Bachs` and overwrite each other.
 */

export interface BachsPaymentElementReady {
  amount?: string | null;
  currency?: string | null;
  available?: boolean;
}

export interface BachsPaymentElement {
  mount(target: string | HTMLElement): Promise<void> | void;
  destroy(): void;
  on(event: string, handler: (payload: any) => void): () => void;
}

export interface BachsElements {
  create(type: 'payment', options?: Record<string, unknown>): BachsPaymentElement;
  update?(options: Record<string, unknown>): Promise<void> | void;
}

export interface BachsConfirmResult {
  error?: { message?: string; code?: string; field?: string };
  status?: string;
  paymentIntent?: { status?: string; id?: string };
  [key: string]: unknown;
}

export interface BachsInstance {
  elements(options: {
    clientSecret: string;
    appearance?: unknown;
    fonts?: unknown[];
  }): BachsElements;
  confirmPayment(input: { elements: BachsElements }): Promise<BachsConfirmResult>;
  retrieveCheckout?(clientSecret: string): Promise<{ status?: string; [key: string]: unknown }>;
}

declare global {
  interface Window {
    Bachs?: () => BachsInstance;
  }
}

let loadedOrigin: string | null = null;
let pending: Promise<BachsInstance> | null = null;
let pendingOrigin: string | null = null;

function isAllowedOrigin(origin: string): boolean {
  return /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?$/i.test(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin);
}

/** Loads the Elements SDK for `origin` once and returns the `window.Bachs()` factory. */
export function loadBachsElements(origin: string): Promise<BachsInstance> {
  const normalized = origin.trim().replace(/\/+$/, '');
  if (!normalized || !isAllowedOrigin(normalized)) {
    return Promise.reject(new Error('Checkout is unavailable because the payment script origin is invalid.'));
  }
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Checkout can only load in a browser.'));
  }
  if (typeof window.Bachs === 'function' && loadedOrigin === normalized) {
    return Promise.resolve(window.Bachs());
  }
  if (pending && pendingOrigin === normalized) return pending;

  loadedOrigin = normalized;
  pendingOrigin = normalized;
  pending = new Promise<BachsInstance>((resolve, reject) => {
    const src = `${normalized}/v1/bachs.js`;
    const factory = () => {
      if (typeof window.Bachs !== 'function') {
        reject(new Error('Secure checkout did not finish loading. Please refresh and try again.'));
        return;
      }
      resolve(window.Bachs());
    };

    const existing = Array.from(document.scripts).find(script => script.dataset.kithBachsElements !== undefined);
    if (existing && existing.src === src && typeof window.Bachs === 'function') {
      factory();
      return;
    }

    existing?.remove();
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.dataset.kithBachsElements = 'true';
    // Deliberately no `type="module"` and no `crossOrigin` override: plain script tag only.
    script.onload = factory;
    script.onerror = () => {
      pending = null;
      pendingOrigin = null;
      script.remove();
      reject(new Error('Could not load secure checkout. Check your connection and try again.'));
    };
    document.head.appendChild(script);
  });

  pending.catch(() => {
    pending = null;
    pendingOrigin = null;
  });
  return pending;
}

/** Test-only reset for the module-level loader singleton. */
export function resetBachsElementsLoaderForTests(): void {
  loadedOrigin = null;
  pending = null;
  pendingOrigin = null;
}
