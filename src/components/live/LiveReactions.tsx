import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { QUIET_REACTIONS, SOUND_REACTIONS } from '../../lib/liveReactions';
import type { ReactionSound } from '../../lib/reactionSounds';

export interface FloatingReaction {
  id: number;
  emoji: string;
  name: string;
  photo: string;
  startX: number;
  drift: number;
  duration: number;
  delay: number;
  /** Gifts get a richer bubble and a slightly slower rise. */
  kind?: 'reaction' | 'gift';
  amount?: number;
}

/**
 * Avatar + emoji bubble rising over the video. One bubble per tap, launched
 * from a random point along the floor and wobbling on the way to the top.
 *
 * Shared with the main live page so a community stage reacts the same way.
 */
export function LiveReactionLayer({ reactions }: { reactions: FloatingReaction[] }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState(640);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const measure = () => setHeight(host.clientHeight || 640);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={hostRef} className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      <AnimatePresence>
        {reactions.map(reaction => (
          <motion.div
            key={reaction.id}
            initial={{ opacity: 0, y: 0, scale: 0.5 }}
            animate={
              reaction.kind === 'gift'
                ? {
                    y: -(height + 140),
                    x: [0, reaction.drift, -reaction.drift * 0.7, reaction.drift * 0.45, -reaction.drift * 0.2],
                    opacity: [0, 1, 1, 1, 0],
                    scale: [0.45, 1.2, 1.05, 1, 0.95],
                    rotate: [0, -4, 5, -2, 0],
                  }
                : {
                    // Travel the full height of the video area and keep going a little
                    // past the top so the fade-out happens off stage.
                    y: -(height + 120),
                    x: [
                      0,
                      reaction.drift,
                      -reaction.drift * 0.7,
                      reaction.drift * 0.45,
                      -reaction.drift * 0.2,
                    ],
                    opacity: [0, 1, 1, 1, 0],
                    scale: [0.5, 1, 1, 0.95],
                  }
            }
            exit={{ opacity: 0 }}
            transition={{ duration: reaction.duration, ease: 'easeOut', delay: reaction.delay }}
            className="absolute select-none"
            style={{ left: `${reaction.startX}%`, bottom: 4 }}
          >
            <div
              className={`flex items-center gap-1 rounded-full p-1 shadow-[0_16px_40px_-12px_rgba(0,0,0,0.85)] ring-1 backdrop-blur-md ${
                reaction.kind === 'gift'
                  ? 'bg-[#1a1308]/95 ring-amber-300/55'
                  : 'bg-[#141416]/95 ring-white/10'
              }`}
            >
              <span className="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-full bg-white/10 text-[11px] font-bold uppercase text-white/70">
                {reaction.photo ? (
                  <img
                    src={reaction.photo}
                    alt=""
                    className="h-full w-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  (reaction.name || 'S').slice(0, 1)
                )}
              </span>
              <span
                className={`grid shrink-0 place-items-center rounded-full bg-[#2a2a2e] leading-none ${
                  reaction.kind === 'gift' ? 'h-10 w-10 text-[26px]' : 'h-9 w-9 text-[20px]'
                }`}
              >
                {reaction.emoji}
              </span>
              {reaction.kind === 'gift' && reaction.amount ? (
                <span className="mr-1 rounded-full bg-amber-400 px-1.5 py-0.5 text-[10px] font-black leading-none text-black">
                  +{reaction.amount}
                </span>
              ) : null}
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

/**
 * The same reaction picker used on the live page: sound reactions first, then
 * the quick silent emoji row. It is fixed above the control bar so it is never
 * clipped by a scrolling row of controls.
 */
export function ReactionPicker({
  open,
  allowReactions = true,
  onSend,
  bottomClassName = 'bottom-[calc(88px+env(safe-area-inset-bottom))] sm:bottom-[100px]',
}: {
  open: boolean;
  allowReactions?: boolean;
  onSend: (emoji: string, sound?: ReactionSound) => void;
  /** Lets a taller control bar lift the picker so it never overlaps its buttons. */
  bottomClassName?: string;
}) {
  return (
    <AnimatePresence>
      {open && allowReactions && (
        <motion.div
          initial={{ opacity: 0, y: 12, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 12, scale: 0.97 }}
          className={`fixed ${bottomClassName} left-1/2 z-[70] w-max max-w-[calc(100vw-16px)] -translate-x-1/2 rounded-2xl border border-white/10 bg-black/85 px-2 py-2 shadow-2xl backdrop-blur-2xl sm:px-3`}
        >
          <div className="flex flex-col items-center gap-1.5 sm:flex-row sm:justify-center sm:gap-2">
            <div className="flex items-center justify-center gap-1 sm:gap-2">
              {SOUND_REACTIONS.map(item => (
                <button
                  key={item.sound}
                  type="button"
                  onClick={() => onSend(item.emoji, item.sound)}
                  title={`${item.label} (with sound)`}
                  className="flex w-[52px] shrink-0 flex-col items-center gap-1 rounded-xl bg-white/[0.05] px-1 py-1.5 transition-colors hover:bg-white/10 active:scale-95 sm:w-[58px]"
                >
                  <span className="text-base leading-none sm:text-lg">{item.emoji}</span>
                  <span className="flex h-2 items-end gap-[2px] text-white/35" aria-hidden>
                    {[4, 7, 5, 6, 3].map((bar, index) => (
                      <span
                        key={index}
                        className="w-[2px] rounded-full bg-current"
                        style={{ height: `${bar}px` }}
                      />
                    ))}
                  </span>
                </button>
              ))}
            </div>

            <span className="hidden h-8 w-px shrink-0 bg-white/10 sm:block" aria-hidden />

            <div className="flex w-full items-center justify-center gap-0.5 sm:w-auto sm:gap-1">
              {QUIET_REACTIONS.map(emoji => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => onSend(emoji)}
                  title={`React with ${emoji}`}
                  className="grid h-7 min-w-0 flex-1 place-items-center rounded-lg text-[15px] transition-transform hover:scale-110 hover:bg-white/10 active:scale-95 sm:h-10 sm:w-10 sm:flex-none sm:text-lg"
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
