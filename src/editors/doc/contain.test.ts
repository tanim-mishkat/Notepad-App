import { describe, expect, it } from 'vitest';
import {
  docLink,
  docLinkLabel,
  factoryFor,
  FRAME_HTML,
  holdFrames,
  placeholder,
  placeholderIndex,
  POLICY,
  SANDBOX,
  SANDBOX_LISTENING,
  settle,
  tidyCss,
  withFallback,
} from './contain';

describe('the frame', () => {
  it('may run no script and load nothing but what is in the file', () => {
    const allowed = Object.fromEntries(
      POLICY.split('; ').map((directive) => {
        const [name, ...values] = directive.split(' ');
        return [name, values];
      }),
    );
    expect(allowed).toEqual({
      'default-src': ["'none'"],
      'style-src': ["'unsafe-inline'"],
      'img-src': ['blob:', 'data:'],
      'font-src': ['blob:', 'data:'],
    });
    // Its policy stands before anything else in it.
    expect(FRAME_HTML.indexOf('Content-Security-Policy')).toBeLessThan(
      FRAME_HTML.indexOf('<style'),
    );
    expect(FRAME_HTML).not.toMatch(/<script|<link|<base|src=|href=/i);
  });

  it('is given no leave for forms, pop-ups or leaving', () => {
    expect(SANDBOX).toBe('allow-same-origin');
    for (const sandbox of [SANDBOX, SANDBOX_LISTENING]) {
      expect(sandbox).not.toMatch(/forms|popups|navigation|modals|downloads|pointer-lock/);
    }
  });
});

describe('the page around the frame', () => {
  it('forbids a frame any address of its own, and says so once', () => {
    const page = document.implementation.createHTMLDocument('');
    holdFrames(page);
    holdFrames(page);
    const policies = page.querySelectorAll('meta[http-equiv="Content-Security-Policy"]');
    expect([...policies].map((meta) => meta.getAttribute('content'))).toEqual(["frame-src 'none'"]);
    expect(policies[0]!.parentElement).toBe(page.head);
  });
});

describe('docLink', () => {
  it('follows the web, mail and places in the document', () => {
    expect(docLink('https://example.com/a?b=1')).toEqual({
      type: 'url',
      href: 'https://example.com/a?b=1',
    });
    expect(docLink('mailto:someone@example.com')?.type).toBe('url');
    expect(docLink('#chapter 2')).toEqual({ type: 'bookmark', name: 'chapter 2' });
    // A link to the web with a place in the page is the web.
    expect(docLink('https://example.com/#top')).toEqual({
      type: 'url',
      href: 'https://example.com/#top',
    });
  });

  it('follows nothing else', () => {
    for (const href of [
      '',
      '#',
      'javascript:alert(1)',
      ' JaVaScRiPt:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<script>1</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'ftp://example.com/x',
      'tel:+123',
      'intent://scan/#Intent;scheme=zxing;end',
      'blob:https://example.com/1',
      'about:blank',
      '/relative',
      '//example.com/x',
      'example.com',
      'http://',
      'ms-word:ofe|u|https://example.com/x.docx',
    ]) {
      expect(docLink(href), href).toBeNull();
    }
  });

  it('never throws, whatever the address, nor does naming where it leads', () => {
    const pieces = ['mailto:', 'http://', 'https://', '#', '%', '%zz', '@', ':', '/', '\\', '\0'];
    pieces.push('javascript:', 'a', ' ', '\u202e', '[', ']', '?', '100%', 'example.com', '\ud800');
    // The same addresses every run.
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    for (let i = 0; i < 3000; i++) {
      const href = Array.from(
        { length: 1 + (next() % 5) },
        () => pieces[next() % pieces.length],
      ).join('');
      const link = docLink(href);
      if (!link) continue;
      expect(typeof docLinkLabel(link)).toBe('string');
      if (link.type === 'url') expect(link.href).toMatch(/^(https?|mailto):/);
    }
    expect(docLinkLabel(docLink('mailto:100%@example.com')!)).toBe('100%@example.com');
    expect(docLinkLabel(docLink('mailto:a%40b.example')!)).toBe('a@b.example');
    expect(docLinkLabel(docLink('#x')!)).toBe('In this document');
  });
});

