import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { useLocation } from 'react-router-dom';
import { PenLine, X } from 'lucide-react';
import PostEditor from './PostEditor';
import ConfirmModal from './ConfirmModal';
import { usePostQueue } from '../features/compose/PostQueueContext';
import { requireVerifiedEmail } from '../features/auth/verification';

/**
 * Floating "create post" button plus the dialog it opens.
 * Full-screen sheet on phones, centered dialog on larger screens.
 *
 * Open state lives in the posting queue so a failed post can reopen the dialog with
 * its draft, and so closing on Post is instant while the upload continues.
 */
export default function ComposeFab({ hidden = false }: { hidden?: boolean }) {
  const location = useLocation();
  const { composeOpen, openCompose } = usePostQueue();

  // Views with their own composer or a full-screen layout don't need the floating button.
  const view = new URLSearchParams(location.search).get('view');
  const suppressed = hidden || view === 'messages' || view === 'community';

  return (
    <>
      <AnimatePresence>
        {!suppressed && !composeOpen && (
          <motion.button
            initial={{ scale: 0.8, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.8, opacity: 0 }}
            onClick={() => {
              if (requireVerifiedEmail('create a post')) openCompose();
            }}
            aria-label="Create post"
            title="Create post"
            className="fixed bottom-[calc(4.9rem+env(safe-area-inset-bottom))] right-4 md:bottom-6 md:right-6 z-40 w-14 h-14 rounded-full bg-primary text-white shadow-lg shadow-primary/30 flex items-center justify-center hover:bg-primary/90 active:scale-95 transition"
          >
            <PenLine size={22} />
          </motion.button>
        )}
      </AnimatePresence>
      <ComposeDialog />
    </>
  );
}

export function ComposeDialog() {
  const {
    composeOpen: open,
    composeDraft,
    closeCompose,
    clearComposeDraft,
    discardComposeDraft,
  } = usePostQueue();
  const [dirty, setDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const finishClose = () => {
    setDirty(false);
    closeCompose();
  };

  const requestClose = () => (dirty ? setConfirmDiscard(true) : finishClose());

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') requestClose(); };
    document.addEventListener('keydown', onKey);
    // Keep the page behind from scrolling while the dialog is open.
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, dirty]);

  // Post is now background work: close immediately and let the queue card report progress.
  const onPosted = () => {
    setDirty(false);
    clearComposeDraft();
    closeCompose();
  };

  return createPortal(
    <>
      <AnimatePresence>
        {open && (
          <motion.div
            className="fixed inset-0 z-[90] flex sm:items-start justify-center bg-black/50 backdrop-blur-sm sm:pt-[10vh]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onMouseDown={e => { if (e.target === e.currentTarget) requestClose(); }}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Create post"
              initial={{ y: 24, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 24, opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="w-full h-full sm:h-auto sm:max-w-xl sm:max-h-[80vh] overflow-y-auto bg-background text-black dark:text-white sm:rounded-2xl sm:border border-black/10 dark:border-white/10 shadow-2xl"
            >
              <div className="sticky top-0 z-10 flex items-center justify-between px-3 py-2 bg-background/90 backdrop-blur-md">
                <button onClick={requestClose} aria-label="Close" className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 transition-colors">
                  <X size={20} />
                </button>
                <span className="text-sm font-semibold">Create post</span>
                <span className="w-9" />
              </div>
              <PostEditor
                variant="dialog"
                autoFocus
                initialDraft={composeDraft}
                quotedPostId={composeDraft?.quotedPostId ?? null}
                communityId={composeDraft?.communityId}
                channelId={composeDraft?.channelId}
                onDirtyChange={setDirty}
                onPostCreated={onPosted}
              />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      <ConfirmModal
        isOpen={confirmDiscard}
        onClose={() => setConfirmDiscard(false)}
        onConfirm={() => {
          setConfirmDiscard(false);
          setDirty(false);
          discardComposeDraft();
          closeCompose();
        }}
        title="Discard post?"
        message="What you've written will be lost."
        confirmText="Discard"
      />
    </>,
    document.body,
  );
}
