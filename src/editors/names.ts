// Names of the files a tool makes. Pure.

/**
 * A name's stem without the mark a tool left on it, nor the number its folder put after
 * that mark: "Report (edited) 2" is "Report" again, so a second edit is not "(edited) 2 (edited)".
 */
export const withoutMark = (stem: string, marks: readonly string[]) =>
  stem.replace(new RegExp(` \\((?:${marks.join('|')})\\)(?: \\d+)?$`), '');
