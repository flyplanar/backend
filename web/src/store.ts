import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { Library, Session, User } from './api.ts';
import type { Trip } from './trips.ts';

/** What every signed-in page shares. */
export interface Shared {
  session: Session & { user: User };
  library: Library;
  trips: Trip[];
  trash: Trip[];
  reloadLibrary: () => Promise<void>;
  reloadSession: () => Promise<void>;
  signOut: () => Promise<void>;
  /** Shows a short message, with an optional way back. */
  tell: (message: string, undo?: () => Promise<unknown>) => void;
  changeLanguage: (language: 'en' | 'fr') => void;
}

export const SharedContext = createContext<Shared | null>(null);
export const useShared = (): Shared => useContext(SharedContext)!;
