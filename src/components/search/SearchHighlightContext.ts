import { createContext } from 'react';

/**
 * Ids of transactions matching the active search. Entry chips anywhere on
 * the calendar read it to mark themselves, without threading a prop through
 * the grid, agenda and day-detail components.
 */
export const SearchHighlightContext = createContext<ReadonlySet<number>>(new Set());
