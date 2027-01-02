import { useEffect, useRef, useState } from 'react';
import { BotAvatar, type BotAvatarState } from 'bot-avatars';
import { AI_DRAFT_BOT } from '../../components/loading/botPresets';
import { cn } from '../../lib/cn';

export type MascotMood = 'idle' | 'working' | 'sleeping' | 'celebrate';

/**
 * Kith's drafting mascot: the same clover bot shown on boot, perched beside the
 * helper input. It is decorative — the helper's live region announces state —
 * so reduced-motion users get a still pose and screen readers hear one status.
 */
export default function AiDraftMascot({ mood, className }: { mood: MascotMood; className?: string }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [onScreen, setOnScreen] = useState(true);
  const [tabVisible, setTabVisible] = useState(() => typeof document === 'undefined' || !document.hidden);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => setOnScreen(entries[0]?.isIntersecting ?? true),
      { threshold: 0.05 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onVisibility = () => setTabVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  const state: BotAvatarState =
    mood === 'working' || mood === 'celebrate' ? 'working' : mood === 'sleeping' ? 'sleeping' : 'default';

  return (
    <div ref={wrapRef} className={cn('shrink-0', className)} aria-hidden="true">
      <BotAvatar
        type={AI_DRAFT_BOT.type}
        face={AI_DRAFT_BOT.face}
        state={state}
        speed={mood === 'celebrate' ? 1.35 : 1}
        size="clamp(36px, 8vw, 48px)"
        interactive
        paused={!onScreen || !tabVisible}
        theme="auto"
        aria-hidden="true"
        className="block"
      />
    </div>
  );
}
