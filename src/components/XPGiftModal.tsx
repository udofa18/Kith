import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { doc, increment, setDoc } from 'firebase/firestore';
import { motion } from 'motion/react';
import { AlertCircle, Gift, Loader2, Lock, X } from 'lucide-react';
import { auth, db } from '../firebase';
import { createNotification } from '../lib/notifications';
import { updateDailyStats } from '../lib/stats';
import { usersRepository } from '../services/db/usersRepository';
import {
  dailyGiftAllowance,
  effectiveDailyRemaining,
  type GiftTabId,
} from '../lib/giftCatalog';
import { isPremiumUserActive } from '../lib/liveRoomLimits';
import { pickForTab, resolveGiftPick, type GiftPick } from '../lib/giftPicker';
import { sendLiveGift } from '../lib/liveGifts';
import GiftCatalogPicker from './gifts/GiftCatalogPicker';

/**
 * Gift XP to a post author or community member using the same catalog as live
 * rooms: Charms (5–20 XP), Heirlooms (200–1,000 XP) and Legends (1,500–10,000
 * XP, Premium senders only). Sent through the server-side `live_gift_xp` RPC
 * with `context: 'post'`; there is no host cut on posts or channels.
 *
 * Rendered through a portal so it always sits above feed cards and channel
 * rows, whose stacking contexts would otherwise paint over a nested modal.
 */
