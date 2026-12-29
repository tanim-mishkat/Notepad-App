import type { Size } from './engine';

/** How large a picture is, turned the way it is shown. Fails for what the browser cannot show. */
export async function pictureSize(picture: Blob): Promise<Size> {
  const url = URL.createObjectURL(picture);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height) throw new Error('empty');
    return { width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}
