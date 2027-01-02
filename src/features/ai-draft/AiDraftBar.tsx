import { useEffect, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp,
  MessageCircleQuestion,
  PenLine,
  RotateCcw,
  Sparkles,
  Square,
  TrendingUp,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import {
  formatAiDraftReset,
  type AiDraftKind,
} from '../../lib/aiDraft';
import AiDraftMascot, { type MascotMood } from './AiDraftMascot';
import {
  INTENT_STARTERS,
  useAiDraft,
  type AiDraftTone,
  type ComposerTextSnapshot,
} from './useAiDraft';

const INTENT_ORDER: AiDraftKind[] = ['shiplog', 'feedback', 'post'];

const INTENT_ICONS: Record<AiDraftKind, LucideIcon> = {
  shiplog: TrendingUp,
  feedback: MessageCircleQuestion,
  post: PenLine,
};

const TONES: { id: AiDraftTone; label: string }[] = [
  { id: 'shorter', label: 'Shorter' },
  { id: 'warmer', label: 'Warmer' },
  { id: 'direct', label: 'More direct' },
];

const BUSY_LABELS: Record<AiDraftTone, string> = {
  shorter: 'Kith is tightening it up…',
  warmer: 'Kith is warming it up…',
  direct: 'Kith is sharpening it…',
};

const chipClass =
  'inline-flex items-center gap-1.5 rounded-full border border-border bg-background/60 px-2.5 py-1 text-[11.5px] font-semibold tracking-[-0.01em] text-muted-foreground transition-all duration-150 hover:border-primary/35 hover:bg-primary/[0.07] hover:text-foreground active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40 dark:bg-white/[0.05]';

const primaryChipClass =
  'inline-flex items-center gap-1.5 rounded-full bg-primary px-3 py-1 text-[11.5px] font-semibold tracking-[-0.01em] text-primary-foreground shadow-glow-primary transition-all duration-150 hover:brightness-105 active:scale-[0.98]';

const quietButtonClass =
  'inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold text-muted-foreground transition-all duration-150 hover:bg-muted hover:text-foreground active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40';

export interface AiDraftBarProps {
  uid: string | null;
  isPremium: boolean;
  kind: AiDraftKind;
  /** The composer's current markdown text. */
  currentText: string;
  applyText: (text: string) => void;
  getSnapshot: () => ComposerTextSnapshot;
  restoreSnapshot: (snapshot: ComposerTextSnapshot) => void;
  onKindChange: (kind: AiDraftKind) => void;
  resetToken: number;
}

/**
 * "Draft with Kith": a helper row inside the composer. The user gives Kith a
 * rough idea, Kith writes directly into the normal editable composer, and the
 * user still publishes with the normal Post button.
 */
export default function AiDraftBar({
  uid,
  isPremium,
  kind,
  currentText,
  applyText,
  getSnapshot,
  restoreSnapshot,
  onKindChange,
  resetToken,
}: AiDraftBarProps) {
  const draft = useAiDraft({
    uid,
    isPremium,
    kind,
    currentText,
    applyText,
    getSnapshot,
    restoreSnapshot,
    onKindChange,
    resetToken,
  });

  const {
    input,
    setInput,
    inputRef,
    busy,
    notice,
    dismissNotice,
    usage,
    exhausted,
    refineMode,
    canUndo,
    pendingGoal,
    pendingDraft,
    lastGoal,
    activeTone,
    successPulse,
    submitInput,
    pickIntent,
    applyTone,
    stop,
    retry,
    confirmReplace,
    cancelReplace,
    applyPendingDraft,
    discardPendingDraft,
    undoDraft,
  } = draft;

  const [focused, setFocused] = useState(false);
  const [celebrating, setCelebrating] = useState(false);

  useEffect(() => {
    if (!successPulse) return;
    setCelebrating(true);
    const timer = setTimeout(() => setCelebrating(false), 900);
    return () => clearTimeout(timer);
  }, [successPulse]);

  if (!uid) return null;

  const mood: MascotMood = busy
    ? 'working'
    : celebrating
      ? 'celebrate'
      : exhausted || notice?.type === 'error'
        ? 'sleeping'
        : 'idle';

  const showAttribution = draft.showAttribution;
  const placeholder = exhausted
    ? "You've used your 7 free drafts this month"
    : refineMode
      ? 'Ask Kith to change something…'
      : 'Tell Kith what you want to post about…';

  const busyLabel = activeTone ? BUSY_LABELS[activeTone] : 'Kith is drafting…';

  const showToneChips = !busy && !pendingGoal && !pendingDraft && !notice && refineMode && !exhausted;
  const showIntentChips =
    !busy && !pendingGoal && !pendingDraft && !notice && focused && !refineMode && !exhausted && !currentText.trim() && !input.trim();

  const canSend = !!input.trim() && !exhausted && !pendingGoal && !pendingDraft;

  const fillInput = (value: string) => {
    setInput(value);
    requestAnimationFrame(() => {
      const field = inputRef.current;
      if (!field) return;
      field.focus();
      const end = field.value.length;
      field.setSelectionRange(end, end);
    });
  };

  const lowTrials = !isPremium && !!usage && usage.remaining === 1;
  const usageCaption =
    !isPremium && usage && usage.remaining !== null && !exhausted ? (
      <span
        className={cn(
          'ml-auto inline-flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums',
          lowTrials ? 'font-medium text-warning' : 'text-faint',
        )}
      >
        <span className={cn('h-1.5 w-1.5 rounded-full', lowTrials ? 'bg-warning' : 'bg-primary/60')} aria-hidden="true" />
        {lowTrials ? '1 free draft left this month' : `${usage.remaining} of ${usage.limit} free drafts left`}
      </span>
    ) : null;

  const resetLabel = usage?.resetsAt ? formatAiDraftReset(usage.resetsAt) : '';

  let leftContent: ReactNode = null;

  if (pendingGoal) {
    leftContent = (
      <>
        <span className="text-[12px] text-muted-foreground">Replace your edits with Kith&apos;s version?</span>
        <button type="button" onClick={confirmReplace} className={primaryChipClass}>
          Replace
        </button>
        <button type="button" onClick={cancelReplace} className={chipClass}>
          Keep editing
        </button>
      </>
    );
  } else if (pendingDraft) {
    leftContent = (
      <>
        <span className="text-[12px] text-muted-foreground">
          Kith finished a draft. Replace your edits with Kith&apos;s version?
        </span>
        <button type="button" onClick={applyPendingDraft} className={primaryChipClass}>
          Use draft
        </button>
        <button type="button" onClick={discardPendingDraft} className={chipClass}>
          Keep mine
        </button>
      </>
    );
  } else if (busy) {
    leftContent = (
      <span className="inline-flex items-center gap-2 text-[12px] font-medium text-muted-foreground">
        <span className="inline-flex items-end gap-[3px]" aria-hidden="true">
          <span className="h-1 w-1 animate-bounce rounded-full bg-primary [animation-delay:-0.3s]" />
          <span className="h-1 w-1 animate-bounce rounded-full bg-primary [animation-delay:-0.15s]" />
          <span className="h-1 w-1 animate-bounce rounded-full bg-primary" />
        </span>
        {busyLabel}
      </span>
    );
  } else if (exhausted) {
    leftContent = (
      <>
        <span className="text-[12px] text-muted-foreground">
          You&apos;ve used your 7 free drafts this month{resetLabel ? ` · Resets ${resetLabel}` : ''}.
        </span>
        {/* A full navigation closes any open compose dialog cleanly before billing loads. */}
        <a href="/billing" className={primaryChipClass}>
          <Sparkles size={11} /> Go Premium
        </a>
      </>
    );
  } else if (notice?.type === 'clarify') {
    leftContent = (
      <>
        <span className="text-[12px] leading-snug text-muted-foreground">{notice.question}</span>
        {notice.suggestions.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => fillInput(suggestion)}
            className={chipClass}
          >
            {suggestion}
          </button>
        ))}
      </>
    );
  } else if (notice?.type === 'refusal') {
    leftContent = (
      <>
        <span className="text-[12px] leading-snug text-muted-foreground">{notice.message}</span>
        <button type="button" onClick={dismissNotice} className={quietButtonClass}>
          Dismiss
        </button>
      </>
    );
  } else if (notice?.type === 'error') {
    leftContent = (
      <>
        <span className="text-[12px] leading-snug text-muted-foreground">{notice.message}</span>
        {lastGoal && (
          <button type="button" onClick={retry} className={quietButtonClass}>
            <RotateCcw size={11} /> Try again
          </button>
        )}
      </>
    );
  } else if (showToneChips) {
    leftContent = (
      <div className="inline-flex items-center gap-0.5 rounded-full border border-border bg-background/60 p-0.5 dark:bg-white/[0.05]">
        {TONES.map((tone) => (
          <button
            key={tone.id}
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => applyTone(tone.id)}
            className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold tracking-[-0.01em] text-muted-foreground transition-all duration-150 hover:bg-surface hover:text-foreground active:scale-[0.98]"
          >
            {tone.label}
          </button>
        ))}
      </div>
    );
  } else if (showIntentChips) {
    leftContent = (
      <>
        {INTENT_ORDER.map((intentKind) => {
          const intent = INTENT_STARTERS[intentKind];
          if (!intent) return null;
          const Icon = INTENT_ICONS[intentKind];
          return (
            <button
              key={intentKind}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pickIntent(intentKind)}
              className={chipClass}
            >
              <Icon size={12} className="text-primary/80" /> {intent.label}
            </button>
          );
        })}
      </>
    );
  }

  const announcement = busy
    ? busyLabel
    : celebrating
      ? 'Draft ready — make it yours.'
      : pendingGoal || pendingDraft
        ? 'Kith finished a draft. Choose whether to replace your edits.'
        : exhausted
          ? "You've used your free drafts this month."
          : notice?.type === 'clarify'
            ? notice.question
            : notice?.type === 'refusal' || notice?.type === 'error'
              ? notice.message
              : '';

  return (
    <div
      className="mt-3"
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>

      <AnimatePresence initial={false}>
        {showAttribution && (
          <motion.div
            key="attribution"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="mb-1.5 flex flex-wrap items-center gap-x-1 gap-y-1 px-1"
          >
            <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 py-1 pl-1 pr-2.5 text-[11px] font-semibold tracking-[-0.01em] text-primary">
              <span className="grid h-4 w-4 place-items-center rounded-full bg-primary/15">
                <Sparkles size={10} />
              </span>
              Draft by Kith
            </span>
            {canUndo && (
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={undoDraft}
                className={quietButtonClass}
              >
                <Undo2 size={11} /> Undo
              </button>
            )}
            {lastGoal && !busy && !exhausted && (
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={retry}
                className={quietButtonClass}
              >
                <RotateCcw size={11} /> Try again
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <div
        className={cn(
          'group relative rounded-card border bg-surface shadow-soft transition-[border-color,box-shadow] duration-300',
          'focus-within:border-primary/35 focus-within:shadow-lift',
          busy || celebrating ? 'border-primary/30' : 'border-border',
        )}
      >
        {/* Soft warm wash behind the input; brightens while Kith is working. */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-card">
          <div
            className={cn(
              'absolute -left-10 -top-16 h-36 w-36 rounded-full bg-primary/10 blur-3xl transition-opacity duration-500',
              busy ? 'opacity-100' : 'opacity-60',
            )}
          />
          <div
            className={cn(
              'absolute -bottom-14 right-6 h-32 w-32 rounded-full bg-accent/10 blur-3xl transition-opacity duration-500',
              busy || celebrating ? 'opacity-100' : 'opacity-50',
            )}
          />
        </div>

        <div className="relative flex items-center gap-1.5 py-1.5 pl-2.5 pr-1.5 sm:gap-2 sm:pl-3">
          <span
            aria-hidden="true"
            className={cn(
              'grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary/10 text-primary transition-colors duration-300',
              busy && 'bg-primary/15',
            )}
          >
            <Sparkles size={15} className={cn(busy && 'animate-pulse')} />
          </span>

          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              if (pendingGoal) cancelReplace();
              if (pendingDraft) discardPendingDraft();
              if (notice) dismissNotice();
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                if (!busy && !pendingGoal && !pendingDraft) submitInput();
              } else if (event.key === 'Escape') {
                if (busy) {
                  event.preventDefault();
                  stop();
                } else if (pendingGoal) {
                  event.preventDefault();
                  cancelReplace();
                } else if (pendingDraft) {
                  event.preventDefault();
                  discardPendingDraft();
                } else if (notice) {
                  event.preventDefault();
                  dismissNotice();
                }
              }
            }}
            maxLength={500}
            disabled={busy || exhausted}
            placeholder={placeholder}
            aria-label="Ask Kith to draft your post"
            className="min-w-0 flex-1 bg-transparent py-2 text-[15px] font-medium tracking-[-0.005em] text-foreground outline-none placeholder:font-normal placeholder:text-faint disabled:cursor-not-allowed disabled:opacity-60"
          />

          {busy ? (
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={stop}
              aria-label="Stop drafting"
              title="Stop drafting"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary/12 text-primary transition-all duration-150 hover:bg-primary/20 active:scale-95"
            >
              <Square size={11} fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={submitInput}
              disabled={!canSend}
              aria-label="Ask Kith"
              title="Ask Kith"
              className={cn(
                'grid h-8 w-8 shrink-0 place-items-center rounded-full transition-all duration-200 active:scale-95',
                canSend
                  ? 'bg-primary text-primary-foreground shadow-glow-primary hover:brightness-105'
                  : 'bg-muted text-faint',
              )}
            >
              <ArrowUp size={15} strokeWidth={2.4} />
            </button>
          )}

          <div className="relative flex shrink-0 items-center justify-center">
            <span
              aria-hidden="true"
              className={cn(
                'absolute inset-1.5 rounded-full blur-lg transition-all duration-500',
                busy || celebrating ? 'bg-primary/25' : 'bg-primary/10',
              )}
            />
            <AiDraftMascot mood={mood} className="relative" />
          </div>
        </div>

        <AnimatePresence initial={false}>
          {(leftContent || usageCaption) && (
            <motion.div
              key="meta"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className="relative overflow-hidden"
            >
              <div className="mx-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border/70 px-0.5 pb-2.5 pt-2 sm:mx-3">
                {leftContent && <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{leftContent}</div>}
                {usageCaption}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
