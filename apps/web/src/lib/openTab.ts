import { createContext } from 'react';

/** Switches the staff page to the Stages tab. Null where there is no such tab. */
export const OpenStagesContext = createContext<(() => void) | null>(null);
