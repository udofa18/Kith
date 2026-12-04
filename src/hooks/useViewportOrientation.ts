import { useEffect, useState } from 'react';

/** Subscribes to a CSS media query without pulling in a UI library. */
export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() =>
    typeof window === 'undefined' ? false : window.matchMedia(query).matches,
  );

  useEffect(() => {
    const queryList = window.matchMedia(query);
    const update = () => setMatches(queryList.matches);
    update();
    queryList.addEventListener('change', update);
    return () => queryList.removeEventListener('change', update);
  }, [query]);

  return matches;
}

/** True when the viewport is taller than it is wide. */
export function useViewportOrientation() {
  return useMediaQuery('(orientation: portrait)');
}
