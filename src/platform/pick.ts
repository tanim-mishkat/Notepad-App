// Older iOS Safari has no `cancel` event. Files can arrive a while after focus returns
// (photo conversion, cloud downloads), so wait generously before giving up.
const CANCEL_GRACE_MS = 5_000;

export function pickFiles({
  accept,
  multiple = false,
}: { accept?: string; multiple?: boolean } = {}): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.hidden = true;
    input.multiple = multiple;
    if (accept) input.accept = accept;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (files: File[]) => {
      window.removeEventListener('focus', onFocus);
      clearTimeout(timer);
      input.remove();
      resolve(files);
    };
    const finish = () => done(Array.from(input.files ?? []));
    const onFocus = () => {
      timer = setTimeout(finish, CANCEL_GRACE_MS);
    };
    input.onchange = finish;
    input.oncancel = () => done([]);

    document.body.append(input);
    input.click();
    window.addEventListener('focus', onFocus, { once: true });
  });
}
