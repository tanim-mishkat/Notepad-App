// The signature drawn once and kept on this device, to be put on other files.
import { getMeta, setMeta } from '../../db';
import { isSignature, type Signature } from './markup';

const KEY = 'pdf.signature';

export async function loadSignature(): Promise<Signature | undefined> {
  const kept = await getMeta<unknown>(KEY);
  return isSignature(kept) ? kept : undefined;
}

export const saveSignature = (sign: Signature) => setMeta(KEY, sign);

export const clearSignature = () => setMeta(KEY, null);
