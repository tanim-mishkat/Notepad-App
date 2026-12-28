import 'fake-indexeddb/auto';
import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import App from './App';

test('renders the five kinds on Home', async () => {
  render(<App />);
  for (const label of ['Note', 'PDF', 'Doc', 'Sheet', 'Image']) {
    expect(await screen.findByText(label)).toBeDefined();
  }
});
