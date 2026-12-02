import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { Badge } from '../components/ui';
import MarketplaceBrowser from '../components/marketplace/MarketplaceBrowser';

/**
 * Signed-in market. The catalogue itself is shared with the public marketplace, so the listings,
 * filters and ranking are identical on both surfaces; only the chrome differs.
 */
export default function MarketplacePage() {
  return (
    <div className="h-full w-full overflow-y-auto custom-scrollbar text-foreground">
      <section className="relative overflow-hidden border-b border-border bg-[var(--ds-brand-ink)] text-[var(--ds-brand-cream)]">
        <img
          src="/marketplace/hero-market.png"
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 h-full w-full object-cover object-right opacity-40 md:opacity-100"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[var(--ds-brand-ink)] via-[var(--ds-brand-ink)]/80 to-transparent md:via-[var(--ds-brand-ink)]/55" />
        <div className="relative mx-auto max-w-[1280px] px-6 pb-12 pt-14 md:pb-14">
          <div className="flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
            <div className="max-w-2xl space-y-3">
              <Badge variant="primary">Digital products</Badge>
              <h1 className="font-display text-4xl font-extrabold tracking-tight md:text-5xl">
                Creator <span className="text-primary">Market</span>
              </h1>
              <p className="text-base leading-relaxed text-[var(--ds-brand-cream)]/70">
                Courses, e-books, templates and tools from creators you can learn from and build with.
                Priced in naira.
              </p>
            </div>
            <Link
              to="/studio/products/new"
              className="inline-flex shrink-0 items-center gap-2 self-start rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground shadow-glow-primary transition-colors hover:bg-[var(--ds-primary-hover)] md:self-auto"
            >
              <Plus size={18} /> Start selling
            </Link>
          </div>
        </div>
      </section>

      <MarketplaceBrowser className="pt-10" />
    </div>
  );
}
