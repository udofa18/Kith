import { useEffect, useState, type CSSProperties } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { Sparkles } from 'lucide-react';
import { db } from '../firebase';

/**
 * Kith Premium name treatments. There are three fixed looks rather than a colour picker, so the
 * name always stays legible and the mark keeps one meaning across the product.
 */
export type PremiumStyle = 'aurora' | 'gold' | 'ink';

export const PREMIUM_STYLES: Array<{ id: PremiumStyle; label: string; blurb: string }> = [
  { id: 'aurora', label: 'Aurora', blurb: 'Violet to sky' },
  { id: 'gold', label: 'Gold', blurb: 'Warm metallic' },
  { id: 'ink', label: 'Ink', blurb: 'Quiet graphite' },
];

export const DEFAULT_PREMIUM_STYLE: PremiumStyle = 'aurora';

export function normalizePremiumStyle(value: unknown): PremiumStyle {
  return value === 'gold' || value === 'ink' ? value : DEFAULT_PREMIUM_STYLE;
}

export function premiumNameClass(style: unknown, extra = ''): string {
  return [`premium-name`, `premium-name--${normalizePremiumStyle(style)}`, extra].filter(Boolean).join(' ');
}

export function premiumPillClass(style: unknown, extra = ''): string {
  return [`premium-pill`, `premium-pill--${normalizePremiumStyle(style)}`, extra].filter(Boolean).join(' ');
}

interface PremiumSnapshot {
  isPremium: boolean;
  style: PremiumStyle;
}

const premiumCache = new Map<string, PremiumSnapshot>();
const activeListeners = new Map<string, Set<(value: PremiumSnapshot) => void>>();

/**
 * Resolves a user's Premium entitlement. When the caller already has the user document it can pass
 * `isPremium` and `premiumStyle` to skip the listener; otherwise one shared snapshot per user keeps
 * every name on screen up to date.
 */
export function useUserPremium(
  userId?: string,
  isPremium?: boolean,
  premiumStyle?: string | null,
): PremiumSnapshot {
  const known = isPremium !== undefined;
  const [state, setState] = useState<PremiumSnapshot>(() => {
    if (known) return { isPremium: !!isPremium, style: normalizePremiumStyle(premiumStyle) };
    return userId ? premiumCache.get(userId) ?? { isPremium: false, style: DEFAULT_PREMIUM_STYLE } : { isPremium: false, style: DEFAULT_PREMIUM_STYLE };
  });

  useEffect(() => {
    if (!userId) {
      if (!known) setState({ isPremium: false, style: DEFAULT_PREMIUM_STYLE });
      return;
    }

    if (known) {
      const next = { isPremium: !!isPremium, style: normalizePremiumStyle(premiumStyle) };
      premiumCache.set(userId, next);
      setState(next);
      return;
    }

    const cached = premiumCache.get(userId);
    if (cached) setState(cached);

    let listeners = activeListeners.get(userId);
    const callback = (value: PremiumSnapshot) => setState(value);

    if (!listeners) {
      listeners = new Set();
      activeListeners.set(userId, listeners);

      const unsub = onSnapshot(
        doc(db, 'users', userId),
        snapshot => {
          const data = snapshot.exists() ? snapshot.data() : {};
          const next: PremiumSnapshot = {
            isPremium: data?.isPremium === true,
            style: normalizePremiumStyle(data?.premiumStyle),
          };
          premiumCache.set(userId, next);
          activeListeners.get(userId)?.forEach(cb => cb(next));
        },
        err => {
          console.error('Error listening to Kith Premium status', userId, err);
        },
      );

      (listeners as any)._unsub = unsub;
    }

    listeners.add(callback);

    return () => {
      const current = activeListeners.get(userId);
      if (!current) return;
      current.delete(callback);
      if (current.size === 0) {
        const unsub = (current as any)._unsub;
        if (typeof unsub === 'function') unsub();
        activeListeners.delete(userId);
      }
    };
  }, [userId, known, isPremium, premiumStyle]);

  return known
    ? { isPremium: !!isPremium, style: normalizePremiumStyle(premiumStyle) }
    : state;
}

interface PremiumNameProps {
  name: string | null | undefined;
  userId?: string;
  isPremium?: boolean;
  premiumStyle?: string | null;
  className?: string;
  as?: 'span' | 'h1' | 'h2' | 'h3' | 'p' | 'div';
  title?: string;
  style?: CSSProperties;
}

/** A display name with the premium gradient treatment when the member has it. */
export function PremiumName({
  name,
  userId,
  isPremium,
  premiumStyle,
  className = '',
  as: Tag = 'span',
  title,
  style,
}: PremiumNameProps) {
  const premium = useUserPremium(userId, isPremium, premiumStyle);
  return (
    <Tag
      className={premium.isPremium ? premiumNameClass(premium.style, className) : className}
      title={title ?? (premium.isPremium ? 'Kith Premium member' : undefined)}
      style={style}
    >
      {name}
    </Tag>
  );
}

interface PremiumMarkProps {
  userId?: string;
  isPremium?: boolean;
  premiumStyle?: string | null;
  size?: number;
  className?: string;
}

/**
 * The small premium mark. It deliberately sits beside the teal VerifiedBadge rather than replacing
 * or recolouring it, so verification and paid membership stay readable as separate signals.
 */
export function PremiumMark({
  userId,
  isPremium,
  premiumStyle,
  size = 11,
  className = '',
}: PremiumMarkProps) {
  const premium = useUserPremium(userId, isPremium, premiumStyle);
  if (!premium.isPremium) return null;

  return (
    <span
      className={[`premium-mark`, `premium-mark--${premium.style}`, className].filter(Boolean).join(' ')}
      style={{ width: size + 5, height: size + 5 }}
      title="Kith Premium member"
      aria-label="Kith Premium member"
      role="img"
    >
      <Sparkles size={size} strokeWidth={2.6} />
    </span>
  );
}

export default PremiumName;
