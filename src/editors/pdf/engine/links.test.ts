// @vitest-environment node
import { degrees, PDFName, PDFNumber, PDFString, type PDFPage } from '@cantoo/pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { open, type PdfLink } from '.';
import { makeDoc, toBlob, useFakeWorker } from './fixture';

beforeAll(useFakeWorker);

/** A link over `rect`, in the page's own space, with `what` it leads to. */
function link(page: PDFPage, rect: number[], what: object) {
  const { context } = page.doc;
  const annot = context.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, ...what });
  page.node.addAnnot(context.register(annot));
}

const uri = (address: string) => ({ A: { S: 'URI', URI: PDFString.of(address) } });
const to = (page: PDFPage) => [page.ref, PDFName.of('Fit')];

async function linksOf(doc: Awaited<ReturnType<typeof makeDoc>>['doc'], page = 0) {
  const handle = await open(toBlob(await doc.save()));
  const links = await handle.links(page);
  handle.destroy();
  return links;
}

const rounded = ({ rect, ...rest }: PdfLink) => ({
  ...rest,
  rect: [rect.x, rect.y, rect.width, rect.height].map((n) => Math.round(n * 100) / 100),
});

describe('links', () => {
  // The visible box runs from (20, 30) to (220, 330); the link is at (30, 40) to (90, 60).
  it.each([
    [0, 1, [10, 270, 60, 20]],
    [90, 1, [10, 10, 20, 60]],
    [180, 1, [130, 10, 60, 20]],
    [270, 1, [270, 130, 20, 60]],
    [0, 2, [20, 540, 120, 40]],
  ])('are where they are shown: turned %i, unit %i', async (rotation, unit, rect) => {
    const { doc } = await makeDoc([{ crop: [20, 30, 200, 300] }, {}]);
    const [page, other] = doc.getPages();
    page.setRotation(degrees(rotation));
    if (unit > 1) page.node.set(PDFName.of('UserUnit'), PDFNumber.of(unit));
    link(page, [30, 40, 90, 60], uri('https://example.com/a?b=1#c'));
    link(page, [30, 40, 90, 60], { Dest: to(other) });
    expect((await linksOf(doc)).map(rounded)).toEqual([
      { rect, url: 'https://example.com/a?b=1#c' },
      { rect, page: 1 },
    ]);
  });

  it('give an address as written, or parsed when that is not plain', async () => {
    const { doc } = await makeDoc();
    const [page] = doc.getPages();
    const written = ['HTTPS://Example.COM', 'mailto:a@example.com', 'www.example.com.au'];
    for (const address of [...written, 'https://example.com/a b']) {
      link(page, [0, 0, 10, 10], uri(address));
    }
    expect((await linksOf(doc)).map((found) => found.url)).toEqual([
      'HTTPS://Example.COM',
      'mailto:a@example.com',
      'http://www.example.com.au/',
      'https://example.com/a%20b',
    ]);
  });

  it('follow named destinations and GoTo actions', async () => {
    const { doc } = await makeDoc([{}, {}, {}]);
    const [first, second, third] = doc.getPages();
    const names = [PDFString.of('end'), doc.context.obj(to(third))];
    doc.catalog.set(PDFName.of('Names'), doc.context.obj({ Dests: { Names: names } }));
    doc.catalog.set(PDFName.of('Dests'), doc.context.obj({ middle: to(second) }));
    link(first, [0, 0, 10, 10], { Dest: PDFString.of('end') });
    link(first, [0, 0, 10, 10], { Dest: PDFName.of('middle') });
    link(first, [0, 0, 10, 10], { A: { S: 'GoTo', D: PDFString.of('end') } });
    link(first, [0, 0, 10, 10], { A: { S: 'GoTo', D: to(second) } });
    expect((await linksOf(doc)).map((found) => found.page)).toEqual([2, 1, 2, 1]);
  });

  it('leave out what leads nowhere in the document and is no address', async () => {
    const { doc } = await makeDoc();
    const [page] = doc.getPages();
    const script = (code: string) => ({ A: { S: 'JavaScript', JS: PDFString.of(code) } });
    const file = PDFString.of('other.pdf');
    for (const what of [
      script('app.alert(1)'),
      script("app.launchURL('https://example.com')"),
      script("window.open('https://example.com', true)"),
      { A: { S: 'Launch', F: PDFString.of('calc.exe') } },
      { A: { S: 'GoToR', F: file, D: [0, PDFName.of('Fit')] } },
      { A: { S: 'GoToR', F: PDFString.of('https://a.test/b.pdf'), D: file, NewWindow: true } },
      { A: { S: 'SubmitForm', F: PDFString.of('https://example.com') } },
      { A: { S: 'Named', N: 'NextPage' } },
      { A: { S: 'URI', URI: 12 } },
      uri('javascript:alert(1)'),
      uri('other.html'),
      { Dest: [doc.context.nextRef(), PDFName.of('Fit')] },
      { Dest: [99, PDFName.of('Fit')] },
      { Dest: PDFString.of('nowhere') },
      {},
    ]) {
      link(page, [0, 0, 10, 10], what);
    }
    expect(await linksOf(doc)).toEqual([]);
  });

  it('refuse a page that is not there, and a closed document', async () => {
    const { doc } = await makeDoc();
    const [page] = doc.getPages();
    link(page, [0, 0, 10, 10], { Dest: to(page) });
    const handle = await open(toBlob(await doc.save()));
    await expect(handle.links(1)).rejects.toMatchObject({ code: 'invalid' });
    const flying = handle.links(0);
    handle.destroy();
    await expect(flying).rejects.toMatchObject({ name: 'PdfError' });
    await expect(handle.links(0)).rejects.toMatchObject({ name: 'PdfError' });
  });
});
