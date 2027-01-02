import { Lock } from 'lucide-react';
import {
  GIFT_COLLECTIONS,
  collectiblesInCollection,
  giftLockedReason,
  type GiftTabId,
} from '../../lib/giftCatalog';
import { LIVE_GIFTS } from '../../lib/liveGifts';
import {
  charmPick,
  collectiblePick,
  pickForTabChange,
  type GiftPick,
} from '../../lib/giftPicker';

interface GiftCatalogPickerProps {
  tab: GiftTabId;
  onTabChange: (tab: GiftTabId) => void;
  pick: GiftPick;
  onPickChange: (pick: GiftPick) => void;
  isPremium: boolean;
  /** `dark` matches the fixed dark live/post surfaces; `theme` follows the app theme (chat composer). */
  variant?: 'dark' | 'theme';
  compact?: boolean;
}

/**
 * Collection tabs + item grid shared by the live gift sheet, chat composer and
 * post/community gift modal. Locked Legends stay selectable so the parent can
 * show the Premium upsell for the item the sender tapped.
 */
export default function GiftCatalogPicker({
  tab,
  onTabChange,
  pick,
  onPickChange,
  isPremium,
  variant = 'dark',
  compact = false,
}: GiftCatalogPickerProps) {
  const dark = variant === 'dark';

  const selectTab = (next: GiftTabId) => {
    onTabChange(next);
    const nextPick = pickForTabChange(pick, next);
    if (nextPick !== pick) onPickChange(nextPick);
  };

  const tabsWrap = dark
    ? 'border-white/[0.06] bg-white/[0.025]'
    : 'border-black/10 bg-black/[0.04] dark:border-white/10 dark:bg-white/[0.06]';
  const tabActive = dark
    ? 'bg-amber-400/15 text-amber-200 shadow-[inset_0_0_0_1px_rgba(251,191,36,0.35)]'
    : 'bg-amber-500/15 text-amber-700 shadow-[inset_0_0_0_1px_rgba(245,158,11,0.4)] dark:text-amber-200';
  const tabIdle = dark
    ? 'text-white/50 hover:text-white/80'
    : 'text-black/55 hover:text-black/80 dark:text-white/55 dark:hover:text-white/80';

  const itemActive = dark
    ? 'border-amber-400/60 bg-amber-400/10 shadow-[0_0_20px_-8px_rgba(251,191,36,0.6)]'
    : 'border-amber-500/60 bg-amber-500/10 shadow-[0_0_20px_-10px_rgba(245,158,11,0.55)]';
  const itemIdle = dark
    ? 'border-white/[0.07] bg-white/[0.03] hover:border-white/20'
    : 'border-black/10 bg-black/[0.03] hover:border-black/20 dark:border-white/[0.08] dark:bg-white/[0.04] dark:hover:border-white/20';
  const nameActive = dark ? 'text-amber-200' : 'text-amber-700 dark:text-amber-200';
  const nameIdle = dark ? 'text-white/60' : 'text-black/60 dark:text-white/60';
  const xpPill = dark
    ? 'bg-white/[0.06] text-white/45'
    : 'bg-black/5 text-black/50 dark:bg-white/[0.08] dark:text-white/50';
  const lockBadge = dark
    ? 'bg-black/70 text-amber-300 ring-1 ring-amber-300/40'
    : 'bg-background/85 text-amber-600 ring-1 ring-amber-500/40 dark:text-amber-300';

  const charmCols = compact ? 'grid-cols-4 gap-1.5' : 'grid-cols-3 gap-2';
  const itemPad = compact ? 'px-1.5 py-2' : 'px-2 py-2.5';
  const itemGap = compact ? 'gap-1' : 'gap-1';
  const textSize = compact ? 'text-[10px]' : 'text-[11px]';
  const xpSize = compact ? 'text-[9px]' : 'text-[10px]';
  const artSize = compact ? 'h-12 w-12' : 'h-16 w-16';
  const emojiSize = compact ? 'text-xl' : 'text-2xl';

  return (
    <div>
      <div
        role="tablist"
        aria-label="Gift collections"
        className={`mb-3 flex gap-1.5 rounded-2xl border p-1 ${tabsWrap}`}
      >
        {GIFT_COLLECTIONS.map(collection => {
          const active = tab === collection.id;
          const showsLock = collection.premiumOnly && !isPremium;
          return (
            <button
              key={collection.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => selectTab(collection.id)}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-[11px] font-bold transition-all ${
                active ? tabActive : tabIdle
              }`}
            >
              {collection.label}
              {showsLock && <Lock size={11} className={active ? 'text-amber-500 dark:text-amber-300' : 'opacity-60'} />}
            </button>
          );
        })}
      </div>

      {tab === 'charms' ? (
        <div className={`grid ${charmCols}`}>
          {LIVE_GIFTS.map(charm => {
            const active = pick.kind === 'charm' && pick.id === charm.id;
            return (
              <button
                key={charm.id}
                type="button"
                onClick={() => onPickChange(charmPick(charm))}
                aria-pressed={active}
                className={`flex flex-col items-center ${itemGap} rounded-2xl border ${itemPad} transition-all ${
                  active ? itemActive : itemIdle
                }`}
              >
                <span className={`${emojiSize} leading-none`}>{charm.emoji}</span>
                <span className={`w-full truncate text-center ${textSize} font-semibold ${active ? nameActive : nameIdle}`}>
                  {charm.name}
                </span>
                <span className={`rounded-full px-1.5 py-0.5 ${xpSize} font-bold ${xpPill}`}>
                  {charm.cost} XP
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className={`grid grid-cols-3 ${compact ? 'gap-1.5' : 'gap-2'}`}>
          {collectiblesInCollection(tab).map(gift => {
            const active = pick.kind === 'collectible' && pick.slug === gift.slug;
            const locked = !!giftLockedReason(gift, isPremium);
            return (
              <button
                key={gift.slug}
                type="button"
                onClick={() => onPickChange(collectiblePick(gift))}
                aria-pressed={active}
                title={locked ? giftLockedReason(gift, isPremium) ?? undefined : undefined}
                className={`relative flex flex-col items-center ${itemGap} rounded-2xl border ${itemPad} transition-all ${
                  active ? itemActive : itemIdle
                } ${locked ? 'opacity-75' : ''}`}
              >
                {locked && (
                  <span className={`absolute right-1.5 top-1.5 grid h-5 w-5 place-items-center rounded-full ${lockBadge}`}>
                    <Lock size={10} />
                  </span>
                )}
                <img
                  src={gift.still}
                  alt=""
                  loading="lazy"
                  draggable={false}
                  className={`${artSize} object-contain drop-shadow-[0_6px_16px_rgba(0,0,0,0.35)] ${
                    locked ? 'saturate-50' : ''
                  }`}
                />
                <span className={`w-full truncate text-center ${textSize} font-semibold ${active ? nameActive : nameIdle}`}>
                  {gift.name}
                </span>
                <span className={`rounded-full px-1.5 py-0.5 ${xpSize} font-bold ${xpPill}`}>
                  {gift.xp.toLocaleString()} XP
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
