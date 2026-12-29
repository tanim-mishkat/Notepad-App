import { toast } from '../ui/toast';

/** Messages thrown by the data layer, in words for the user. */
const MESSAGES: Record<string, string> = {
  'Name is required': 'A name cannot be empty. Type one and save.',
  'Cannot move a folder into itself': 'A folder cannot go inside itself. Pick another folder.',
  'Folder not found': 'That folder is gone. Pick another one.',
  'Item not found': 'That item is gone. Go back and pick another.',
  'Invalid item': 'That file does not match its type. Import it again.',
  'File not downloaded yet': 'Open this file once to download it, then try again.',
};

/** Dexie may wrap the quota error, keeping the original in `inner`. */
export function isQuotaError(error: unknown): boolean {
  const { name, inner } = (error ?? {}) as { name?: string; inner?: { name?: string } };
  return name === 'QuotaExceededError' || inner?.name === 'QuotaExceededError';
}

export function errorMessage(error: unknown, fallback: string): string {
  if (isQuotaError(error)) return 'Storage is full. Delete some files and try again.';
  // The engines word their own errors; matched by name to keep them out of this bundle.
  if (error instanceof Error && /^(Image|Sheet)Error$/.test(error.name)) return `${error.message}.`;
  return (error instanceof Error && MESSAGES[error.message]) || fallback;
}

export const toastError = (error: unknown, fallback: string) =>
  toast(errorMessage(error, fallback));
