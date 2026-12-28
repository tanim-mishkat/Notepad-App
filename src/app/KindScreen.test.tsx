import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createItem, db } from '../db';
import type * as Actions from '../files/actions';
import KindScreen from './KindScreen';

const actions = vi.hoisted(() => ({ pickAndImport: vi.fn() }));
vi.mock('../files/actions', async (original) => ({
  ...(await original<typeof Actions>()),
  ...actions,
}));

beforeAll(() => {
  // jsdom's Blob cannot be stored in fake-indexeddb; Node's can.
  vi.stubGlobal('Blob', NodeBlob);
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
});

beforeEach(async () => {
  vi.clearAllMocks();
  history.replaceState(null, '', '/');
  await Promise.all(db.tables.map((table) => table.clear()));
});

afterEach(cleanup);

const image = (name: string) => createItem({ kind: 'image', name, blob: new Blob([name]) });
const file = (name: string) => createItem({ kind: 'file', name, blob: new Blob([name]) });

describe('opening several files from Images', () => {
  it('offers to convert the images together, leaving out what is not one', async () => {
    actions.pickAndImport.mockResolvedValue([
      await image('a.jpg'),
      await file('b.zip'),
      await image('c.png'),
    ]);
    render(<KindScreen kind="image" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));

    // The sheet is a lazy import, which a busy machine takes its time over.
    const heading = await screen.findByRole('heading', { level: 2 }, { timeout: 15_000 });
    expect(heading.textContent).toBe('2 images');
    expect(location.pathname).toBe('/');
  }, 20_000);

  it.each([
    ['none of them an image', ['a.zip', 'b.zip']],
    ['only one of them an image', ['a.jpg', 'b.zip']],
  ])('stays in the list with no sheet, %s', async (_case, names) => {
    const created = [];
    for (const name of names) created.push(await (name.endsWith('.jpg') ? image : file)(name));
    actions.pickAndImport.mockResolvedValue(created);
    render(<KindScreen kind="image" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));

    await waitFor(() => expect(actions.pickAndImport).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.querySelector('dialog')).toBeNull();
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    expect(location.pathname).toBe('/');
  });
});
