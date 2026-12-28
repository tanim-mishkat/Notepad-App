import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_KEY, SUPABASE_URL } from './config';
import { createFetch } from './fetch';
import { SESSION_LOST } from './status';

const AUTH_REPLY_MS = 15_000;

let client: SupabaseClient | undefined;

/** The client that signs in and holds the session. */
export function getClient(): SupabaseClient {
  client ??= createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      flowType: 'pkce',
    },
    global: { fetch: createFetch(undefined, AUTH_REPLY_MS) },
  });
  return client;
}

/** Null when signed out. Fails when there is a session that cannot be renewed right now. */
export async function getSession(): Promise<Session | null> {
  const { data, error } = await getClient().auth.getSession();
  if (error) throw error;
  return data.session;
}

export interface Connection {
  client: SupabaseClient;
  getUserId(): Promise<string | undefined>;
  /** Aborts all requests, now and from now on. */
  close(): void;
}

/**
 * Access to one user's data. Every request carries that user's token or fails: by itself the
 * library would go on as whoever is signed in by then, or anonymously.
 */
export function openConnection(userId: string): Connection {
  const stop = new AbortController();
  const data = createClient(SUPABASE_URL, SUPABASE_KEY, {
    accessToken: async () => {
      const session = await getSession();
      if (session?.user.id !== userId) throw new Error(SESSION_LOST);
      return session.access_token;
    },
    // The engine retries by itself.
    db: { retry: false },
    global: { fetch: createFetch(stop.signal) },
  });
  return {
    client: data,
    getUserId: async () => (await getSession())?.user.id,
    close: () => stop.abort(),
  };
}
