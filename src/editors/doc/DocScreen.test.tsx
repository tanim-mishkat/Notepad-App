import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatLabel, targetsFor } from '../../convert/registry';
import { createItem, db, getBlob, listChildren, type Item } from '../../db';
import DocScreen, { EDIT_NOTE } from './DocScreen';
import { docx, docxBytes, p } from './docx.fixture';
import { DocError, type DocErrorCode } from './errors';
import type * as Render from './render';

const reader = vi.hoisted(() => ({ readDoc: vi.fn() }));
vi.mock('./render', async (original) => ({ ...(await original<typeof Render>()), ...reader }));
const platform = vi.hoisted(() => ({ saveFile: vi.fn(), shareFile: vi.fn(), pickFiles: vi.fn() }));
vi.mock('../../platform', () => platform);

// The sheets are drawn in a real browser; here the viewer is where they would be.
const view = vi.hoisted(() => ({ end: (() => {}) as (why: unknown) => void }));
vi.mock('./DocView', () => ({
  default: function DocView({ onEnd }: { onEnd: (why: unknown) => void }) {
    view.end = onEnd;
    return <div data-testid="viewer" />;
  },
}));

beforeAll(() => {
  // jsdom's Blob cannot be stored in fake-indexeddb; Node's can.
  vi.stubGlobal('Blob', NodeBlob);
  // And jsdom's File cannot be made of one.
  vi.stubGlobal('File', NodeFile);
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
  reader.readDoc.mockResolvedValue({});
  history.replaceState(null, '', '/');
  await Promise.all(db.tables.map((table) => table.clear()));
});

afterEach(cleanup);

const word = async (name = 'Plan.docx', parentId?: string) =>
  createItem({ kind: 'doc', name, parentId, blob: await docx({ body: p('Hello there.') }) });

const show = async (item: Item) => {
  render(<DocScreen item={item} />);
  return screen.findByTestId('viewer');
};

const tool = (name: string) => screen.getByRole('button', { name });
const dialog = () => within(screen.getByRole('dialog'));

