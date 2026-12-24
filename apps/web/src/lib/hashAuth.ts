import { useLocation } from 'react-router';

/** The link secret in the URL fragment (#t=...). It never goes into query strings. */
export function useHashSecret(): string | null {
  const { hash } = useLocation();
  return hash ? new URLSearchParams(hash.slice(1)).get('t') : null;
}
