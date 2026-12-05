import { RUN_STATUSES } from '@hq/core';
import { describe, expect, it } from 'vitest';
import { parseStatusFilter } from '../src/commands/status.js';
import { CliError } from '../src/context.js';

describe('parseStatusFilter', () => {
  it('parses multiple statuses and preserves their first occurrence order', () => {
    expect(parseStatusFilter('done,cancelled')).toEqual(['done', 'cancelled']);
    expect(parseStatusFilter('cancelled,done,cancelled')).toEqual(['cancelled', 'done']);
  });

  it('trims whitespace and removes empty entries and duplicates', () => {
    expect(parseStatusFilter(' done , ,done ')).toEqual(['done']);
  });

  it.each([
    ['done,nope', 'nope'],
    ['Done', 'Done'],
    ['foo,done,bar', 'foo, bar'],
  ])('reports unknown statuses in %j', (raw, unknown) => {
    expect(() => parseStatusFilter(raw)).toThrow(expect.objectContaining({
      constructor: CliError,
      exitCode: 2,
      message: `알 수 없는 상태: ${unknown}\n가능한 상태: ${RUN_STATUSES.join(', ')}`,
    }));
  });

  it.each(['', ','])('rejects empty filters %j', (raw) => {
    expect(() => parseStatusFilter(raw)).toThrow(expect.objectContaining({
      constructor: CliError,
      exitCode: 2,
      message: `--status에 상태를 하나 이상 적으세요\n가능한 상태: ${RUN_STATUSES.join(', ')}`,
    }));
  });
});
