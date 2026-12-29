// The Word viewer where the unit tests cannot go: a real frame, its sandbox and its policy.
import {
  FRAME_HTML,
  hears,
  holdFrames,
  SANDBOX,
  SANDBOX_LISTENING,
} from '../../src/editors/doc/contain';
import { docx, hostile } from '../../src/editors/doc/docx.fixture';
import { attach, drawDoc, readDoc } from '../../src/editors/doc/render';

type Check = (ok: boolean, what: string) => void;
type Case = (check: Check, note: (text: string) => void) => Promise<void>;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function load(sandbox: string): Promise<HTMLIFrameElement> {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', sandbox);
    frame.srcdoc = FRAME_HTML;
    frame.width = '900';
    frame.height = '600';
    frame.onload = () => resolve(frame);
    document.body.append(frame);
  });
}

/** The frame as the viewer makes it: strict, or allowed scripts where nothing is heard without. */
async function frameFor() {
  let frame = await load(SANDBOX);
  if (!hears(frame.contentDocument!)) {
    frame.remove();
    frame = await load(SANDBOX_LISTENING);
  }
  return frame;
}

const pwned = () => (window as { pwned?: unknown }).pwned;

export const docCases: Record<string, Case> = {
  // Every address in this file is on another origin: the runner fails if one is asked for.
  'doc hostile file': async (check, note) => {
    const frame = await frameFor();
    const inside = frame.contentDocument!;
    note(`sandbox="${frame.getAttribute('sandbox')}"`);
    const drawn = await drawDoc(await readDoc(await docx(hostile())), inside);
    inside.head.append(...drawn.styles);
    const stage = inside.querySelector('.stage')!;
    await attach(stage, drawn.sheets, new AbortController().signal, () => {});
    await Promise.all(drawn.pictures.map((picture) => drawn.show(picture)));
    await wait(400);

    check(pwned() === undefined, 'a script of the document ran');
    check(stage.textContent!.includes('<script>parent.pwned=1</script>'), 'markup is not text');
    const all = [...inside.querySelectorAll('*')];
    const live = all.filter((element) =>
      /^(script|iframe|object|embed|link|form|base)$/.test(element.localName),
    );
    check(!live.length, `elements that act: ${live.map((element) => element.localName).join()}`);
    const loud = all.filter((element) =>
      [...element.attributes].some(
        ({ name, value }) =>
          name.startsWith('on') ||
          (/^(src|href|xlink:href)$/.test(name) && !/^(blob:|data:image\/)/.test(value)),
      ),
    );
    check(!loud.length, `handlers or addresses on: ${loud.map((el) => el.localName).join()}`);
    const shown = [...inside.querySelectorAll('img')].filter(
      (img) => img.src.startsWith('blob:') && img.naturalWidth > 0,
    );
    check(shown.length === 2, `pictures out of the file: ${shown.length}`);
    check(drawn.links.get(inside.querySelector('a[role=link]')!)?.type === 'url', 'no link kept');
    drawn.close();
    frame.remove();
  },

  // The second wall, as if the first had let markup through. Addresses are of this origin,
  // so a browser that lists refused requests does not fail the run for them.
  'doc frame, forced markup': async (check, note) => {
    holdFrames();
    const frame = await frameFor();
    const inside = frame.contentDocument!;
    const refused = new Set<string>();
    inside.addEventListener('securitypolicyviolation', (event) =>
      refused.add(event.effectiveDirective.replace(/-(elem|attr)$/, '')),
    );
    const box = inside.createElement('div');
    box.innerHTML =
      '<img src="/probe.png"><img src="x" onerror="parent.pwned=2">' +
      '<link rel="stylesheet" href="/probe.css"><style>@import "/probe.css";</style>' +
      '<iframe src="/"></iframe><form action="/" target="_top"></form>' +
      '<meta http-equiv="refresh" content="0;url=/?went=refresh"><a href="/?went=link">x</a>';
    inside.body.append(box);
    const script = inside.createElement('script');
    script.textContent = 'parent.pwned=2';
    box.append(script);
    try {
      box.querySelector('form')!.submit();
    } catch {
      // Refused out loud, which is as good.
    }
    box.querySelector('a')!.click();
    await wait(900);

    check(pwned() === undefined, 'forced markup ran a script');
    note(`refused: ${[...refused].sort().join(' ')}`);
    // Where the sandbox already forbids scripts, the policy is never asked about one.
    const scripts = frame.getAttribute('sandbox') === SANDBOX ? [] : ['script-src'];
    for (const directive of ['img-src', 'style-src', 'frame-src', ...scripts]) {
      check(refused.has(directive), `${directive} was not refused`);
    }
    // Still its own document, or the browser's page for a refused one: never the address.
    let went: string;
    try {
      went = frame.contentWindow!.location.href;
    } catch {
      went = 'refused';
    }
    check(!went.includes('went='), `the frame went to ${went}`);
    check(!location.search.includes('went='), 'the page was taken elsewhere');
    frame.remove();
  },
};
