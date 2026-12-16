import { useCallback, useRef, useState } from 'react';

/**
 * Local editable copy of a value that may also change remotely.
 * While the draft is unedited, remote changes are adopted; once edited, the draft is kept
 * until saved (draft equals source again) or reset.
 * Returns [draft, setDraft, dirty, reset].
 */
export function useDraft<T>(source: T): [T, (next: T | ((d: T) => T)) => void, boolean, () => void] {
  const srcJson = JSON.stringify(source);
  const baseRef = useRef(srcJson);
  const [draft, setDraftState] = useState<T>(() => structuredClone(source));
  const draftJson = JSON.stringify(draft);

  if (draftJson === srcJson) baseRef.current = srcJson;
  else if (srcJson !== baseRef.current && draftJson === baseRef.current) {
    // Unedited draft: adopt the remote change (setState during render is allowed for own state).
    baseRef.current = srcJson;
    setDraftState(structuredClone(source));
  }

  const setDraft = useCallback((next: T | ((d: T) => T)) => setDraftState(next as T), []);
  const reset = useCallback(() => {
    baseRef.current = srcJson;
    setDraftState(JSON.parse(srcJson) as T);
  }, [srcJson]);
  return [draft, setDraft, draftJson !== srcJson, reset];
}
