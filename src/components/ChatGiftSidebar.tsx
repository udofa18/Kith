import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Gift, Loader2, Lock, X } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { usersRepository } from '../services/db/usersRepository';
import {
  dailyGiftAllowance,
  effectiveDailyRemaining,
  type GiftTabId,
} from '../lib/giftCatalog';
import { isPremiumUserActive } from '../lib/liveRoomLimits';
import { pickForTab, resolveGiftPick, type GiftPick } from '../lib/giftPicker';
import { requireVerifiedEmail } from '../features/auth/verification';
import type { GiftMessageSelection } from '../features/messages/giftMessage';
import GiftCatalogPicker from './gifts/GiftCatalogPicker';

/**
 * Right-hand gifting sidebar for a direct chat. Mirrors the details sidebar so
 * sending a charm or collectible in a DM uses the same surface as the chat's
 * other panels instead of a popover above the composer.
 *
 * The actual transfer runs through `onGift` (the chat's `sendGift`), which uses
 * the shared server-side gifting RPC with `context: 'chat'` and no host cut.
 */
export default function ChatGiftSidebar({
  meId,
  viewerIsPremium,
  onClose,
  onGift,
  className = '',
}: {
  meId: string;
  /** Fallback Premium status while the sender's full profile is loading. */
  viewerIsPremium: boolean;
  onClose: () => void;
  onGift: (selection: GiftMessageSelection) => Promise<unknown>;
  className?: string;
}) {
  const [profile, setProfile] = useState<Record<string, any> | null>(null);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [tab, setTab] = useState<GiftTabId>('heirlooms');
  const [pick, setPick] = useState<GiftPick>(() => pickForTab('heirlooms'));
  const [sending, setSending] = useState(false);

  // Refresh balance, daily allowance and Premium status whenever the sidebar opens.
  useEffect(() => {
    let cancelled = false;
    if (!meId) {
      setProfile(null);
      setProfileLoaded(true);
      return;
    }
    usersRepository
      .getById(meId)
      .then(data => {
        if (cancelled) return;
        setProfile(data);
        setProfileLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setProfileLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [meId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const premium = profile ? isPremiumUserActive(profile) : viewerIsPremium;
  const balance = profile ? Number(profile.xp ?? 0) || 0 : null;
  const dailyAllowance = dailyGiftAllowance(premium);
  const dailyRemaining = profile ? effectiveDailyRemaining(profile) : null;
  const choice = resolveGiftPick(pick, premium);
  const lockReason = choice?.lockReason ?? null;
  const insufficient = !!choice && balance !== null && balance < choice.xp;
  const capped = !!choice && dailyRemaining !== null && dailyRemaining < choice.xp;
  const canSend =
    !!choice && profileLoaded && !sending && !lockReason && !insufficient && !capped;

  const handleSend = async () => {
    if (!choice || !canSend) return;
    if (!requireVerifiedEmail('send gifts')) return;
    setSending(true);
    try {
      await onGift({
        amount: choice.xp,
        ...(choice.slug ? { giftSlug: choice.slug } : {}),
        giftName: choice.name,
        ...(choice.emoji ? { giftEmoji: choice.emoji } : {}),
      });
      onClose();
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : "Couldn't send gift";
      // The XP already moved even though the chat card could not be saved; close
      // the sidebar so a retry does not send the gift a second time.
      if (/gift was sent/i.test(message)) onClose();
      toast.error(message);
    } finally {
      setSending(false);
    }
  };

  return (
    <aside
      aria-label="Gift XP"
      className={`flex flex-col h-full min-h-0 bg-background text-black dark:text-white ${className}`}
    >
      <div className="shrink-0 flex items-center justify-between px-4 h-[60px] border-b border-black/10 dark:border-white/10">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
            <Gift size={17} />
          </span>
          <div className="min-w-0">
            <h2 className="font-semibold leading-tight">Gift XP</h2>
            <p className="truncate text-[11px] leading-tight text-black/50 dark:text-white/50">
              Charm or collectible
            </p>
          </div>
        </div>
        <button
          onClick={onClose}
          aria-label="Close gifts"
          className="p-2 -mr-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10"
        >
          <X size={18} />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        {/* Balance + daily allowance */}
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] px-3 py-2.5">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-black/45 dark:text-white/45">
              Your balance
            </p>
            <p className="text-sm font-bold">
              {balance === null ? 'Loading…' : `${balance.toLocaleString()} XP`}
            </p>
          </div>
          <div className="min-w-0 text-right">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-black/45 dark:text-white/45">
              Daily left
            </p>
            <p className="text-sm font-bold">
              {dailyRemaining === null
                ? '—'
                : `${dailyRemaining.toLocaleString()} / ${dailyAllowance.toLocaleString()} XP`}
            </p>
          </div>
        </div>

        <div className="mt-4">
          <GiftCatalogPicker
            tab={tab}
            onTabChange={setTab}
            pick={pick}
            onPickChange={setPick}
            isPremium={premium}
            variant="theme"
          />
        </div>

        {choice && (
          <div className="mt-4">
            <div className="flex items-center gap-3">
              {choice.collectible ? (
                <img
                  src={choice.collectible.still}
                  alt={choice.name}
                  draggable={false}
                  className={`h-16 w-16 shrink-0 object-contain drop-shadow-[0_6px_14px_rgba(0,0,0,0.18)] ${
                    lockReason ? 'opacity-45' : ''
                  }`}
                />
              ) : (
                <span className="grid h-16 w-16 shrink-0 place-items-center text-3xl leading-none">
                  {choice.emoji}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="truncate text-sm font-bold">{choice.name}</p>
                  {choice.collectible && (
                    <span className="shrink-0 rounded-full bg-black/[0.06] dark:bg-white/[0.08] px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-black/50 dark:text-white/50">
                      {choice.collectible.tier === 'legend' ? 'Legend' : 'Heirloom'}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 truncate text-[11px] text-black/50 dark:text-white/50">
                  {choice.collectible ? choice.collectible.blurb : 'Classic emoji charm'}
                </p>
              </div>
              <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-700 dark:text-amber-300">
                {choice.xp.toLocaleString()} XP
              </span>
            </div>

            {lockReason && (
              <p className="mt-3 flex items-start gap-1.5 rounded-xl bg-amber-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
                <Lock size={12} className="mt-0.5 shrink-0" />
                <span>
                  {lockReason}.{' '}
                  <Link
                    to="/billing"
                    onClick={onClose}
                    className="font-semibold underline underline-offset-2"
                  >
                    Get Premium
                  </Link>
                </span>
              </p>
            )}
            {!lockReason && insufficient && (
              <p className="mt-3 rounded-xl bg-red-500/10 px-2.5 py-2 text-[11px] text-red-600 dark:text-red-400">
                You need {Math.max(0, choice.xp - (balance || 0)).toLocaleString()} more XP for this gift.
              </p>
            )}
            {!lockReason && !insufficient && capped && (
              <p className="mt-3 rounded-xl bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-700 dark:text-amber-300">
                Daily gifting limit reached for this gift. {dailyRemaining?.toLocaleString()} XP left today.
              </p>
            )}
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-black/10 dark:border-white/10 p-4">
        <button
          type="button"
          onClick={handleSend}
          disabled={!canSend}
          className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-amber-400 via-orange-500 to-yellow-500 py-3 text-sm font-bold text-black shadow-lg shadow-amber-500/20 transition-all hover:from-amber-300 hover:to-orange-400 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {sending ? (
            <>
              <Loader2 size={17} className="animate-spin" /> Sending…
            </>
          ) : lockReason ? (
            <>
              <Lock size={15} /> Premium gift · {choice?.xp.toLocaleString()} XP
            </>
          ) : !profileLoaded ? (
            'Loading…'
          ) : choice ? (
            <>
              Send {choice.emoji ? `${choice.emoji} ` : ''}
              {choice.name} · {choice.xp.toLocaleString()} XP
            </>
          ) : (
            'Choose a gift'
          )}
        </button>
      </div>
    </aside>
  );
}
