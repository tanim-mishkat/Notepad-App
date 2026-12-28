import pdfMake from 'pdfmake/build/pdfmake';
import roboto from 'pdfmake/build/fonts/Roboto';
import courier from 'pdfmake/build/standard-fonts/Courier';

pdfMake.addFontContainer(roboto);
pdfMake.addFontContainer(courier);
// Everything is bundled: nothing is ever fetched.
pdfMake.setUrlAccessPolicy(() => false);

export const createPdfBlob = (definition: object) => pdfMake.createPdf(definition).getBlob();
