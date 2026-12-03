import { BotAvatar } from 'bot-avatars';
import { cn } from '../../lib/cn';
import { LOADING_BOTS, LOADING_BOT_LABELS, type LoadingSegment } from './botPresets';

export interface LoadingBotProps {
  segment: LoadingSegment;
  /** Override the preset size. Defaults to the segment's own size. */
  size?: number | string;
  /** Override the preset label. */
  label?: string;
  /** The surface the avatar sits on. Use `dark` for always-dark rooms. */
  theme?: 'auto' | 'dark' | 'light';
  /** Show the label under the bot as well as announcing it. */
  caption?: boolean;
  /**
   * Render a quiet, decorative bot inside an existing live region. It will not
   * announce itself, which avoids duplicate loading messages.
   */
  decorative?: boolean;
  className?: string;
}

/**
 * One loading avatar for a whole region. The canvas is hidden from assistive
 * tech and the wrapper carries the status text, so a screen reader hears the
 * loading message exactly once. `bot-avatars` already honours reduced motion.
 */
export function LoadingBot({
  segment,
  size,
  label,
  theme = 'auto',
  caption = false,
  decorative = false,
  className,
}: LoadingBotProps) {
  const preset = LOADING_BOTS[segment];
  const copy = LOADING_BOT_LABELS[segment];
  const message = label ?? copy.label;

  const bot = (
    <BotAvatar
      type={preset.type}
      face={preset.face}
      state={preset.state}
      size={size ?? preset.size}
      hat={preset.hat}
      headphones={preset.headphones}
      whirl={preset.whirl}
      theme={theme}
      interactive={false}
      aria-hidden
      className="shrink-0"
    />
  );

  if (decorative) {
    return <span className={cn('inline-flex shrink-0', className)}>{bot}</span>;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={cn('inline-flex flex-col items-center gap-2 text-center', className)}
    >
      {bot}
      {caption ? (
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
          {message}
        </p>
      ) : (
        <span className="sr-only">{message}</span>
      )}
    </div>
  );
}

export default LoadingBot;
