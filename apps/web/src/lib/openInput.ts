import { createContext } from 'react';

/** Switches the staff page to the input console with a matchup selected. Null where there is no such tab. */
export const OpenInputContext = createContext<((matchupId: string) => void) | null>(null);
