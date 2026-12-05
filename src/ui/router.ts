// router.ts — 极简 hash 路由：#/report、#/gallery、#/game/<页签>。

import { useEffect, useState } from 'preact/hooks';

/** 当前 hash 拆成路径段：“#/game/launch” → ['game', 'launch']。 */
export function parseHash(hash: string): string[] {
  return hash.replace(/^#\/?/, '').split('/').filter(Boolean);
}

export function navigate(path: string): void {
  const next = `#${path.startsWith('/') ? path : '/' + path}`;
  if (location.hash !== next) location.hash = next;
}

export function useHashRoute(): string[] {
  const [segs, setSegs] = useState(() => parseHash(location.hash));
  useEffect(() => {
    const on = () => setSegs(parseHash(location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return segs;
}
