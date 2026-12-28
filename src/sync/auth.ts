import type { AuthChangeEvent, User } from '@supabase/supabase-js';
import { clearLocalData } from '../db';
import { getClient, getSession } from './client';
import { withSyncLock } from './lock';
import type { SyncStatus } from './status';

export interface Account {
  id: string;
  email: string | null;
}

const toAccount = (user: User | undefined): Account | null =>
  user ? { id: user.id, email: user.email ?? null } : null;

/** Emails a 6-digit code. */
export async function signInWithEmail(email: string): Promise<void> {
  const { error } = await getClient().auth.signInWithOtp({ email });
  if (error) throw error;
}

export async function verifyEmailCode(email: string, code: string): Promise<void> {
  const { error } = await getClient().auth.verifyOtp({ email, token: code, type: 'email' });
  if (error) throw error;
}

/** Leaves the page; the session is picked up when Google returns to `redirectTo`. */
export async function signInWithGoogle(redirectTo: string): Promise<void> {
  const { error } = await getClient().auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo },
  });
  if (error) throw error;
}

const REDIRECT_PARAMS = ['code', 'error', 'error_code', 'error_description'];

/**
 * How the sign-in ended that this page was opened by, or null if it was not. Call it before
 * anything else here: the client reads the address when it is created.
 */
export async function getRedirectResult(): Promise<SyncStatus['notice']> {
  const isReturn = () => {
    const { search, hash } = window.location;
    const params = [new URLSearchParams(search), new URLSearchParams(hash.slice(1))];
    return REDIRECT_PARAMS.some((name) => params.some((part) => part.has(name)));
  };
  if (!isReturn()) return null;
  const { error } = await getClient().auth.initialize();
  // On success the client has removed the code. A code that is not ours stays, without an error.
  if (!error) return isReturn() ? null : 'signed-in';

  // Otherwise the next reload would report it again.
  const url = new URL(window.location.href);
  REDIRECT_PARAMS.forEach((name) => url.searchParams.delete(name));
  url.hash = '';
  window.history.replaceState(window.history.state, '', url);
  return { error: error.message };
}

/** Signs out this device only. `erase` also deletes everything stored on it. */
export async function signOut({ erase }: { erase: boolean }): Promise<void> {
  const { auth } = getClient();
  // The session is gone once the event fires; telling the server may take long, or fail offline.
  let stopListening = () => {};
  const signedOut = new Promise<void>((resolve) => {
    stopListening = onAuthChange((_, event) => {
      if (event === 'SIGNED_OUT') resolve();
    });
  });
  try {
    await Promise.race([signedOut, auth.signOut({ scope: 'local' })]);
  } finally {
    stopListening();
  }
  if (erase) await withSyncLock(clearLocalData);
}

/** Null when signed out. Fails when there is a session that cannot be renewed right now. */
export async function getAccount(): Promise<Account | null> {
  return toAccount((await getSession())?.user);
}

/** Also called once with the restored session. */
export function onAuthChange(
  callback: (account: Account | null, event: AuthChangeEvent) => void,
): () => void {
  const { data } = getClient().auth.onAuthStateChange((event, session) => {
    callback(toAccount(session?.user), event);
  });
  return () => data.subscription.unsubscribe();
}
