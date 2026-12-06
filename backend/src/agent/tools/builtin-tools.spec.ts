import { describe, expect, it } from 'vitest';
import { calculator, getCurrentTime, readFileTool } from './builtin-tools.js';

describe('calculator', () => {
  it('evaluates expressions with correct precedence', () => {
    expect(calculator.execute({ expression: '2 + 3 * 4' })).toBe('14');
    expect(calculator.execute({ expression: '(12.5 * 4) + 7' })).toBe('57');
  });

  it('rejects anything that is not plain math', () => {
    expect(() => calculator.execute({ expression: 'process.exit(1)' })).toThrow('Invalid expression');
    expect(() => calculator.execute({ expression: '' })).toThrow();
  });

  it('rejects results that are not finite numbers', () => {
    expect(() => calculator.execute({ expression: '1 / 0' })).toThrow('valid number');
  });
});

describe('get_current_time', () => {
  it('rejects an invalid timezone', () => {
    expect(() => getCurrentTime.execute({ timezone: 'Not/AZone' })).toThrow('Invalid timezone');
  });
});

describe('read_file sandbox', () => {
  it('blocks paths outside the workspace folder', async () => {
    await expect(
      Promise.resolve(readFileTool.execute({ filename: '../package.json' })),
    ).rejects.toThrow('Access denied');
  });
});
