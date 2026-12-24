import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BookMarked, ExternalLink, Github, Star } from 'lucide-react';
import { fetchGithubProfile } from './github';

const formatCount = (value: number) =>
  Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(Number.isFinite(value) ? value : 0);

/**
 * GitHub card on a profile. Renders only when the member has left GitHub in their showcase and
 * the stats document is readable (rules deny reads while the owner has hidden it).
 */
export default function GithubCard({
  uid,
  isMe,
  showStars,
  showRepos,
  showLanguages,
}: {
  uid: string;
  isMe: boolean;
  showStars: boolean;
  showRepos: boolean;
  showLanguages: boolean;
}) {
  const { data: github, isLoading } = useQuery({
    queryKey: ['github-profile', uid],
    queryFn: () => fetchGithubProfile(uid),
    staleTime: 60_000,
    retry: false,
  });

  if (isLoading) return null;

  if (!github) {
    if (!isMe) return null;
    return (
      <Link
        to="/settings?tab=profile"
        className="mt-4 flex items-center justify-between gap-3 rounded-2xl border border-dashed border-black/15 px-4 py-3 text-sm transition-colors hover:border-black/30 dark:border-white/15 dark:hover:border-white/30"
      >
        <span className="flex min-w-0 items-center gap-2 text-black/60 dark:text-white/60">
          <Github size={16} className="shrink-0" />
          <span className="truncate">Connect GitHub to show your stars, repos and top languages</span>
        </span>
        <span className="shrink-0 font-medium text-primary">Connect</span>
      </Link>
    );
  }

  const languages = (github.topLanguages ?? []).slice(0, 4);
  const showStats = showStars || showRepos;
  const hasContent = showStats || (showLanguages && languages.length > 0);
  if (!hasContent) return null;

  return (
    <section
      aria-label="GitHub activity"
      className="mt-4 rounded-2xl border border-black/10 bg-black/[0.02] p-4 dark:border-white/10 dark:bg-white/[0.03]"
    >
      <div className="flex items-center justify-between gap-3">
        <a
          href={github.htmlUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="flex min-w-0 items-center gap-2 font-semibold transition-colors hover:text-primary"
        >
          <Github size={18} className="shrink-0" />
          <span className="truncate">@{github.login}</span>
        </a>
        <a
          href={github.htmlUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open @${github.login} on GitHub`}
          className="shrink-0 text-black/40 transition-colors hover:text-primary dark:text-white/40"
        >
          <ExternalLink size={15} />
        </a>
      </div>

      {showStats && (
        <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          {showStars && (
            <span className="flex items-center gap-1.5" title="Stars across public repositories">
              <Star size={15} className="text-amber-500" />
              <span className="font-semibold tabular-nums">{formatCount(github.totalStars)}</span>
              <span className="text-black/55 dark:text-white/55">Stars</span>
            </span>
          )}
          {showRepos && (
            <span className="flex items-center gap-1.5" title="Public repositories">
              <BookMarked size={15} className="text-primary" />
              <span className="font-semibold tabular-nums">{formatCount(github.publicRepos)}</span>
              <span className="text-black/55 dark:text-white/55">Public repos</span>
            </span>
          )}
        </div>
      )}

      {showLanguages && languages.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {languages.map((language) => (
            <span
              key={language.name}
              className="rounded-full bg-black/5 px-2.5 py-0.5 text-xs font-medium text-black/70 dark:bg-white/10 dark:text-white/70"
            >
              {language.name}
            </span>
          ))}
        </div>
      )}

      {github.syncedAt && (
        <p className="mt-3 text-[11px] text-black/40 dark:text-white/40">
          GitHub stats · updated {new Date(github.syncedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
        </p>
      )}
    </section>
  );
}
