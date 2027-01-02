import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { CollectibleGift } from '../../lib/giftCatalog';

export interface GiftMoment {
  id: number;
  gift: CollectibleGift;
  amount: number;
  senderName: string;
  senderPhoto?: string;
  recipientName: string;
}

interface GiftMomentLayerProps {
  moments: GiftMoment[];
  onDismiss: (id: number) => void;
}

/**
 * Animated artwork for a collectible. Loops play the animated WebP directly;
 * one-shot clips (`coral-heirloom`) play once and cross-fade to the still after
 * their duration. Reduced-motion users always see the still.
 */
function GiftVisual({
  gift,
  legendary,
  reduceMotion,
}: {
  gift: CollectibleGift;
  legendary: boolean;
  reduceMotion: boolean;
}) {
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    setSettled(false);
    if (reduceMotion || gift.loop) return;
    // Start the 500ms cross-fade just before the clip would loop so the viewer
    // never sees the one-shot restart from its first frame.
    const timer = window.setTimeout(
      () => setSettled(true),
      Math.max(500, gift.durationMs - 500),
    );
    return () => window.clearTimeout(timer);
  }, [gift.slug, gift.loop, gift.durationMs, reduceMotion]);

  const boxClass = legendary
    ? 'h-[min(58vh,380px)] w-[min(58vh,380px)]'
    : 'h-[min(34vh,180px)] w-[min(34vh,180px)]';

  return (
    <div className={`relative ${boxClass}`}>
      {reduceMotion ? (
        <img
          src={gift.still}
          alt={gift.name}
          className="h-full w-full object-contain drop-shadow-[0_12px_40px_rgba(0,0,0,0.65)]"
          draggable={false}
        />
      ) : (
        <>
          <img
            src={gift.animated}
            alt={gift.loop ? gift.name : ''}
            aria-hidden={!gift.loop}
            className={`absolute inset-0 h-full w-full object-contain drop-shadow-[0_12px_40px_rgba(0,0,0,0.65)] transition-opacity duration-500 ${
              gift.loop || !settled ? 'opacity-100' : 'opacity-0'
            }`}
            draggable={false}
          />
          {!gift.loop && (
            <img
              src={gift.still}
              alt={gift.name}
              className={`absolute inset-0 h-full w-full object-contain drop-shadow-[0_12px_40px_rgba(0,0,0,0.65)] transition-opacity duration-500 ${
                settled ? 'opacity-100' : 'opacity-0'
              }`}
              draggable={false}
            />
          )}
        </>
      )}
    </div>
  );
}

function AvatarDot({ name, photo }: { name: string; photo?: string }) {
  return (
    <span className="grid h-5 w-5 shrink-0 place-items-center overflow-hidden rounded-full bg-white/15 text-[9px] font-bold uppercase text-white/80">
      {photo ? (
        <img src={photo} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
      ) : (
        (name || 'S').slice(0, 1)
      )}
    </span>
  );
}

/**
 * Gift moment overlay for collectible live gifts. Heirlooms float over the
 * video for ~3.2s; Legends fill the stage with a scrim and tap-to-dismiss
 * until their timer expires or the viewer dismisses them.
 */
export default function GiftMomentLayer({ moments, onDismiss }: GiftMomentLayerProps) {
  const reduceMotion = useReducedMotion() === true;

  return (
    <div className="pointer-events-none absolute inset-0 z-[48] overflow-hidden">
      <AnimatePresence>
        {moments.map(moment => {
          const legendary = moment.gift.collection === 'legends';
          return (
            <motion.div
              key={moment.id}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduceMotion ? 0.01 : 0.25 }}
              className={
                legendary
                  ? 'pointer-events-auto absolute inset-0 flex flex-col items-center justify-center px-4 text-center'
                  : 'absolute left-1/2 top-[42%] flex -translate-x-1/2 -translate-y-1/2 flex-col items-center'
              }
              onClick={legendary ? () => onDismiss(moment.id) : undefined}
              role={legendary ? 'button' : undefined}
              tabIndex={legendary ? 0 : undefined}
              onKeyDown={
                legendary
                  ? event => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onDismiss(moment.id);
                      }
                    }
                  : undefined
              }
              aria-label={legendary ? `Dismiss ${moment.gift.name}` : undefined}
            >
              {legendary && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="absolute inset-0 bg-[radial-gradient(circle_at_50%_42%,rgba(251,191,36,0.18),rgba(0,0,0,0.78)_58%)] backdrop-blur-[3px]"
                />
              )}

              <motion.div
                initial={{
                  opacity: 0,
                  scale: reduceMotion ? 1 : legendary ? 0.55 : 0.7,
                  y: reduceMotion ? 0 : legendary ? 18 : 24,
                }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{
                  opacity: 0,
                  scale: reduceMotion ? 1 : legendary ? 1.08 : 0.9,
                  y: reduceMotion ? 0 : legendary ? 0 : -28,
                }}
                transition={
                  reduceMotion
                    ? { duration: 0.01 }
                    : {
                        type: 'spring',
                        damping: legendary ? 16 : 20,
                        stiffness: legendary ? 150 : 210,
                      }
                }
                className={`relative flex flex-col items-center ${legendary ? 'max-w-sm' : ''}`}
              >
                {legendary && (
                  <>
                    <span
                      aria-hidden
                      className="pointer-events-none absolute left-1/2 top-1/2 h-[min(70vh,460px)] w-[min(70vh,460px)] -translate-x-1/2 -translate-y-1/2 rounded-full bg-amber-300/15 blur-3xl"
                    />
                    <span
                      aria-hidden
                      className="pointer-events-none absolute left-1/2 top-1/2 h-[min(54vh,360px)] w-[min(54vh,360px)] -translate-x-1/2 -translate-y-1/2 rounded-full border border-amber-200/25"
                    />
                  </>
                )}

                <GiftVisual gift={moment.gift} legendary={legendary} reduceMotion={reduceMotion} />

                <div
                  className={`relative mt-3 flex flex-col items-center gap-1 rounded-2xl border px-4 py-2.5 backdrop-blur-md ${
                    legendary
                      ? 'border-amber-300/35 bg-black/55 shadow-[0_0_50px_-12px_rgba(251,191,36,0.65)]'
                      : 'border-white/15 bg-black/55'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-white/60">
                    <AvatarDot name={moment.senderName} photo={moment.senderPhoto} />
                    <span className="max-w-[120px] truncate text-white/85">{moment.senderName}</span>
                    <span aria-hidden>→</span>
                    <span className="max-w-[120px] truncate text-amber-200">{moment.recipientName}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`font-black text-white ${legendary ? 'text-lg' : 'text-sm'}`}>
                      {moment.gift.name}
                    </span>
                    <span className="rounded-full bg-amber-400 px-2 py-0.5 text-[10px] font-black text-black">
                      +{moment.amount.toLocaleString()} XP
                    </span>
                  </div>
                  {legendary && (
                    <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-amber-200/70">
                      Kith Legend · tap to dismiss
                    </span>
                  )}
                </div>
              </motion.div>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
