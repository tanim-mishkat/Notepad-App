import { isDateFormat } from './format';
import { escapeXml, type Tag } from './xml';

// Number format codes to and from OpenDocument data styles. The code itself is also written
// on each style in a namespace of our own, so that our files lose nothing.

export const CODE_ATTRIBUTE = 'np:format-code';

/** Sections of a code, split at the `;` outside quotes and brackets. */
const sections = (code: string) => code.match(/(?:"[^"]*"|\[[^\]]*\]|\\.|[^;"[\\])+/g) ?? [''];

/** What the sections before the last are for, when the code does not say: by their number. */
const USUAL = [['>=0'], ['>0', '<0'], ['>0', '<0', '=0']];
const CONDITION = /\[(<=|>=|<>|<|>|=)(-?[\d.]+)\]/;

const PART =
  /"([^"]*)"|\\(.)|_(.)|\*.|\[\$([^\]-]*)(?:-[^\]]*)?\]|\[(h+|m+|s+)\]|\[(Red)\]|\[[^\]]*\]|(AM\/PM|A\/P)|(y+|m+|d+|h+|s+)(\.0+)?|((?:[#0?][#0?,]*)(?:\.[#0?]*)?|\.[#0?]+)([Ee][+-]0+)?|(@)|(General)|(.)/gi;

const tag = (name: string, attributes = '', content = '') =>
  content ? `<${name}${attributes}>${content}</${name}>` : `<${name}${attributes}/>`;
const long = (yes: boolean) => (yes ? ' number:style="long"' : '');

function digits(number: string, exponent?: string) {
  const [whole = '', fraction = ''] = number.split('.');
  const places =
    ` number:decimal-places="${fraction.length}"` +
    ` number:min-integer-digits="${whole.replace(/[^0]/g, '').length}"` +
    (whole.includes(',') ? ' number:grouping="true"' : '');
  return exponent
    ? tag(
        'number:scientific-number',
        `${places} number:min-exponent-digits="${exponent.length - 2}"`,
      )
    : tag('number:number', places);
}

