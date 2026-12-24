import { useEffect, useState } from 'react';

// Hash routes work on any static host (no server rewrites needed):
//   #/                 public stories        #/story/<id>  public story page
//   #/signin           sign in               #/review      editorial queue
//   #/new              write a story         #/media       media library
//   #/admin            administration        #/users       user roles
export function parseHash(hash) {
  const path = String(hash || '').replace(/^#/, '') || '/';
  const [pathname, query = ''] = path.split('?');
  const parts = pathname.split('/').filter(Boolean);
  return { name: parts[0] || 'home', id: parts[1] || null, params: new URLSearchParams(query) };
}

export function useRoute() {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => {
      setRoute(parseHash(window.location.hash));
      window.scrollTo({ top: 0 });
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export function navigate(path) {
  window.location.hash = path.startsWith('#') ? path : '#' + path;
}

export const storyHref = (id) => '#/story/' + id;