describe('fonts', () => {
  it('are followed by one of their kind that every device has', () => {
    expect(withFallback('Calibri')).toBe('Calibri, sans-serif');
    expect(withFallback("'Times New Roman'")).toBe("'Times New Roman', serif");
    expect(withFallback('Cambria, Georgia')).toBe('Cambria, Georgia, serif');
    expect(withFallback('Courier New')).toBe('Courier New, monospace');
    expect(withFallback('MS Mincho')).toBe('MS Mincho, serif');
    expect(withFallback('Noto Sans Bengali')).toBe('Noto Sans Bengali, sans-serif');
    expect(withFallback('PT Sans Serif')).toBe('PT Sans Serif, sans-serif');
    expect(withFallback('Georgia, serif')).toBe('Georgia, serif');
    expect(withFallback('var(--docx-minorHAnsi-font)')).toBe(
      'var(--docx-minorHAnsi-font), sans-serif',
    );
  });
});

describe('tidyCss', () => {
  it('takes out what would send for anything outside the file', () => {
    const css = tidyCss(
      "@import url(http://x.example/a.css); @IMPORT 'http://x.example/b.css';\n" +
        'p { background: url(http://x.example/a.png); color: red }\n' +
        'i { background: URL( "//x.example/b.png" ) }\n' +
        'b { background: url(blob:http://here/1) } u { background: url(data:image/png;base64,AA==) }\n' +
        '@font-face { font-family: X; src: url(null) }',
    );
    expect(css).not.toMatch(/@import|x\.example|url\(null\)/i);
    expect(css).toContain('color: red');
    expect(css).toContain('url(blob:http://here/1)');
    expect(css).toContain('url(data:image/png;base64,AA==)');
  });

  it('gives the fonts of a style sheet their fallbacks', () => {
    expect(tidyCss('p { font-family: Calibri; color: red }')).toBe(
      'p { font-family: Calibri, sans-serif; color: red }',
    );
  });
});

