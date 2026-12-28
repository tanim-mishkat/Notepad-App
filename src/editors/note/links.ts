import { isSafeUrl } from './extensions';

/** Turns what was typed into an allowed address, or null. A bare domain gets https. */
export function toLinkHref(input: string): string | null {
  const value = input.trim();
  if (!value || /\s/.test(value)) return null;

  const href = /^[a-z][a-z\d+.-]*:/i.test(value)
    ? value
    : /^[^/@]+@[^/@]+\.[a-z]{2,}$/i.test(value)
      ? `mailto:${value}`
      : /^[^/?#]+\.[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(value)
        ? `https://${value}`
        : null;
  if (!href || !isSafeUrl(href)) return null;

  try {
    const url = new URL(href);
    return (url.protocol === 'mailto:' ? url.pathname : url.hostname) ? href : null;
  } catch {
    return null;
  }
}
