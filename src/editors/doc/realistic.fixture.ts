// Documents as people write them, made with the same library the app exports with: for
// the tests that ask what a note keeps of them, and for the checks in a real browser.
import {
  AlignmentType,
  Document,
  ExternalHyperlink,
  Footer,
  FootnoteReferenceRun,
  Header,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  PageBreak,
  PageNumber,
  PageOrientation,
  Paragraph,
  Tab,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ISectionOptions,
} from 'docx';
import { PNG } from './docx.fixture';

type Block = Paragraph | Table;
const text = (value: string) =>
  new Paragraph({ spacing: { after: 160 }, children: [new TextRun(value)] });
const heading = (value: string, level: 1 | 2 | 3 = 1) =>
  new Paragraph({
    heading: [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][level - 1],
    children: [new TextRun(value)],
  });
const bullet = (value: string, level = 0) =>
  new Paragraph({ bullet: { level }, children: [new TextRun(value)] });
const numbered = (value: string, level = 0) =>
  new Paragraph({ numbering: { reference: 'steps', level }, children: [new TextRun(value)] });
const table = (rows: string[][]) =>
  new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: rows.map(
      (cells, row) =>
        new TableRow({
          tableHeader: row === 0,
          children: cells.map(
            (cell) =>
              new TableCell({
                children: [
                  new Paragraph({ children: [new TextRun({ text: cell, bold: row === 0 })] }),
                ],
              }),
          ),
        }),
    ),
  });
const link = (label: string, url: string) =>
  new ExternalHyperlink({
    link: url,
    children: [new TextRun({ text: label, style: 'Hyperlink' })],
  });

const NUMBERING = {
  config: [
    {
      reference: 'steps',
      levels: [0, 1, 2].map((level) => ({
        level,
        format: level === 1 ? LevelFormat.LOWER_LETTER : LevelFormat.DECIMAL,
        text: `%${level + 1}.`,
        alignment: AlignmentType.START,
        style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
      })),
    },
  ],
};

const LOREM =
  'The committee met on the third floor to review the plan for the coming year. Costs were lower than expected, and the team agreed to keep the schedule as it stands.';

const doc = (children: Block[], more: Partial<ISectionOptions> = {}, options = {}) =>
  new Document({ numbering: NUMBERING, sections: [{ children, ...more }], ...options });