describe('the elements a document is made of', () => {
  const inside = () => document.implementation.createHTMLDocument('');

  it('are made in the frame, of the kinds this app knows', () => {
    const frame = inside();
    const { make } = factoryFor(frame);
    const made = make({
      tagName: 'p',
      className: 'docx',
      style: { color: 'red', fontFamily: 'Calibri' },
      children: ['text', { tagName: 'span', id: 'mark', lang: 'ar', children: ['more'] }],
    }) as HTMLElement;
    expect(made.ownerDocument).toBe(frame);
    expect(made.outerHTML).toBe(
      '<p class="docx" style="color: red; font-family: Calibri, sans-serif;">text<span id="mark" lang="ar">more</span></p>',
    );
  });

  it.each([
    'script',
    'iframe',
    'object',
    'embed',
    'link',
    'meta',
    'base',
    'form',
    'input',
    'video',
    'audio',
    'button',
    'frame',
    'template',
    'SCRIPT',
  ])('make a %s a span', (tagName) => {
    const made = factoryFor(inside()).make({ tagName, src: 'http://x.example/', children: ['x'] });
    expect((made as Element).outerHTML).toBe('<span>x</span>');
  });

  it('make an unknown drawing or formula a span too', () => {
    const { make } = factoryFor(inside());
    const svg = 'http://www.w3.org/2000/svg';
    const math = 'http://www.w3.org/1998/Math/MathML';
    for (const [ns, tagName] of [
      [svg, 'script'],
      [svg, 'a'],
      [svg, 'use'],
      [svg, 'animate'],
      [svg, 'set'],
      [math, 'annotation-xml'],
      [math, 'maction'],
      ['http://example.com/other', 'rect'],
    ]) {
      const made = make({ ns, tagName }) as Element;
      expect([made.localName, made.namespaceURI]).toEqual(['span', 'http://www.w3.org/1999/xhtml']);
    }
    expect((make({ ns: svg, tagName: 'rect' }) as Element).namespaceURI).toBe(svg);
    expect((make({ ns: math, tagName: 'mfrac' }) as Element).namespaceURI).toBe(math);
  });

  it('take nothing the library offers but what is on the list', () => {
    const made = factoryFor(inside()).make({
      tagName: 'td',
      colSpan: 2,
      rowSpan: 3,
      onclick: 'parent.pwned=1',
      innerHTML: '<script>parent.pwned=1</script>',
      srcdoc: '<script>1</script>',
      src: 'http://x.example/',
      href: 'http://x.example/',
      action: 'http://x.example/',
      style: 'color: red; background: url(http://x.example/a.png)',
    }) as Element;
    expect(made.outerHTML).toBe(
      '<td style="color: red; background: none" colspan="2" rowspan="3"></td>',
    );
  });

  it('give a link no address: where it leads is kept apart, and only if it may be followed', () => {
    const { make, links } = factoryFor(inside());
    const web = make({ tagName: 'a', href: 'https://example.com/', children: ['x'] }) as Element;
    const script = make({ tagName: 'a', href: 'javascript:alert(1)', children: ['x'] }) as Element;
    expect(web.outerHTML).toBe('<a role="link" tabindex="0" title="example.com">x</a>');
    expect(links.get(web)).toEqual({ type: 'url', href: 'https://example.com/' });
    expect(script.outerHTML).toBe('<a>x</a>');
    expect(links.has(script)).toBe(false);
  });

  it('write a style sheet as text, tidied', () => {
    const made = factoryFor(inside()).make({
      tagName: 'style',
      children: ['p { background: url(http://x.example/a.png) } </style><script>1</script>'],
    }) as Element;
    expect(made.childNodes).toHaveLength(1);
    expect(made.textContent).toBe('p { background: none } </style><script>1</script>');
  });

  it('pass text and ready nodes through, and keep no comment', () => {
    const frame = inside();
    const { make } = factoryFor(frame);
    expect(make('<b>').nodeType).toBe(Node.TEXT_NODE);
    const ready = frame.createElement('p');
    expect(make(ready)).toBe(ready);
    expect(make({ tagName: '#comment', children: ['--><script>1</script>'] }).textContent).toBe('');
    const fragment = make({ tagName: '#fragment', children: ['a', { tagName: 'br' }] });
    expect(fragment.childNodes).toHaveLength(2);
  });
});

describe('settle', () => {
  it('takes away what the library added after an element was made', () => {
    const frame = document.implementation.createHTMLDocument('');
    frame.body.innerHTML =
      '<p onclick="1" ONMOUSEOVER="1"><a href="javascript:1">x</a>' +
      '<img src="null"><img src="http://x.example/a.png"><img src="blob:http://here/1">' +
      `<img src="${placeholder(3)}"><span srcdoc="x"></span>` +
      '<svg><image href="http://x.example/a.png"/><image href="blob:http://here/2"/>' +
      '<rect fill="url(http://x.example/f)" stroke="URL(#x)"/><rect fill="red"/></svg></p>';
    settle(frame.body);
    expect(frame.body.innerHTML).toBe(
      '<p><a>x</a><img alt="" decoding="async"><img alt="" decoding="async">' +
        '<img src="blob:http://here/1" alt="" decoding="async">' +
        `<img src="${placeholder(3)}" alt="" decoding="async"><span></span>` +
        '<svg><image></image><image href="blob:http://here/2"></image>' +
        '<rect></rect><rect fill="red"></rect></svg></p>',
    );
  });
});

describe('a picture not read yet', () => {
  it('holds its place under a number', () => {
    expect(placeholderIndex(placeholder(0))).toBe(0);
    expect(placeholderIndex(placeholder(41))).toBe(41);
    expect(placeholderIndex('blob:http://here/1')).toBe(-1);
    expect(placeholderIndex(null)).toBe(-1);
  });
});
