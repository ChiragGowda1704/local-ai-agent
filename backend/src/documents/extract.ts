import { extname } from 'node:path';
import { extractText, getDocumentProxy } from 'unpdf';

// Returns the plain text of a .txt / .md / .pdf file
export async function readDocumentText(name: string, data: Buffer): Promise<string> {
  if (extname(name).toLowerCase() === '.pdf') {
    const pdf = await getDocumentProxy(new Uint8Array(data));
    const { text } = await extractText(pdf, { mergePages: true });
    return text;
  }
  return data.toString('utf-8');
}
