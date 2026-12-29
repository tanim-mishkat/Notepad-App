// The text layer's font as the browser sets it, measured without touching the page.
let context: CanvasRenderingContext2D | null | undefined;
const FONT_PX = 100;

/** How wide `text` is set in the text layer's font, per unit of font size. 0 if unknown. */
export function naturalWidth(text: string): number {
  if (context === undefined) {
    context = document.createElement('canvas').getContext('2d');
    // The same family as `.pdf-text`.
    if (context) context.font = `${FONT_PX}px sans-serif`;
  }
  return context ? context.measureText(text).width / FONT_PX : 0;
}
