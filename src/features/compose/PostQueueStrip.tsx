import { useEffect, useId, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { usePostQueue } from './PostQueueContext';
import PostQueueCard from './PostQueueCard';

/**
 * Compact progress row at the top of the create-post composer.
 *
 * Registers its on-screen state with the queue so the floating card takes over as soon
 * as the composer is off screen or the user leaves the feed.
 */
export default function PostQueueStrip() {
  const { jobs, retry, edit, dismiss, setStripVisible } = usePostQueue();
  const navigate = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const stripId = useId();
  const hasJobs = jobs.length > 0;

  useEffect(() => {
    if (!hasJobs) {
      setStripVisible(stripId, false);
      return;
    }
    const element = ref.current;
    if (!element) return;

    setStripVisible(stripId, true);
    const observer = new IntersectionObserver(
      ([entry]) => setStripVisible(stripId, entry.isIntersecting),
      { threshold: 0.25 },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      setStripVisible(stripId, false);
    };
  }, [hasJobs, setStripVisible, stripId]);

  if (!hasJobs) return null;

  const featured = jobs.find((job) => job.status === 'failed') ?? jobs[0];
  const more = jobs.filter((job) => job.id !== featured.id).length;

  return (
    <div ref={ref}>
      <PostQueueCard
        job={featured}
        more={more}
        onRetry={() => retry(featured.id)}
        onEdit={() => edit(featured.id)}
        onDismiss={() => dismiss(featured.id)}
        onView={
          featured.postId ? () => navigate(`/post/${featured.postId}`) : undefined
        }
      />
    </div>
  );
}