describe('a Word file that opens', () => {
  it('has three tools under it', async () => {
    await show(await word());
    const names = ['Find', 'Edit', 'Export'];
    expect(names.map((name) => tool(name).textContent)).toEqual(names);
  });

  it('opens and closes the search from its tool', async () => {
    await show(await word());
    fireEvent.click(tool('Find'));
    expect(screen.getByLabelText('Find in document')).toBeTruthy();
    expect(tool('Find').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(tool('Find'));
    expect(screen.queryByLabelText('Find in document')).toBeNull();
    expect(tool('Find').getAttribute('aria-pressed')).toBe('false');
  });

  it('exports the original first, then what the registry makes of it', async () => {
    await show(await word());
    fireEvent.click(tool('Export'));
    const rows = dialog().getAllByRole('button');
    expect(rows[0].textContent).toBe('WordOriginal');
    expect(rows.slice(1).map((row) => row.textContent)).toEqual(
      targetsFor('docx').map(formatLabel),
    );
  });

  it('saves the original as it is', async () => {
    const item = await word();
    await show(item);
    fireEvent.click(tool('Export'));
    fireEvent.click(dialog().getAllByRole('button')[0]);

    await waitFor(() => expect(platform.saveFile).toHaveBeenCalled());
    const [saved, name] = platform.saveFile.mock.calls[0] as [Blob, string];
    expect(name).toBe('Plan.docx');
    expect(saved.size).toBe(item.size);
  });

  it('gives no Edit to a file the registry cannot turn into a note', async () => {
    await show(await word('Old.doc'));
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(tool('Export')).toBeTruthy();
  });
});

describe('Edit', () => {
  it('says once what a note keeps, before it makes one', async () => {
    await show(await word());
    fireEvent.click(tool('Edit'));
    expect(dialog().getByRole('heading').textContent).toBe('Edit as a note');
    expect(dialog().getByText(EDIT_NOTE)).toBeTruthy();
    expect(await listChildren(null)).toHaveLength(1);
  });

  it('makes a new note beside the file and leaves the file alone', async () => {
    const folder = await createItem({ kind: 'folder', name: 'Work' });
    const item = await word('Plan.docx', folder.id);
    const before = new Uint8Array(await (await getBlob(item.id))!.arrayBuffer());
    await show(item);
    fireEvent.click(tool('Edit'));
    fireEvent.click(dialog().getByRole('button', { name: 'Edit' }));

    await waitFor(async () => expect(await listChildren(folder.id)).toHaveLength(2), {
      timeout: 15_000,
    });
    const [note] = (await listChildren(folder.id)).filter((child) => child.id !== item.id);
    expect(note).toMatchObject({ kind: 'note', name: 'Plan', parentId: folder.id });
    expect(note.content).toContain('Hello there.');
    await waitFor(() => expect(location.pathname).toContain(note.id));

    expect(await db.items.get(item.id)).toEqual(item);
    expect(new Uint8Array(await (await getBlob(item.id))!.arrayBuffer())).toEqual(before);
  }, 20_000);
});

describe('a file that is not shown', () => {
  const cases: [DocErrorCode, string, string, boolean][] = [
    ['unreadable', 'Plan.docx', 'Could not read this document.', true],
    ['too-large', 'Plan.docx', 'Document too large for this device.', true],
    ['protected', 'Plan.docx', 'This document is locked with a password.', false],
    ['format', 'Plan.docx', 'Only .docx files can be shown here.', false],
    ['format', 'Old.doc', 'Only .docx files can be shown here.', false],
    ['unreadable', 'Letter.odt', 'Only .docx files can be shown here.', false],
  ];

  it.each(cases)('%s, %s: says why and still hands it on', async (code, name, line, problem) => {
    reader.readDoc.mockRejectedValue(new DocError(code));
    const item = await word(name);
    render(<DocScreen item={item} />);

    const message = await screen.findByText(line);
    // Red is for what went wrong, not for a file of another make.
    expect(message.className.includes('danger')).toBe(problem);
    expect(screen.getByText(name)).toBeTruthy();
    expect(screen.queryByTestId('viewer')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();

    fireEvent.click(tool('Share'));
    await waitFor(() => expect(platform.shareFile).toHaveBeenCalled());
    fireEvent.click(tool('Save copy'));
    await waitFor(() => expect(platform.saveFile).toHaveBeenCalled());
    expect(platform.saveFile.mock.calls[0]![1]).toBe(name);
  });

  it('says so of a document with nothing in it', async () => {
    await show(await word());
    view.end('empty');
    expect(await screen.findByText('This document is empty.')).toBeTruthy();
    expect(tool('Share')).toBeTruthy();
  });

  it('says so of one that fails while it is drawn', async () => {
    await show(await word());
    view.end(new DocError('too-large'));
    expect(await screen.findByText('Document too large for this device.')).toBeTruthy();
  });

  it('has nothing to hand on when the bytes are gone', async () => {
    const item = await createItem({ kind: 'doc', name: 'Gone.docx' });
    render(<DocScreen item={item} />);
    expect(await screen.findByText('This file is empty. Import it again.')).toBeTruthy();
    expect((tool('Share') as HTMLButtonElement).disabled).toBe(true);
    expect((tool('Save copy') as HTMLButtonElement).disabled).toBe(true);
    expect(reader.readDoc).not.toHaveBeenCalled();
  });

  it('reads the file it was given, not its name', async () => {
    const bytes = await docxBytes({ body: p('x') });
    const item = await createItem({
      kind: 'doc',
      name: 'Really.doc',
      blob: new Blob([bytes as BlobPart]),
    });
    await show(item);
    const [given] = reader.readDoc.mock.calls[0] as [Blob];
    expect(given.size).toBe(bytes.length);
  });
});
