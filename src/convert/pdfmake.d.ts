// pdfmake ships no types; only what the converters use.
declare module 'pdfmake/build/pdfmake' {
  const pdfMake: {
    addFontContainer(container: object): void;
    setUrlAccessPolicy(allow: (url: string) => boolean): void;
    createPdf(definition: object): { getBlob(): Promise<Blob> };
  };
  export default pdfMake;
}

declare module 'pdfmake/build/fonts/Roboto' {
  /** Font files as base64, by file name. */
  const container: { vfs: Record<string, { data: string }> };
  export default container;
}

declare module 'pdfmake/build/standard-fonts/Courier' {
  const container: object;
  export default container;
}
