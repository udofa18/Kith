import { cn } from '../../lib/cn';

/** Small count pill for unseen live-chat messages. */
export default function UnreadBadge({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;

  return (
    <span
      aria-label={`${count} unread ${count === 1 ? 'message' : 'messages'}`}
      className={cn(
        'inline-flex h-4 min-w-[16px] shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-black leading-none text-white',
        className,
      )}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}
