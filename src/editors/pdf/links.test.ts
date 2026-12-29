import { describe, expect, it } from 'vitest';
import type { PdfLink } from './engine';
import { linkLabel, linkTarget, pageLinks } from './links';

const rect = { x: 0, y: 0, width: 10, height: 10 };
const to = (url: string) => linkTarget({ rect, url }, 10);

describe('linkTarget', () => {
  it('follows the web and mail', () => {
    expect(to('https://example.com/a?b=1')).toEqual({
      type: 'url',
      href: 'https://example.com/a?b=1',
    });
    expect(to(' http://example.com ')).toEqual({ type: 'url', href: 'http://example.com/' });
    expect(to('mailto:someone@example.com')).toEqual({
      type: 'url',
      href: 'mailto:someone@example.com',
    });
  });

  it('follows nothing else', () => {
    for (const url of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'file:///etc/passwd',
      'data:text/html,<script>1</script>',
      'ftp://example.com/x',
      'tel:+123',
      'intent://scan/#Intent;scheme=zxing;end',
      'blob:https://example.com/1',
      '/relative/path',
      'example.com',
      '',
      '  ',
    ]) {
      expect(to(url), url).toBeNull();
    }
  });

  it('jumps to pages this document has', () => {
    expect(linkTarget({ rect, page: 3 }, 10)).toEqual({ type: 'page', page: 3 });
    expect(linkTarget({ rect, page: 10 }, 10)).toBeNull();
    expect(linkTarget({ rect, page: -1 }, 10)).toBeNull();
    expect(linkTarget({ rect, page: 1.5 }, 10)).toBeNull();
    expect(linkTarget({ rect }, 10)).toBeNull();
  });

  it('holds an address to the filter even when a page comes with it', () => {
    expect(linkTarget({ rect, url: 'javascript:1', page: 2 }, 10)).toBeNull();
  });
});

describe('linkLabel', () => {
  it('says where a link leads', () => {
    expect(linkLabel({ type: 'url', href: 'https://user:pw@evil.example:8080/login' })).toBe(
      'evil.example:8080',
    );
    expect(linkLabel({ type: 'url', href: 'mailto:someone@example.com?subject=x' })).toBe(
      'someone@example.com',
    );
    expect(linkLabel({ type: 'page', page: 4 })).toBe('Page 5');
  });
});

describe('links that are not what they should be', () => {
  it('shows a mail address whose escapes are not escapes, as written', () => {
    const target = to('mailto:100%@example.com')!;
    expect(target).toEqual({ type: 'url', href: 'mailto:100%@example.com' });
    expect(linkLabel(target)).toBe('100%@example.com');
    expect(linkLabel({ type: 'url', href: 'mailto:%E0%A4%A@example.com' })).toBe(
      '%E0%A4%A@example.com',
    );
    // An address that was never one still says something.
    expect(linkLabel({ type: 'url', href: 'not an address' })).toBe('not an address');
  });

  it('shows no more of an address than a reader can take in', () => {
    const long = to(`https://${'a'.repeat(60)}.${'b'.repeat(60)}.example/${'x'.repeat(100_000)}`)!;
    expect(linkLabel(long).length).toBeLessThanOrEqual(81);
    expect(linkLabel(to(`mailto:${'m'.repeat(100_000)}@example.com`)!)).toHaveLength(81);
  });

  it('never throws, whatever a file holds', () => {
    // The same every run.
    let seed = 20261229;
    const random = (below: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % below;
    };
    const pieces = [
      'mailto:',
      'http://',
      'https://',
      'javascript:',
      'data:',
      'file:///',
      '//',
      ':',
      '@',
      '%',
      '%E0',
      '%zz',
      '%u0041',
      '\ud800',
      '\udfff',
      '\u0000',
      '\u202e',
      ' ',
      '\n',
      '[',
      ']',
      '#',
      '?',
      '\\',
      'example.com',
      'xn--',
      '\uffff',
      '😀',
      '.',
      '..',
      '/',
    ];
    const text = () =>
      Array.from({ length: random(12) }, () =>
        random(4) ? pieces[random(pieces.length)]! : String.fromCharCode(random(0x10000)),
      ).join('');
    const odd: unknown[] = [null, 42, {}, [], NaN, true, Symbol.iterator, () => ''];
    const links: PdfLink[] = [];
    for (let i = 0; i < 3000; i++) {
      const url = random(10) ? text() : odd[random(odd.length)];
      const number = () =>
        random(4) ? random(100) : [-1, 1.5, NaN, Infinity, -Infinity, 1e308][random(6)]!;
      const box = random(12)
        ? { x: number(), y: number(), width: number(), height: number() }
        : null;
      links.push({ rect: box, url, page: random(3) ? undefined : number() } as PdfLink);
    }
    links.push({ rect, url: `mailto:${'%'.repeat(100_000)}` });
    links.push({ rect, url: `https://example.com/${'%ff'.repeat(40_000)}` });
    links.push(null as unknown as PdfLink, 'link' as unknown as PdfLink);

    let found: ReturnType<typeof pageLinks> = [];
    expect(() => (found = pageLinks(links, 5))).not.toThrow();
    expect(() => pageLinks(null as unknown as PdfLink[], 5)).not.toThrow();
    for (const { rect: box, target, label } of found) {
      expect(typeof label).toBe('string');
      expect(label.length).toBeLessThanOrEqual(81);
      expect(Object.values(box).every(Number.isFinite)).toBe(true);
      if (target.type === 'url') expect(target.href).toMatch(/^(https?|mailto):/);
      else expect(target.page >= 0 && target.page < 5).toBe(true);
    }
    // Some of them were real links: the test is not of an empty list.
    expect(found.length).toBeGreaterThan(20);
  });
});
