import { CheckCircle2, Circle, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { cn } from '../../lib/cn';

export interface PublishCheckItem {
  key: string;
  label: string;
  hint: string;
  done: boolean;
  required?: boolean;
  /** Editor step that resolves this item, when the checklist is shown inside the editor. */
  step?: number;
  fix?: { label: string; to: string };
}

export default function PublishChecklist({
  items,
  title = 'Publish checklist',
  description,
  className,
  icon: Icon = CheckCircle2,
}: {
  items: PublishCheckItem[];
  title?: string;
  description?: string;
  className?: string;
  icon?: LucideIcon;
}) {
  const required = items.filter(item => item.required !== false);
  const done = required.filter(item => item.done).length;
  const ready = done === required.length;
  const percent = required.length === 0 ? 100 : Math.round((done / required.length) * 100);

  return (
    <section
      className={cn(
        'rounded-panel border border-border bg-surface p-5 shadow-soft',
        ready && 'border-success/30',
        className,
      )}
      aria-label={title}
    >
      <div className="flex items-start gap-3">
        <span
          className={cn(
            'grid h-9 w-9 shrink-0 place-items-center rounded-control',
            ready ? 'bg-success/15 text-success' : 'bg-primary/12 text-primary',
          )}
        >
          <Icon size={17} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-display text-sm font-bold tracking-[-0.02em]">{title}</h3>
            <span className={cn('text-[11px] font-bold tabular-nums', ready ? 'text-success' : 'text-muted-foreground')}>
              {done}/{required.length} done
            </span>
          </div>
          {description && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>}
          <div className="mt-3 h-1.5 overflow-hidden rounded-pill bg-muted" aria-hidden>
            <div
              className={cn('h-full rounded-pill transition-[width] duration-300', ready ? 'bg-success' : 'bg-primary')}
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
      </div>

      <ul className="mt-4 space-y-1.5">
        {items.map(item => (
          <li key={item.key} className="flex items-start gap-2.5 rounded-control px-1 py-1.5">
            <span className={cn('mt-0.5 shrink-0', item.done ? 'text-success' : 'text-faint')}>
              {item.done ? <CheckCircle2 size={16} /> : <Circle size={16} />}
            </span>
            <div className="min-w-0 flex-1">
              <p className={cn('text-[13px] font-semibold leading-snug', item.done && 'text-muted-foreground')}>
                {item.label}
                {item.required === false && <span className="ml-1.5 text-[10px] font-medium text-faint">optional</span>}
              </p>
              {!item.done && <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{item.hint}</p>}
            </div>
            {!item.done && item.fix && (
              <Link
                to={item.fix.to}
                className="shrink-0 self-center rounded-pill border border-border px-2.5 py-1 text-[10px] font-bold text-foreground transition-colors hover:border-border-strong hover:bg-muted"
              >
                {item.fix.label}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