function styleOf(section: string, name: string, attributes: string, map: string) {
  const date = isDateFormat(section);
  const found = [...section.matchAll(PART)];
  let text = '';
  let body = '';
  let color = '';
  let elapsed = false;
  let lastDate = '';
  const flush = () => {
    if (text) body += tag('number:text', '', escapeXml(text));
    text = '';
  };
  const add = (element: string) => {
    flush();
    body += element;
  };
  found.forEach((part, i) => {
    const [, quoted, escaped, space, symbol, span, red, meridiem, time, fraction] = part;
    const [number, exponent, content, general, other] = part.slice(10);
    if (quoted !== undefined || escaped !== undefined) text += quoted ?? escaped;
    else if (space !== undefined) text += ' ';
    else if (symbol) add(tag('number:currency-symbol', '', escapeXml(symbol)));
    else if (red) color = tag('style:text-properties', ' fo:color="#ff0000"');
    else if (meridiem) add(tag('number:am-pm'));
    else if (span || (date && time)) {
      const word = (span ?? time!).toLowerCase();
      const unit = word[0]!;
      const two = word.length > 1;
      if (span) elapsed = true;
      const next = found
        .slice(i + 1)
        .find((other) => other[8])?.[8]?.[0]
        ?.toLowerCase();
      if (unit === 'y') add(tag('number:year', long(word.length > 2)));
      else if (unit === 'd' && word.length > 2) {
        add(tag('number:day-of-week', long(word.length > 3)));
      } else if (unit === 'd') add(tag('number:day', long(two)));
      else if (unit === 'h') add(tag('number:hours', long(two)));
      else if (unit === 's') {
        const places = fraction ? ` number:decimal-places="${fraction.length - 1}"` : '';
        add(tag('number:seconds', long(two) + places));
      } else if (word.length < 3 && (lastDate === 'h' || next === 's')) {
        add(tag('number:minutes', long(two)));
      } else {
        const textual = word.length > 2 ? ' number:textual="true"' : '';
        add(tag('number:month', textual + long(word.length === 2 || word.length > 3)));
      }
      lastDate = unit;
    } else if (number) add(digits(number, exponent));
    else if (content) add(tag('number:text-content'));
    else if (general) add(tag('number:number', ' number:min-integer-digits="1"'));
    else text += other ?? part[0].replace(/^\[.*\]$|^\*.$/, '');
  });
  flush();
  const kind = date
    ? /[yd]/i.test(section)
      ? 'date'
      : 'time'
    : section.includes('%')
      ? 'percentage'
      : section.includes('@')
        ? 'text'
        : /\[\$|[$€£¥₹৳]/.test(section)
          ? 'currency'
          : 'number';
  const overflow = elapsed ? ' number:truncate-on-overflow="false"' : '';
  return tag(
    `number:${kind}-style`,
    ` style:name="${name}"${overflow}${attributes}`,
    color + body + map,
  );
}

/** The data styles for a format code; the one to refer to is called `name`. */
export function writeDataStyle(code: string, name: string): string {
  const parts = sections(code);
  const own = ` ${CODE_ATTRIBUTE}="${escapeXml(code)}"`;
  const last = parts.pop()!;
  // One style per section; the last one says when each of the others applies instead.
  let before = '';
  let maps = '';
  parts.forEach((section, i) => {
    const [, op, operand] = CONDITION.exec(section) ?? [];
    const condition = op
      ? `${op === '<>' ? '!=' : op}${operand}`
      : USUAL[Math.min(parts.length, USUAL.length) - 1]![i];
    before += styleOf(section, `${name}P${i}`, '', '');
    maps += tag(
      'style:map',
      ` style:condition="value()${escapeXml(condition ?? '>=0')}" style:apply-style-name="${name}P${i}"`,
    );
  });
  return before + styleOf(last, name, own, maps);
}

const literal = (text: string) =>
  /^[-+$/():!^&'~{}<>= ]*$/.test(text) ? text : `"${text.replaceAll('"', '')}"`;

/** One data style being read. */
export function dataStyle(start: Tag) {
  const { attributes } = start;
  const percentage = start.name === 'number:percentage-style';
  const elapsed = attributes['number:truncate-on-overflow'] === 'false';
  let code = '';
  let color = '';
  const maps: { condition: string; style: string }[] = [];
  return {
    name: attributes['style:name']!,
    /** A literal or currency symbol's characters. */
    text(value: string, currency: boolean) {
      if (percentage && value.includes('%')) code += value.split('%').map(literalOrNone).join('%');
      else code += currency ? `"${value.replaceAll('"', '')}"` : literal(value);
    },
    element({ name, attributes: a }: Tag) {
      const isLong = a['number:style'] === 'long';
      const zeros = (count: string | undefined) => '0'.repeat(Math.min(Number(count) || 0, 30));
      const number = () => {
        const whole = zeros(a['number:min-integer-digits']);
        const places = zeros(a['number:decimal-places']);
        const grouped = a['number:grouping'] === 'true' ? `#,##${whole || '#'}` : whole || '#';
        return places ? `${grouped}.${places}` : grouped;
      };
      const two = (unit: string) => (isLong ? unit + unit : unit);
      const elapsedOr = (part: string) => (elapsed && !/\[/.test(code) ? `[${part}]` : part);
      switch (name) {
        case 'number:number':
          code +=
            a['number:decimal-places'] === undefined && a['number:grouping'] === undefined
              ? 'General'
              : number();
          break;
        case 'number:scientific-number':
          code += `${number()}E+${zeros(a['number:min-exponent-digits']) || '00'}`;
          break;
        case 'number:fraction':
          code += '# ?/?';
          break;
        case 'number:year':
          code += isLong ? 'yyyy' : 'yy';
          break;
        case 'number:month':
          if (a['number:textual'] === 'true') code += isLong ? 'mmmm' : 'mmm';
          else code += two('m');
          break;
        case 'number:day':
          code += two('d');
          break;
        case 'number:day-of-week':
          code += isLong ? 'dddd' : 'ddd';
          break;
        case 'number:hours':
          code += elapsedOr(two('h'));
          break;
        case 'number:minutes':
          code += two('m');
          break;
        case 'number:seconds': {
          const places = zeros(a['number:decimal-places']);
          code += two('s') + (places ? `.${places}` : '');
          break;
        }
        case 'number:am-pm':
          code += 'AM/PM';
          break;
        case 'number:text-content':
          code += '@';
          break;
        case 'style:text-properties':
          if (a['fo:color']?.toLowerCase() === '#ff0000') color = '[Red]';
          break;
        case 'style:map': {
          const condition = /^value\(\)\s*(<=|>=|!=|<|>|=)\s*(-?[\d.]+)$/.exec(
            a['style:condition'] ?? '',
          );
          if (condition && maps.length < 3) {
            const op = condition[1] === '!=' ? '<>' : condition[1]!;
            maps.push({ condition: op + condition[2], style: a['style:apply-style-name']! });
          }
          break;
        }
      }
    },
    /** The code, given the codes of the styles read before. */
    code(codes: Map<string, string>): string {
      const own = attributes[CODE_ATTRIBUTE];
      if (own !== undefined) return own;
      const earlier = maps.map(({ style }) => codes.get(style));
      if (earlier.includes(undefined)) return color + code;
      const usual = maps.every((map, i) => map.condition === USUAL[maps.length - 1]![i]);
      const parts = earlier.map((part, i) => (usual ? '' : `[${maps[i]!.condition}]`) + part);
      return [...parts, color + code].join(';');
    },
  };
}

const literalOrNone = (text: string) => (text ? literal(text) : '');
