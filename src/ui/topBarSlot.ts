import { createContext } from 'react';

/** Where an open viewer may portal its own top bar buttons. */
export const TopBarSlot = createContext<HTMLElement | null>(null);
