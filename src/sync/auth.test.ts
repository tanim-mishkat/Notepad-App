import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { createItem, db } from '../db';

const auth = vi.hoisted(() => ({
  signOut: async (): Promise<unknown> => undefined,
  listeners: new Set<(event: string, session: null) => void>(),
}));

vi.mock('./client', () => ({
  getSession: async () => null,
  getClient: () => ({
    auth: {
      signOut: () => auth.signOut(),
      onAuthStateChange: (listener: (event: string, session: null) => void) => {
        auth.listeners.add(listener);
        return { data: { subscription: { unsubscribe: () => auth.listeners.delete(listener) } } };
      },
    },
  }),
}));

const { signOut } = await import('./auth');

beforeEach(async () => {
  await db.delete();
  await db.open();
  await createItem({ kind: 'note' });
});

it('erases without waiting for the server to hear about it', async () => {
  auth.signOut = () => {
    auth.listeners.forEach((listener) => listener('SIGNED_OUT', null));
    return new Promise(() => undefined);
  };
  await signOut({ erase: true });
  expect(await db.items.count()).toBe(0);
  expect(auth.listeners.size).toBe(0);
});

it('keeps everything unless told to erase', async () => {
  auth.signOut = async () => ({ error: null });
  await signOut({ erase: false });
  expect(await db.items.count()).toBe(1);
});
