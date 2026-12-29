// Word files made by hand for the tests: as plain or as hostile as each one asks.
import JSZip from 'jszip';

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" ' +
  'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export const TRAP = 'http://127.0.0.1:4381';

/** A relationship of the document part. `External` unless the target is a path in the zip. */
export const rel = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="${type.includes(':') ? type : `${REL}/${type}`}" ` +
  `Target="${target}"${/^[a-z][a-z0-9+.-]*:/i.test(target) ? ' TargetMode="External"' : ''}/>`;

export const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/** A picture in the text, by the id of its relationship. `link` says it lies elsewhere. */
export const picture = (id: string, attribute = 'r:embed') =>
  '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="952500"/><a:graphic>' +
  '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
  `<pic:blipFill><a:blip ${attribute}="${id}"/></pic:blipFill><pic:spPr><a:xfrm>` +
  '<a:ext cx="952500" cy="952500"/></a:xfrm></pic:spPr></pic:pic></a:graphicData></a:graphic>' +
  '</wp:inline></w:drawing></w:r></w:p>';

export interface Parts {
  body?: string;
  /** Relationships of the document, as `rel` makes them. */
  rels?: string;
  /** Other files of the zip, by path. A file here takes the place of the one made. */
  files?: Record<string, string | Uint8Array>;
}

const TYPES =
  `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Default Extension="png" ContentType="image/png"/>' +
  '<Default Extension="svg" ContentType="image/svg+xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>';

export const relationships = (inner: string) =>
  `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${inner}</Relationships>`;

export const part = (name: string, inner: string) => `${HEAD}<w:${name} ${NS}>${inner}</w:${name}>`;

/** The bytes of a `.docx` with `body` on one A4 page. */
export async function docxBytes({ body = '', rels = '', files = {} }: Parts = {}) {
  const zip = new JSZip();
  const all: Record<string, string | Uint8Array> = {
    '[Content_Types].xml': TYPES,
    '_rels/.rels': relationships(rel('rId1', 'officeDocument', 'word/document.xml')),
    'word/_rels/document.xml.rels': relationships(rels),
    'word/document.xml': part(
      'document',
      `<w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>` +
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708"/>' +
        '</w:sectPr></w:body>',
    ),
    ...files,
  };
  for (const [path, content] of Object.entries(all)) zip.file(path, content);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export const docx = async (parts?: Parts) =>
  new Blob([(await docxBytes(parts)) as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });

/** A 1x1 PNG. */
export const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ),
  (char) => char.charCodeAt(0),
);

/** A picture that would run a script and send for another, were it ever more than a picture. */
export const HOSTILE_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" onload="parent.pwned=1">` +
  `<script>parent.pwned=1</script><image href="${TRAP}/svg-image.png" width="10" height="10"/>` +
  `<foreignObject><iframe xmlns="http://www.w3.org/1999/xhtml" src="${TRAP}/svg-frame"/></foreignObject></svg>`;