export default function XPGiftModal({
  isOpen,
  onClose,
  receiverId,
  receiverName,
  communityId,
}: {
  isOpen: boolean;
  onClose: () => void;
  receiverId: string;
  receiverName: string;
  communityId?: string;
}) {
  const [tab, setTab] = useState<GiftTabId>('heirlooms');
  const [pick, setPick] = useState<GiftPick>(() => pickForTab('heirlooms'));
  const [profile, setProfile] = useState<Record<string, any> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setError('');
    const uid = auth.currentUser?.uid;
    if (!uid) {
      setProfile(null);
      return;
    }
    let cancelled = false;
    usersRepository
      .getById(uid)
      .then(data => {
        if (!cancelled) setProfile(data);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const premium = isPremiumUserActive(profile);
  const balance = profile ? Number(profile.xp ?? 0) || 0 : null;
  const dailyAllowance = dailyGiftAllowance(premium);
  const dailyRemaining = profile ? effectiveDailyRemaining(profile) : null;
  const choice = resolveGiftPick(pick, premium);
  const lockReason = choice?.lockReason ?? null;
  const selfGift = !!auth.currentUser?.uid && auth.currentUser.uid === receiverId;
  const insufficient = !!choice && balance !== null && balance < choice.xp;
  const capped = !!choice && dailyRemaining !== null && dailyRemaining < choice.xp;
  const canSend = !!choice && !loading && !selfGift && !lockReason && !insufficient && !capped;

  const handleGift = async () => {
    const user = auth.currentUser;
    if (!user || !receiverId) return;
    if (selfGift) {
      setError("You can't gift XP to yourself");
      return;
    }
    if (!choice) {
      setError('Choose a gift');
      return;
    }
    if (lockReason) {
      setError(lockReason);
      return;
    }
    if (insufficient) {
      setError('You do not have enough XP for this gift');
      return;
    }
    if (capped) {
      setError('You have reached your daily gifting limit');
      return;
    }

    setLoading(true);
    setError('');
    try {
      const senderName =
        user.displayName ||
        (profile?.displayName as string | undefined) ||
        (profile?.username as string | undefined) ||
        user.email?.split('@')[0] ||
        'Someone';
      const result = await sendLiveGift({
        senderId: user.uid,
        recipientId: receiverId,
        amount: choice.xp,
        ...(choice.slug ? { giftSlug: choice.slug } : {}),
        senderName,
        recipientName: receiverName,
        isPremium: premium,
        context: 'post',
      });

      const giftName = result.giftName || choice.name;
      createNotification({
        recipientId: receiverId,
        senderId: user.uid,
        senderName,
        senderPhoto: user.photoURL || '',
        type: 'xp_gift',
        content: choice.emoji
          ? `sent you ${choice.emoji} ${giftName} (+${result.recipientNet} XP)`
          : `sent you ${giftName} (+${result.recipientNet} XP)`,
        relatedId: communityId || user.uid,
      }).catch(() => undefined);

      if (communityId) {
        updateDailyStats(communityId, 'xpAwarded', result.amount).catch(console.error);
        // Community member xp powers leaderboards. Rules only allow this for
        // some roles, so treat it as best-effort and never fail a paid gift.
        setDoc(
          doc(db, 'communities', communityId, 'members', receiverId),
          { xp: increment(result.amount) },
          { merge: true },
        ).catch(() => undefined);
      }

      onClose();
    } catch (err: any) {
      setError(err?.message || 'Could not send this gift');
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        className="absolute inset-0 bg-black/80 backdrop-blur-sm"
      />

      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 18 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        className="glass relative z-10 max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[28px] p-5 sm:p-6"
      >
        <div className="absolute left-0 top-0 h-1 w-full bg-gradient-to-r from-amber-400 via-orange-500 to-yellow-500" />

        <button
          onClick={onClose}
          aria-label="Close gift dialog"
          className="absolute right-4 top-4 rounded-full p-1.5 text-white/40 transition-colors hover:bg-white/5 hover:text-white"
        >
          <X size={20} />
        </button>

        <div className="mb-4 flex items-center gap-3 pr-8">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-amber-500/30 bg-gradient-to-br from-amber-400/20 to-orange-500/20 text-amber-400 shadow-lg shadow-amber-500/10">
            <Gift size={22} />
          </div>
          <div className="min-w-0">
            <h2 className="truncate bg-gradient-to-r from-white via-amber-200 to-white bg-clip-text text-lg font-bold text-transparent sm:text-xl">
              Gift {receiverName}
            </h2>
            <p className="truncate text-[11px] text-white/50">
              {balance === null ? 'Loading balance…' : `${balance.toLocaleString()} XP available`}
              {dailyRemaining !== null
                ? ` · ${dailyRemaining.toLocaleString()} / ${dailyAllowance.toLocaleString()} XP daily left`
                : ''}
            </p>
          </div>
        </div>

        <GiftCatalogPicker
          tab={tab}
          onTabChange={setTab}
          pick={pick}
          onPickChange={setPick}
          isPremium={premium}
          variant="dark"
        />

        {choice && (
          <div className="mt-4 rounded-2xl border border-white/[0.07] bg-white/[0.03] p-3">
            <div className="flex items-center gap-3">
              <div className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-2xl border border-white/[0.06] bg-black/35">
                {choice.collectible ? (
                  <img
                    src={choice.collectible.still}
                    alt={choice.name}
                    draggable={false}
                    className={`h-full w-full object-contain ${lockReason ? 'opacity-45' : ''}`}
                  />
                ) : (
                  <span className="text-2xl leading-none">{choice.emoji}</span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="truncate text-sm font-bold text-white">{choice.name}</p>
                  {choice.collectible && (
                    <span className="shrink-0 rounded-full bg-white/[0.06] px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white/50">
                      {choice.collectible.tier === 'legend' ? 'Legend' : 'Heirloom'}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 truncate text-[11px] text-white/45">
                  {choice.collectible ? choice.collectible.blurb : 'Classic emoji charm'}
                </p>
              </div>
              <span className="shrink-0 rounded-full bg-amber-400/15 px-2 py-0.5 text-[11px] font-bold text-amber-200">
                {choice.xp.toLocaleString()} XP
              </span>
            </div>

            {lockReason && (
              <div className="mt-2.5 flex items-start gap-2 rounded-xl border border-amber-300/20 bg-amber-300/10 p-2.5 text-[11px] leading-relaxed text-amber-200">
                <Lock size={13} className="mt-0.5 shrink-0" />
                <span>
                  {lockReason}.{' '}
                  <Link
                    to="/billing"
                    onClick={onClose}
                    className="font-bold underline underline-offset-2 hover:text-amber-100"
                  >
                    Get Premium
                  </Link>
                </span>
              </div>
            )}

          </div>
        )}

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-red-400/20 bg-red-400/10 p-3 text-xs text-red-300">
            <AlertCircle size={15} className="mt-px shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {selfGift && !error && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-red-400/20 bg-red-400/10 p-3 text-xs text-red-300">
            <AlertCircle size={15} className="mt-px shrink-0" />
            <span>You can&apos;t gift XP to yourself.</span>
          </div>
        )}

        {!lockReason && insufficient && (
          <p className="mt-2 text-center text-[11px] text-red-300/80">
            You need {Math.max(0, (choice?.xp ?? 0) - (balance || 0)).toLocaleString()} more XP for this gift.
          </p>
        )}

        {!lockReason && !insufficient && capped && (
          <p className="mt-2 text-center text-[11px] text-amber-300/80">
            Daily gifting limit reached for this gift. {dailyRemaining?.toLocaleString()} XP left today.
          </p>
        )}

        <button
          onClick={handleGift}
          disabled={!canSend}
          className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-amber-400 via-orange-500 to-yellow-500 py-3 text-sm font-bold text-black shadow-lg shadow-amber-500/25 transition-all hover:from-amber-300 hover:to-orange-400 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {loading ? (
            <Loader2 size={18} className="animate-spin" />
          ) : lockReason ? (
            <>
              <Lock size={15} /> Premium gift · {choice?.xp.toLocaleString()} XP
            </>
          ) : (
            <>Send {choice?.emoji ? `${choice.emoji} ` : ''}{choice?.name} · {choice?.xp.toLocaleString()} XP</>
          )}
        </button>
      </motion.div>
    </div>,
    document.body,
  );
}
