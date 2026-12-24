import { cn } from '../../lib/cn';

interface HostTagProps {
  /** Amber pill on dark stage surfaces, primary tint on light surfaces. */
  tone?: 'amber' | 'primary';
  /** Override for co-host markers; defaults to "Host". */
  label?: string;
  className?: string;
}

/** Marks the person hosting a live event or session, placed beside their name. */
export default function HostTag({ tone = 'amber', label = 'Host', className }: HostTagProps) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[8px] font-black uppercase leading-none tracking-wide',
        tone === 'amber' ? 'bg-amber-400 text-black' : 'bg-primary/20 text-primary',
        className,
      )}
    >
      {label}
    </span>
  );
}
