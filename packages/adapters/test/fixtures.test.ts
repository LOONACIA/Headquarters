import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));

function jsonlFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? jsonlFiles(path.join(dir, e.name)) : e.name.endsWith('.jsonl') ? [path.join(dir, e.name)] : [],
  );
}

describe('녹화 픽스처', () => {
  it('rollout 픽스처에는 계정 ID가 없다', () => {
    for (const f of jsonlFiles(path.join(fixtures, 'codex', 'rollout'))) {
      expect(readFileSync(f, 'utf8')).not.toMatch(/creator_(user|account)_id|base_instructions/);
    }
  });
});
