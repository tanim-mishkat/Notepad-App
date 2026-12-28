import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Segmented from './Segmented';

const OPTIONS = ['one', 'two', 'three'].map((value) => ({ value, label: value }));
const changed = vi.fn();

function Host({ start }: { start: string | null }) {
  const [value, setValue] = useState(start);
  return (
    <Segmented
      label="Count"
      value={value}
      options={OPTIONS}
      onChange={(next) => {
        changed(next);
        setValue(next);
      }}
    />
  );
}

const radios = () => screen.getAllByRole('radio');
const checked = () => radios().map((radio) => radio.ariaChecked === 'true');
const key = (name: string) => fireEvent.keyDown(document.activeElement!, { key: name });

afterEach(() => {
  cleanup();
  changed.mockClear();
});

describe('Segmented', () => {
  it('is a radio group with one tab stop, on what is chosen', () => {
    render(<Host start="two" />);
    expect(screen.getByRole('radiogroup', { name: 'Count' })).toBeDefined();
    expect(checked()).toEqual([false, true, false]);
    expect(radios().map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);

    fireEvent.click(radios()[2]!);
    expect(changed).toHaveBeenLastCalledWith('three');
    expect(radios().map((radio) => radio.tabIndex)).toEqual([-1, -1, 0]);
  });

  it('can be reached when nothing is chosen', () => {
    render(<Host start={null} />);
    expect(checked()).toEqual([false, false, false]);
    expect(radios().map((radio) => radio.tabIndex)).toEqual([0, -1, -1]);
  });

  it.each([
    ['ArrowRight', 'three'],
    ['ArrowDown', 'three'],
    ['ArrowLeft', 'one'],
    ['ArrowUp', 'one'],
  ])('chooses and focuses the neighbour on %s', (name, neighbour) => {
    render(<Host start="two" />);
    radios()[1]!.focus();
    key(name);
    expect(changed).toHaveBeenLastCalledWith(neighbour);
    expect(document.activeElement?.textContent).toBe(neighbour);
    expect(document.activeElement?.ariaChecked).toBe('true');
  });

  it('goes round at either end, and leaves other keys alone', () => {
    render(<Host start="three" />);
    radios()[2]!.focus();
    key('ArrowRight');
    expect(document.activeElement?.textContent).toBe('one');
    key('ArrowLeft');
    expect(document.activeElement?.textContent).toBe('three');

    changed.mockClear();
    key('Enter');
    key('a');
    expect(changed).not.toHaveBeenCalled();
  });
});
