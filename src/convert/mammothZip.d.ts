/** mammoth's own zip reader, so that no second zip library is needed. */
declare module 'mammoth/lib/zipfile.js' {
  export function openArrayBuffer(data: ArrayBuffer): Promise<{
    exists(path: string): boolean;
    read(path: string, encoding: string): Promise<string>;
    write(path: string, contents: string): void;
    toArrayBuffer(): Promise<ArrayBuffer>;
  }>;
}
