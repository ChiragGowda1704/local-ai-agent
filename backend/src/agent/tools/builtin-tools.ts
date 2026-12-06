import { readdir, readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { readDocumentText } from '../../documents/extract.js';
import { Tool } from './tool.types.js';

const WORKSPACE = resolve(process.cwd(), 'workspace');

// Resolve a user-supplied path and make sure it stays inside workspace/
function safePath(name: string): string {
  const full = resolve(WORKSPACE, name);
  if (full !== WORKSPACE && !full.startsWith(WORKSPACE + sep)) {
    throw new Error('Access denied: path is outside the workspace folder');
  }
  return full;
}

export const getCurrentTime: Tool = {
  name: 'get_current_time',
  description:
    'Get the current date and time. Use this whenever the user asks about today, now, the date or the time.',
  parameters: {
    type: 'object',
    properties: {
      timezone: {
        type: 'string',
        description: 'IANA timezone, e.g. "Asia/Kolkata". Defaults to Asia/Kolkata.',
      },
    },
    required: [],
  },
  execute: (args) => {
    const timeZone = typeof args.timezone === 'string' ? args.timezone : 'Asia/Kolkata';
    try {
      return new Date().toLocaleString('en-IN', { timeZone, dateStyle: 'full', timeStyle: 'long' });
    } catch {
      throw new Error(`Invalid timezone: ${timeZone}`);
    }
  },
};

export const calculator: Tool = {
  name: 'calculator',
  description:
    'Evaluate a math expression exactly. Supports + - * / % ( ) and decimals. Always use this for arithmetic instead of calculating yourself.',
  parameters: {
    type: 'object',
    properties: {
      expression: {
        type: 'string',
        description: 'The math expression, e.g. "(12.5 * 4) + 7"',
      },
    },
    required: ['expression'],
  },
  execute: (args) => {
    const expr = String(args.expression ?? '').trim();
    // Whitelist: digits, operators, parens, dot, spaces only. No letters, so no code execution.
    if (!expr || !/^[0-9+\-*/%().\s]+$/.test(expr)) {
      throw new Error('Invalid expression. Use only numbers and + - * / % ( )');
    }
    const result = Function(`"use strict"; return (${expr});`)();
    if (typeof result !== 'number' || !Number.isFinite(result)) {
      throw new Error('Expression did not produce a valid number');
    }
    return String(result);
  },
};

export const listFiles: Tool = {
  name: 'list_files',
  description: 'List the files available in the workspace folder.',
  parameters: { type: 'object', properties: {}, required: [] },
  execute: async () => {
    const files = await readdir(WORKSPACE);
    return files.length ? files.join('\n') : '(workspace is empty)';
  },
};

export const readFileTool: Tool = {
  name: 'read_file',
  description:
    'Read the text content of a file (.txt, .md or .pdf) in the workspace folder. Use list_files first if you do not know the file name.',
  parameters: {
    type: 'object',
    properties: {
      filename: { type: 'string', description: 'File name, e.g. "notes.txt"' },
    },
    required: ['filename'],
  },
  execute: async (args) => {
    const name = String(args.filename ?? '');
    const data = await readFile(safePath(name));
    const text = await readDocumentText(name, data);
    // Keep the context small for a small model
    return text.length > 6000 ? text.slice(0, 6000) + '\n...[truncated]' : text;
  },
};
