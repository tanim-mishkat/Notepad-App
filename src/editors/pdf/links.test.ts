import { describe, expect, it } from 'vitest';
import { linkLabel, linkTarget } from './links';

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