/** Every way this app knows for a document to reach out of itself, in one file. */
export function hostile(): Parts {
  const address = (name: string) => `${TRAP}/${name}`;
  return {
    body:
      p(
        'Before &lt;script&gt;parent.pwned=1&lt;/script&gt; &lt;img src=x onerror=parent.pwned=1&gt; after',
      ) +
      picture('rIdOut', 'r:link') +
      picture('rIdOut') +
      picture('rIdSvg') +
      picture('rIdPng') +
      picture('rIdGone') +
      `<w:p><w:fldSimple w:instr=' INCLUDEPICTURE "${address('include.png')}" \\d '><w:r><w:t>field</w:t></w:r></w:fldSimple></w:p>` +
      `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> INCLUDETEXT "${address('include.txt')}" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>` +
      '<w:altChunk r:id="rIdChunk"/>' +
      ['rIdJs', 'rIdData', 'rIdVb', 'rIdFile', 'rIdWeb', 'rIdMail', 'rIdBadMail', 'rIdTel']
        .map(
          (id) => `<w:p><w:hyperlink r:id="${id}"><w:r><w:t>${id}</w:t></w:r></w:hyperlink></w:p>`,
        )
        .join('') +
      '<w:p><w:hyperlink w:anchor="place"><w:r><w:t>inside</w:t></w:r></w:hyperlink></w:p>' +
      '<w:p><w:bookmarkStart w:id="1" w:name="place"/><w:bookmarkEnd w:id="1"/><w:r><w:t>Place</w:t></w:r></w:p>' +
      '<w:p><w:bookmarkStart w:id="2" w:name="root"/><w:bookmarkStart w:id="3" w:name="stage"/><w:r><w:t>Names</w:t></w:r></w:p>' +
      `<w:p><w:r><w:pict><v:shape style="width:50pt;height:50pt;background:url(${address('vml-style.png')})" fillcolor="url(${address('vml-fill.png')})" onclick="parent.pwned=1"><v:imagedata r:id="rIdOut" o:title="x"/></v:shape></w:pict></w:r></w:p>` +
      `<w:p><w:r><w:pict><v:rect style="width:50pt;height:50pt" fillcolor="url(${address('rect-fill.png')})"><v:stroke color="url(${address('stroke.png')})"/></v:rect></w:pict></w:r></w:p>` +
      '<w:p><m:oMath><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>x</m:t></m:r></m:den></m:f></m:oMath></w:p>' +
      `<w:p><w:pPr><w:pStyle w:val="Evil"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="x;background:url(${address('font-prop.png')})"/><w:color w:val="red;background:url(${address('colour.png')})"/></w:rPr><w:t>Styled</w:t></w:r></w:p>` +
      '<w:p><w:r><w:object><o:OLEObject Type="Link" ProgID="Excel.Sheet" r:id="rIdOle"/></w:object></w:r></w:p>',
    rels:
      rel('rIdOut', 'image', address('picture.png')) +
      rel('rIdSvg', 'image', 'media/evil.svg') +
      rel('rIdPng', 'image', 'media/dot.png') +
      rel('rIdGone', 'image', 'media/missing.png') +
      rel('rIdChunk', 'aFChunk', 'chunk.html') +
      rel('rIdJs', 'hyperlink', 'javascript:parent.pwned=1') +
      rel('rIdData', 'hyperlink', 'data:text/html,&lt;script&gt;parent.pwned=1&lt;/script&gt;') +
      rel('rIdVb', 'hyperlink', 'vbscript:msgbox(1)') +
      rel('rIdFile', 'hyperlink', 'file:///etc/passwd') +
      rel('rIdWeb', 'hyperlink', 'https://example.com/page?q=1') +
      rel('rIdMail', 'hyperlink', 'mailto:someone@example.com') +
      rel('rIdBadMail', 'hyperlink', 'mailto:100%@example.com') +
      rel('rIdTel', 'hyperlink', 'tel:+123') +
      rel('rIdOle', 'oleObject', address('linked.xlsx')) +
      rel('rIdStyles', 'styles', 'styles.xml') +
      rel('rIdSettings', 'settings', 'settings.xml') +
      rel('rIdFonts', 'fontTable', 'fontTable.xml'),
    files: {
      'word/media/evil.svg': HOSTILE_SVG,
      'word/media/dot.png': PNG,
      'word/chunk.html': `<html><body><script>parent.pwned=1</script><img src="${address('chunk.png')}"><a href="javascript:parent.pwned=1">x</a></body></html>`,
      'word/styles.xml': part(
        'styles',
        `<w:style w:type="paragraph" w:styleId="Evil"><w:name w:val="Evil"/><w:rPr><w:rFonts w:ascii="a; } * { background: url(${address('style-font.png')}) } @import url(${address('import.css')}); .x { font-family: a"/><w:color w:val="000000; background-image: url(${address('style-colour.png')})"/></w:rPr></w:style>` +
          `<w:style w:type="paragraph" w:styleId="x} @import '${address('id-import.css')}'; body{background:url(${address('style-id.png')})} .y{"><w:name w:val="Worse"/></w:style>`,
      ),
      'word/settings.xml': part('settings', '<w:attachedTemplate r:id="rIdTemplate"/>'),
      'word/_rels/settings.xml.rels': relationships(
        rel('rIdTemplate', 'attachedTemplate', address('template.dotm')),
      ),
      'word/fontTable.xml': part(
        'fonts',
        `<w:font w:name="Trap; src: url(${address('font.ttf')})"><w:embedRegular r:id="rIdFont"/></w:font>`,
      ),
      'word/_rels/fontTable.xml.rels': relationships(rel('rIdFont', 'font', address('font.odttf'))),
    },
  };
}
