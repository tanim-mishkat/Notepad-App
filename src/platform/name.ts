const ILLEGAL = /[/\\?*:|"<>\p{Cc}]/gu;
// File systems cap names at 255 bytes; 60 characters fit in any script.
const MAX_STEM = 60;

export function safeFileName(name: string): string {
  const clean = name.replace(ILLEGAL, '').replace(/^[.\s]+|[.\s]+$/g, '') || 'file';
  const [, stem, ext] = /^(.*?)(\.[a-z0-9]{1,10})?$/is.exec(clean)!;
  return Array.from(stem).slice(0, MAX_STEM).join('') + (ext ?? '');
}
