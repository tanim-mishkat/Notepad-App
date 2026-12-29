import { describe, expect, it } from 'vitest';
import {
  COMPRESS,
  compressedName,
  customSize,
  decimalNumber,
  defaultUnit,
  editedName,
  extractName,
  filledName,
  fromImagesName,
  inUnit,
  markedName,
  mergedName,
  otherLevel,
  pageImageName,
  partName,
  pixelSize,
  resizedName,
  sizeLabel,
  toPageSize,
} from './tools';

describe('compress levels', () => {
  it('keep text at the light level and give it up at the strong one', () => {
    expect(COMPRESS.light.level).toBe('images');
    expect(COMPRESS.strong.level).toBe('raster');
    expect(otherLevel('light')).toBe('strong');
    expect(otherLevel('strong')).toBe('light');
  });
});

describe('page sizes', () => {
  it('reads a typed size in the unit it was typed in', () => {
    expect(customSize('210', '297', 'mm')).toEqual({
      width: expect.closeTo(595.28, 1),
      height: expect.closeTo(841.89, 1),
    });
    expect(customSize('8.5', '11', 'in')).toEqual({ width: 612, height: 792 });
    expect(customSize('8,5', '11', 'in')).toEqual({ width: 612, height: 792 });
  });

  it('has no size while one side is missing or out of reach', () => {
    expect(customSize('', '297', 'mm')).toBeNull();
    expect(customSize('0', '297', 'mm')).toBeNull();
    expect(customSize('abc', '297', 'mm')).toBeNull();
    expect(customSize('210', '99999', 'mm')).toBeNull();
    expect(customSize('201', '10', 'in')).toBeNull();
  });

  it('keeps a measure as it is typed, with one decimal mark', () => {
    expect(decimalNumber('8.5')).toBe('8.5');
    expect(decimalNumber('8,5')).toBe('8.5');
    expect(decimalNumber('8.')).toBe('8.');
    expect(decimalNumber('1.2.3')).toBe('1.23');
    expect(decimalNumber('21cm')).toBe('21');
    expect(decimalNumber('8.275')).toBe('8.27');
    expect(decimalNumber('')).toBe('');
  });

  it('asks the engine for the paper by name, or the typed size', () => {
    expect(toPageSize('a4', null)).toBe('a4');
    expect(toPageSize('letter', { width: 1, height: 1 })).toBe('letter');
    expect(toPageSize('custom', { width: 300, height: 400 })).toEqual({ width: 300, height: 400 });
    expect(toPageSize('custom', null)).toBeNull();
  });

  it('measures in inches where paper is, in millimetres elsewhere', () => {
    expect(defaultUnit('en-US')).toBe('in');
    expect(defaultUnit('fr-CA')).toBe('in');
    expect(defaultUnit('en-GB')).toBe('mm');
    expect(defaultUnit('de')).toBe('mm');
  });

  it('says a size in the unit', () => {
    expect(sizeLabel({ width: 595.28, height: 841.89 }, 'mm')).toBe('210 × 297 mm');
    expect(sizeLabel({ width: 612, height: 792 }, 'in')).toBe('8.5 × 11 in');
    expect(inUnit(612, 'mm')).toBe('216');
    expect(inUnit(595.28, 'in')).toBe('8.27');
  });

  it('counts the pixels of a page at a resolution', () => {
    expect(pixelSize({ width: 612, height: 792 }, 150)).toEqual({ width: 1275, height: 1650 });
    expect(pixelSize({ width: 0.1, height: 0.1 }, 72)).toEqual({ width: 1, height: 1 });
  });
});

describe('names', () => {
  it('marks what was done, once', () => {
    expect(editedName('Report.pdf')).toBe('Report (edited).pdf');
    expect(editedName('Report (edited).pdf')).toBe('Report (edited).pdf');
    // The number is the folder's, put there to tell two results apart.
    expect(editedName('Report (edited) 2.pdf')).toBe('Report (edited).pdf');
    expect(compressedName('Report (merged) 12.pdf')).toBe('Report (compressed).pdf');
    expect(editedName('Chapter 2.pdf')).toBe('Chapter 2 (edited).pdf');
    expect(compressedName('Report (edited).PDF')).toBe('Report (compressed).pdf');
    expect(resizedName('Report')).toBe('Report (resized).pdf');
  });

  it('marks a marked-up or filled-in copy the same way, in place of the last mark', () => {
    expect(markedName('Report.pdf')).toBe('Report (marked).pdf');
    expect(filledName('Report.pdf')).toBe('Report (filled).pdf');
    expect(markedName('Report (filled) 2.pdf')).toBe('Report (marked).pdf');
    expect(filledName('Report (marked).pdf')).toBe('Report (filled).pdf');
    expect(editedName('Report (marked).pdf')).toBe('Report (edited).pdf');
  });

  it('keeps a name whose dot is not an extension', () => {
    expect(editedName('Report v1.2')).toBe('Report v1.2 (edited).pdf');
  });

  it('names parts and page images by pages counted from 1', () => {
    expect(partName('Report.pdf', 0, 0)).toBe('Report p1.pdf');
    expect(partName('Report.pdf', 2, 6)).toBe('Report p3-7.pdf');
    expect(pageImageName('Report.pdf', 0, 'jpeg')).toBe('Report p1.jpg');
    expect(pageImageName('Report.pdf', 11, 'png')).toBe('Report p12.png');
  });

  it('names pages taken out for their stretch, or as a pick', () => {
    expect(extractName('Report.pdf', [2, 3, 4])).toBe('Report p3-5.pdf');
    expect(extractName('Report.pdf', [4])).toBe('Report p5.pdf');
    expect(extractName('Report.pdf', [0, 2, 5])).toBe('Report (pages).pdf');
    expect(mergedName('Report (edited).pdf')).toBe('Report (merged).pdf');
  });

  it('names a PDF of pictures for the first of them', () => {
    expect(fromImagesName('IMG_0001.jpg')).toBe('IMG_0001.pdf');
    expect(fromImagesName('scan')).toBe('scan.pdf');
  });
});
