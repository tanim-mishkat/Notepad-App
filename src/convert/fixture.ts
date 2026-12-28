// Test data: every element a note can hold.
export const FIXTURE = `# Title

## Second

###### Sixth

Plain **bold** *italic* ~~struck~~ \`inline()\` and [a link](https://example.com/a_(b)).

Hard  
break, soft
break, <https://auto.example> and ![a cat](https://example.com/cat.png).

> Quoted **text**
>
> > Nested quote

- one
- two
    - three
        - four
            - five

3. third
4. fourth

- [ ] open task
- [x] done task

| Name | Qty |  |
|------|----:|--|
| **Tea** | 2 |  |
|  | \`x\` | [site](http://example.org) |

\`\`\`js
const a = '**not bold**'; // </script>
    indented();
\`\`\`

---

Emoji 🎉 and mixed: Hello مرحبا שלום.
`;

export const EDGE_CASES: Record<string, string> = {
  empty: '',
  whitespace: '  \n\n\t\n  ',
  'long line': `${'word '.repeat(3000)}\n\n${'x'.repeat(5000)}`,
  'long table cell': `| a | b |\n|---|---|\n| ${'y'.repeat(600)} | z |`,
  'wide table': `|${' c |'.repeat(40)}\n|${'---|'.repeat(40)}\n|${' d |'.repeat(40)}`,
  'long code': `\`\`\`\n${'z'.repeat(1000)}\n${'line\n'.repeat(200)}\`\`\``,
  'deep nesting': Array.from({ length: 14 }, (_, i) => `${'  '.repeat(i)}- level ${i}`).join('\n'),
  'deep quotes': `${'>'.repeat(30)} deep`,
  'empty parts': '- \n- [ ] \n\n> \n\n```\n```\n\n| a |\n|---|\n|   |',
  'odd list items': '- ```\n  code first\n  ```\n- - nested first\n- | t |\n  |---|\n  | 1 |',
  'control characters': 'a\u0000b\u0007c\ud800d',
};
