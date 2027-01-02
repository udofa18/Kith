import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  AI_DRAFT_MONTHLY_TRIALS,
  freeAiDraftUsage,
  type AiDraftKind,
  type AiDraftUsage,
} from '../../lib/aiDraft';
import {
  AiDraftRequestError,
  readAiDraftUsage,
  requestAiDraft,
  type AiDraftRequest,
} from './api';

/** The slice of composer state the helper saves and restores for Undo. */
export interface ComposerTextSnapshot {
  content: string;
  plainContent: string;
  charCount: number;
}

export type AiDraftTone = 'shorter' | 'warmer' | 'direct';

export type AiDraftNotice =
  | { type: 'clarify'; question: string; suggestions: string[] }
  | { type: 'refusal'; message: string }
  | { type: 'error'; message: string };

interface DraftGoal {
  mode: 'initial' | 'refine';
  prompt?: string;
  instruction?: string;
  tone?: AiDraftTone;
}

interface UndoEntry {
  snapshot: ComposerTextSnapshot;
  attributed: boolean;
  lastAiText: string;
}

export interface UseAiDraftOptions {
  uid: string | null;
  isPremium: boolean;
  kind: AiDraftKind;
  /** The composer's current markdown text. */
  currentText: string;
  applyText: (text: string) => void;
  getSnapshot: () => ComposerTextSnapshot;
  restoreSnapshot: (snapshot: ComposerTextSnapshot) => void;
  onKindChange: (kind: AiDraftKind) => void;
  /** Bump after a post is published so the helper returns to its starting state. */
  resetToken: number;
}

export const TONE_INSTRUCTIONS: Record<AiDraftTone, string> = {
  shorter: 'Make it shorter and tighter while keeping the core message and facts.',
  warmer: 'Make it warmer, friendlier and more personal without changing the facts.',
  direct: 'Make it more direct and to the point: lead with the point, cut filler, stay respectful.',
};

export const INTENT_STARTERS: Record<AiDraftKind, { label: string; starter: string } | null> = {
  post: { label: 'Start a discussion', starter: 'A thought I want to share: ' },
  shiplog: { label: 'Share a win', starter: 'A win from today: ' },
  feedback: { label: 'Ask a question', starter: "I'd love feedback on: " },
};

function needsReplaceConfirm(text: string, attributed: boolean, lastAiText: string): boolean {
  if (!text.trim()) return false;
  return !(attributed && text === lastAiText);
}

