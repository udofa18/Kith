import { useLocation, Link, NavLink, Outlet } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowUpRight,
  BarChart3,
  ExternalLink,
  Package,
  Plus,
  ReceiptText,
  Settings,
  Store,
  Users,
  Wallet,
  Zap,
} from 'lucide-react';
import { auth } from '../../firebase';
import { fetchStorefront } from '../../lib/studio';
import { cn } from '../../lib/cn';

const NAV = [
  { to: '/studio', label: 'Overview', icon: BarChart3, end: true },
  { to: '/studio/products', label: 'Products', icon: Package },
  { to: '/studio/orders', label: 'Orders', icon: ReceiptText },
  { to: '/studio/customers', label: 'Customers', icon: Users },
  { to: '/studio/xp', label: 'XP history', icon: Zap },
  { to: '/studio/payouts', label: 'Payouts', icon: Wallet },
  { to: '/studio/settings', label: 'Storefront', icon: Settings },
] as const;

const TITLES: Record<string, string> = {
  '/studio': 'Overview',
  '/studio/products': 'Products',
  '/studio/orders': 'Orders',
  '/studio/customers': 'Customers',
  '/studio/xp': 'XP history',
  '/studio/payouts': 'Payouts',
  '/studio/settings': 'Storefront settings',
};

export default function StudioLayout() {
  const uid = auth.currentUser?.uid ?? '';
  const location = useLocation();
  const { data: storefront } = useQuery({
    queryKey: ['storefront', uid],
    queryFn: () => fetchStorefront(uid),
    enabled: !!uid,
    staleTime: 60_000,
  });

  const shopPath = storefront?.handle ? `/creators/${storefront.handle}/shop` : `/creators/${uid}/shop`;
  const isEditor = /^\/studio\/products\/(new|[^/]+\/edit)/.test(location.pathname);
  const title = isEditor ? 'Listing editor' : TITLES[location.pathname] ?? 'Creator studio';

  return (
    <div className="min-h-full bg-background">
      <header className="border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="mx-auto w-full max-w-6xl px-4 pb-0 pt-5 sm:px-6 sm:pt-7">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.22em] text-muted-foreground">
                <Store size={12} /> Creator studio
              </p>
              <h1 className="mt-1.5 font-display text-2xl font-bold tracking-[-0.03em] sm:text-3xl">{title}</h1>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
                {storefront?.handle ? (
                  <>
                    <span className="font-mono text-xs text-foreground/70">@{storefront.handle}</span>
                    <span className="text-faint">·</span>
                    <Link
                      to={shopPath}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
                    >
                      View shop <ExternalLink size={11} />
                    </Link>
                  </>
                ) : (
                  <span>Your listings, orders and payouts in one place.</span>
                )}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Link
                to="/studio/products/new"
                className="inline-flex h-9 items-center gap-1.5 rounded-control bg-primary px-3.5 text-xs font-bold text-primary-foreground shadow-glow-primary transition-colors hover:bg-[var(--ds-primary-hover)]"
              >
                <Plus size={14} /> New listing
              </Link>
            </div>
          </div>

          <nav aria-label="Studio sections" className="mt-4 flex gap-0.5 overflow-x-auto no-scrollbar">
            {NAV.map(item => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={'end' in item ? item.end : false}
                  className={({ isActive }) =>
                    cn(
                      'group relative flex shrink-0 items-center gap-2 px-3 py-3 text-[13px] font-semibold transition-colors',
                      isActive
                        ? 'text-foreground'
                        : 'text-muted-foreground hover:text-foreground',
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      <Icon size={15} className={isActive ? 'text-primary' : 'text-faint group-hover:text-muted-foreground'} />
                      {item.label}
                      {isActive && <span className="absolute inset-x-2 -bottom-px h-[2px] rounded-full bg-primary" />}
                    </>
                  )}
                </NavLink>
              );
            })}
            <Link
              to={shopPath}
              className="ml-auto hidden shrink-0 items-center gap-1.5 px-3 py-3 text-[12px] font-semibold text-muted-foreground transition-colors hover:text-foreground sm:flex"
            >
              Shop page <ArrowUpRight size={13} />
            </Link>
          </nav>
        </div>
      </header>

      <div className="mx-auto w-full max-w-6xl px-4 py-6 pb-16 sm:px-6 sm:py-8">
        <Outlet />
      </div>
    </div>
  );
}
