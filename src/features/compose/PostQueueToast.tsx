import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { usePostQueue } from './PostQueueContext';
import PostQueueCard from './PostQueueCard';

const QUEUE_TOAST_ID = 'post-queue';

/**
 * Notification-style card for when no composer is on screen.
 *
 * The strip inside the composer and this card are mutually exclusive: PostQueueStrip
 * reports whether it is visible, so the same job is never shown twice.
 */
export default function PostQueueToast() {
  const { jobs, stripVisible, retry, edit, dismiss } = usePostQueue();
  const navigate = useNavigate();

  const featured = jobs.find((job) => job.status === 'failed') ?? jobs[0];
  const signature = jobs
    .map((job) => `${job.id}:${job.status}:${job.progress}:${job.stageLabel}:${job.error ?? ''}`)
    .join('|');

  useEffect(() => {
    if (!featured || stripVisible) {
      toast.dismiss(QUEUE_TOAST_ID);
      return;
    }

    const more = jobs.filter((job) => job.id !== featured.id).length;

    toast.custom(
      () => (
        <PostQueueCard
          job={featured}
          more={more}
          floating
          onRetry={() => retry(featured.id)}
          onEdit={() => edit(featured.id)}
          onDismiss={() => dismiss(featured.id)}
          onView={
            featured.postId
              ? () => navigate(`/post/${featured.postId}`)
              : undefined
          }
        />
      ),
      { id: QUEUE_TOAST_ID, duration: Infinity, position: 'bottom-right' },
    );
  }, [featured, jobs, signature, stripVisible, retry, edit, dismiss, navigate]);

  return null;
}