export function useAiDraft(options: UseAiDraftOptions) {
  const { uid, isPremium, kind, currentText, resetToken } = options;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [notice, setNotice] = useState<AiDraftNotice | null>(null);
  const [attributed, setAttributedState] = useState(false);
  const attributedRef = useRef(false);
  const [lastAiText, setLastAiTextState] = useState('');
  const lastAiTextRef = useRef('');
  const [undo, setUndo] = useState<UndoEntry | null>(null);
  const [usage, setUsageState] = useState<AiDraftUsage | null>(null);
  const usageEpochRef = useRef(0);
  const [pendingGoal, setPendingGoal] = useState<DraftGoal | null>(null);
  const [pendingDraft, setPendingDraft] = useState<{ text: string; goal: DraftGoal } | null>(null);
  const [lastGoal, setLastGoal] = useState<DraftGoal | null>(null);
  const [activeTone, setActiveTone] = useState<AiDraftTone | null>(null);
  const [successPulse, setSuccessPulse] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const runIdRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const setAttributed = (value: boolean) => {
    attributedRef.current = value;
    setAttributedState(value);
  };
  const setLastAiText = (value: string) => {
    lastAiTextRef.current = value;
    setLastAiTextState(value);
  };
  const applyUsage = (next: AiDraftUsage) => {
    usageEpochRef.current += 1;
    setUsageState(next);
  };

  // Read this month's allowance for free accounts, and refresh it when the tab regains focus
  // (another tab may have spent trials, or the month may have rolled over).
  useEffect(() => {
    if (!uid || isPremium) {
      setUsageState(null);
      return;
    }
    let active = true;
    const load = () => {
      const epoch = usageEpochRef.current;
      readAiDraftUsage(uid).then((next) => {
        if (active && epoch === usageEpochRef.current) setUsageState(next);
      });
    };
    load();
    const onFocus = () => {
      if (!busyRef.current) load();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
    };
  }, [uid, isPremium]);

  const abortActive = () => {
    runIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    busyRef.current = false;
  };

  // This helper instance lives for the whole composer session; clear its state after a post
  // is published while keeping the usage counter that the server reported.
  useEffect(() => {
    abortActive();
    setInput('');
    setBusy(false);
    setNotice(null);
    setAttributed(false);
    setLastAiText('');
    setUndo(null);
    setPendingGoal(null);
    setPendingDraft(null);
    setLastGoal(null);
    setActiveTone(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetToken]);

  useEffect(() => () => abortActive(), []);

  const exhausted = !isPremium && !!usage && usage.remaining === 0;
  const hasText = currentText.trim().length > 0;
  const showAttribution = attributed && hasText;
  const refineMode = attributed && hasText;

  const finishDraftApply = (text: string, goal: DraftGoal) => {
    const opts = optionsRef.current;
    setUndo({
      snapshot: opts.getSnapshot(),
      attributed: attributedRef.current,
      lastAiText: lastAiTextRef.current,
    });
    opts.applyText(text);
    setAttributed(true);
    setLastAiText(text);
    setPendingDraft(null);
    setPendingGoal(null);
    setInput('');
    setNotice(null);
    setLastGoal(goal);
    setSuccessPulse((value) => value + 1);
  };

  const execute = async (goal: DraftGoal, baseText: string) => {
    const opts = optionsRef.current;
    if (busyRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;
    const runId = ++runIdRef.current;
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    setPendingGoal(null);
    setPendingDraft(null);
    setActiveTone(goal.tone ?? null);
    setLastGoal(goal);

    const request: AiDraftRequest =
      goal.mode === 'refine'
        ? { instruction: goal.instruction, kind: opts.kind, currentDraft: baseText }
        : {
            prompt: goal.prompt,
            kind: opts.kind,
            currentDraft: baseText.trim() ? baseText : undefined,
          };

    try {
      const response = await requestAiDraft(request, controller.signal);
      if (controller.signal.aborted || runId !== runIdRef.current) return;
      applyUsage(response.usage);

      if (response.result === 'draft') {
        const latest = optionsRef.current;
        if (latest.currentText !== baseText) {
          // The user kept writing while Kith worked; ask before replacing their edits.
          setPendingDraft({ text: response.text, goal });
          return;
        }
        finishDraftApply(response.text, goal);
        return;
      }

      if (response.result === 'clarify') {
        setNotice({ type: 'clarify', question: response.question, suggestions: response.suggestions });
        return;
      }
      setNotice({ type: 'refusal', message: response.message });
    } catch (error) {
      if (controller.signal.aborted || runId !== runIdRef.current) return;
      if (error instanceof AiDraftRequestError) {
        if (error.usage) applyUsage(error.usage);
        if (error.code === 'trial_exhausted') {
          applyUsage(error.usage ?? freeAiDraftUsage(AI_DRAFT_MONTHLY_TRIALS));
          setNotice(null);
        } else if (error.code === 'rate_limited') {
          setNotice({ type: 'error', message: 'Kith is getting a lot of requests. Try again in a minute.' });
        } else if (error.code === 'unauthorized') {
          setNotice({ type: 'error', message: 'Sign in again to use Kith.' });
        } else {
          setNotice({ type: 'error', message: "Kith couldn't finish that draft." });
        }
      } else {
        setNotice({ type: 'error', message: "Kith couldn't finish that draft." });
      }
    } finally {
      if (runId === runIdRef.current) {
        busyRef.current = false;
        setBusy(false);
        setActiveTone(null);
        if (abortRef.current === controller) abortRef.current = null;
      }
    }
  };

  const runGoal = (goal: DraftGoal) => {
    if (busyRef.current || exhausted) return;
    const opts = optionsRef.current;
    if (goal.mode === 'initial' && !goal.prompt?.trim()) return;
    if (goal.mode === 'refine' && !opts.currentText.trim()) return;
    const baseText = opts.currentText;
    if (needsReplaceConfirm(baseText, attributedRef.current, lastAiTextRef.current)) {
      setPendingGoal(goal);
      return;
    }
    void execute(goal, baseText);
  };

  const submitInput = () => {
    const text = input.trim();
    if (!text || busy || exhausted) return;
    if (attributedRef.current && optionsRef.current.currentText.trim()) {
      runGoal({ mode: 'refine', instruction: text });
    } else {
      runGoal({ mode: 'initial', prompt: text });
    }
  };

  const pickIntent = (nextKind: AiDraftKind) => {
    const intent = INTENT_STARTERS[nextKind];
    if (!intent || busy || exhausted) return;
    optionsRef.current.onKindChange(nextKind);
    setInput(intent.starter);
    setNotice(null);
    setPendingGoal(null);
    requestAnimationFrame(() => {
      const field = inputRef.current;
      if (!field) return;
      field.focus();
      const end = field.value.length;
      field.setSelectionRange(end, end);
    });
  };

  const applyTone = (tone: AiDraftTone) => {
    if (!optionsRef.current.currentText.trim()) return;
    runGoal({ mode: 'refine', instruction: TONE_INSTRUCTIONS[tone], tone });
  };

  const stop = () => {
    if (!busyRef.current) return;
    abortActive();
    setBusy(false);
    setActiveTone(null);
    setPendingGoal(null);
    setPendingDraft(null);
  };

  const retry = () => {
    if (!lastGoal || busy || exhausted) return;
    runGoal(lastGoal);
  };

  const confirmReplace = () => {
    if (!pendingGoal || busy) return;
    void execute(pendingGoal, optionsRef.current.currentText);
  };

  const cancelReplace = () => setPendingGoal(null);

  const applyPendingDraft = () => {
    if (!pendingDraft) return;
    finishDraftApply(pendingDraft.text, pendingDraft.goal);
  };

  const discardPendingDraft = () => setPendingDraft(null);

  const undoDraft = () => {
    if (!undo || busy) return;
    const entry = undo;
    optionsRef.current.restoreSnapshot(entry.snapshot);
    setAttributed(entry.attributed);
    setLastAiText(entry.lastAiText);
    setUndo(null);
    setNotice(null);
    setPendingDraft(null);
  };

  const dismissNotice = () => setNotice(null);

  return {
    input,
    setInput,
    inputRef: inputRef as RefObject<HTMLInputElement | null>,
    busy,
    notice,
    dismissNotice,
    usage,
    exhausted,
    attributed,
    showAttribution,
    refineMode,
    canUndo: !!undo && !busy,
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
  };
}