/** Each by a name that says what it is. */
export const REALISTIC: Record<string, () => Document> = {
  letter: () =>
    doc([
      new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun('12 March 2026')] }),
      text('Dear Ms Rahman,'),
      text(`Thank you for your letter of 3 March. ${LOREM}`),
      text('I enclose the signed form (ref. A-204/B) and a cheque for $1,250.00.'),
      new Paragraph({
        children: [
          new TextRun('Yours sincerely,'),
          new TextRun({ break: 2 }),
          new TextRun('J. Okafor'),
        ],
      }),
    ]),
  report: () =>
    doc([
      new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun('Annual report')] }),
      heading('1. Summary'),
      text(LOREM),
      heading('1.1 Results', 2),
      new Paragraph({
        children: [
          new TextRun('Revenue rose by '),
          new TextRun({ text: '12%', bold: true }),
          new TextRun(' while costs fell, '),
          new TextRun({ text: 'for the first time', italics: true }),
          new TextRun('. See '),
          link('the full figures', 'https://example.com/figures?year=2025&view=all'),
          new TextRun('.'),
        ],
      }),
      table([
        ['Quarter', 'Revenue', 'Change'],
        ['Q1', '1,204', '+3%'],
        ['Q2', '1,310', '+9%'],
        ['Q3', '1,298', '-1%'],
      ]),
      heading('1.2 Next steps', 2),
      bullet('Hire two engineers'),
      bullet('Open the northern office'),
      bullet('By region', 0),
      bullet('North', 1),
      bullet('South', 1),
      heading('Appendix', 3),
      text('Figures are in thousands.'),
    ]),
  minutes: () =>
    doc([
      heading('Minutes: 4 May'),
      new Paragraph({
        children: [
          new TextRun({ text: 'Present: ', bold: true }),
          new TextRun('A. Khan, B. Lee, C. Diaz'),
        ],
      }),
      numbered('Apologies'),
      numbered('Matters arising'),
      numbered('Budget', 1),
      numbered('Premises', 1),
      numbered('Any other business'),
      text('Actions'),
      bullet('AK to send the figures by Friday'),
      bullet('BL to book the room (again)'),
      text('Next meeting: 1 June, 10:00.'),
    ]),
  resume: () =>
    doc([
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: 'Priya Nair', bold: true, size: 36 })],
      }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [
          new TextRun('priya.nair@example.com | +44 20 7946 0000 | '),
          link('example.com/priya', 'https://example.com/priya'),
        ],
      }),
      heading('Experience', 2),
      new Paragraph({
        children: [
          new TextRun({ text: 'Senior Engineer', bold: true }),
          new TextRun({ children: [new Tab(), '2021 to now'] }),
        ],
      }),
      bullet('Led a team of 6; cut build time by 40%'),
      bullet('C++, C#, F# and SQL_Server (T-SQL)'),
      heading('Education', 2),
      text('BSc Computer Science, 1st class'),
    ]),
  contract: () =>
    doc([
      heading('SERVICES AGREEMENT'),
      text(
        'This Agreement is made on 1 January 2026 between: (1) Alpha Ltd ("Client"); and (2) Beta LLP ("Supplier").',
      ),
      numbered('Definitions'),
      numbered('"Fees" means the sums in Schedule 1 [as amended].', 1),
      numbered('"Term" has the meaning in clause 2(a)(i).', 1),
      numbered('Term'),
      numbered('The Supplier shall not, without consent, assign its rights*.', 1),
      text('* Subject to clause 9.'),
      new Paragraph({
        children: [
          new TextRun('Signed: ____________________'),
          new TextRun({ children: [new Tab(), 'Date: __/__/____'] }),
        ],
      }),
    ]),
  footnotes: () =>
    doc(
      [
        heading('On sources'),
        new Paragraph({
          children: [
            new TextRun('The claim is disputed'),
            new FootnoteReferenceRun(1),
            new TextRun(' by most historians'),
            new FootnoteReferenceRun(2),
            new TextRun('.'),
          ],
        }),
        text(LOREM),
      ],
      {},
      {
        footnotes: {
          1: { children: [new Paragraph('Smith 2019, p. 4.')] },
          2: { children: [new Paragraph('See also Jones [2021].')] },
        },
      },
    ),
  styled: () =>
    doc([
      heading('Formatting'),
      new Paragraph({
        children: [
          new TextRun({ text: 'Underlined', underline: {} }),
          new TextRun(', '),
          new TextRun({ text: 'struck', strike: true }),
          new TextRun(', '),
          new TextRun({ text: 'red', color: 'C00000' }),
          new TextRun(', '),
          new TextRun({ text: 'highlighted', highlight: 'yellow' }),
          new TextRun(', H'),
          new TextRun({ text: '2', subScript: true }),
          new TextRun('O and x'),
          new TextRun({ text: '2', superScript: true }),
          new TextRun(', in '),
          new TextRun({ text: 'Courier', font: 'Courier New' }),
          new TextRun('.'),
        ],
      }),
      new Paragraph({
        alignment: AlignmentType.JUSTIFIED,
        indent: { firstLine: 720 },
        children: [new TextRun(LOREM)],
      }),
      new Paragraph({
        children: [new TextRun('First line'), new TextRun({ text: 'second line', break: 1 })],
      }),
      new Paragraph({ children: [new PageBreak()] }),
      text('After the break.'),
    ]),
  symbols: () =>
    doc([
      heading('Notes & symbols'),
      text(
        'Use *asterisks*, _underscores_, `backticks`, # hashes, > quotes and | pipes as they are.',
      ),
      text('2 * 3 * 4 = 24; a_b_c; snake_case_name; 5 < 6 > 4; <b>not bold</b>; &amp; R&D.'),
      text('1. Not a list item. - Nor this. + Or this.'),
      text('C:\\Users\\name\\file.txt and \\n are backslashes.'),
      text('Email a.b@example.com or visit https://example.com/a_b?c=d&e=f#g today.'),
      text('Price: $5 to $10, ~20% off; tildes ~~not struck~~ here.'),
      text('[x] not a task, [link] not a link, ![img] not a picture.'),
      text('***'),
      text('---'),
      text('    four spaces lead this line'),
    ]),
  pictures: () =>
    doc([
      heading('Site photos'),
      text('The entrance, seen from the road:'),
      new Paragraph({
        children: [
          new ImageRun({
            type: 'png',
            data: PNG,
            transformation: { width: 300, height: 200 },
            altText: { name: 'Entrance', title: 'Entrance', description: 'The entrance' },
          }),
        ],
      }),
      text('Figure 1. The entrance.'),
    ]),
  headed: () =>
    doc([heading('Policy'), text(LOREM), text(LOREM)], {
      headers: { default: new Header({ children: [new Paragraph('Acme Ltd: Confidential')] }) },
      footers: {
        default: new Footer({
          children: [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              children: [new TextRun({ children: ['Page ', PageNumber.CURRENT] })],
            }),
          ],
        }),
      },
    }),
  mixedTable: () =>
    doc([
      heading('Timetable'),
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({
            children: [new TableCell({ columnSpan: 2, children: [new Paragraph('Week 1')] })],
          }),
          new TableRow({
            children: [
              new TableCell({ children: [new Paragraph('Mon'), new Paragraph('09:00 to 11:00')] }),
              new TableCell({ children: [bullet('Maths'), bullet('Physics')] }),
            ],
          }),
        ],
      }),
      text('Rooms may change.'),
    ]),
  arabic: () =>
    doc([
      new Paragraph({
        bidirectional: true,
        heading: HeadingLevel.HEADING_1,
        children: [new TextRun({ text: 'تقرير سنوي', rightToLeft: true })],
      }),
      new Paragraph({
        bidirectional: true,
        children: [
          new TextRun({
            text: 'اجتمعت اللجنة في الطابق الثالث لمراجعة خطة العام المقبل.',
            rightToLeft: true,
          }),
        ],
      }),
      new Paragraph({
        bidirectional: true,
        children: [new TextRun({ text: 'שלום עולם, זהו מסמך בדיקה.', rightToLeft: true })],
      }),
    ]),
  asian: () =>
    doc([
      heading('年度報告'),
      text('委員会は三階に集まり、来年の計画を見直しました。'),
      text('委员会在三楼开会，审查来年的计划。'),
      text('위원회는 내년 계획을 검토하기 위해 3층에서 모였습니다.'),
      heading('বার্ষিক প্রতিবেদন', 2),
      text('কমিটি আগামী বছরের পরিকল্পনা পর্যালোচনা করতে তৃতীয় তলায় বৈঠক করেছে।'),
    ]),
  landscape: () =>
    new Document({
      numbering: NUMBERING,
      sections: [
        { children: [heading('Upright'), text(LOREM)] },
        {
          properties: { page: { size: { orientation: PageOrientation.LANDSCAPE } } },
          children: [
            heading('On its side'),
            table([
              ['A', 'B', 'C', 'D'],
              ['1', '2', '3', '4'],
            ]),
          ],
        },
      ],
    }),
};

export const realisticBlob = (name: string) => Packer.toBlob(REALISTIC[name]!());
