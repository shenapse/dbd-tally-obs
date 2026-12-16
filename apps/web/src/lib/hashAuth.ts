import { useEffect, useState } from 'react';

/** Read the link secret from the URL fragment (#t=...). It never goes into query strings. */
export function readHashSecret(): string | null {
  const h = window.location.hash.replace(/^#/, '');
  if (!h) return null;
  return new URLSearchParams(h).get('t');
}

export function useHashSecret(): string | null {
  const [secret, setSecret] = useState(readHashSecret);
  useEffect(() => {
    const on = () => setSecret(readHashSecret());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return secret;
}
