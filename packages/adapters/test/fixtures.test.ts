import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ADAPTER_IDS } from '@hq/adapters';

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));

function jsonlFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? jsonlFiles(path.join(dir, e.name)) : e.name.endsWith('.jsonl') ? [path.join(dir, e.name)] : [],
  );
}

describe('녹화 픽스처', () => {
  it('어댑터 ID 목록', () => {
    expect(ADAPTER_IDS).toEqual(['claude-code', 'codex', 'antigravity']);
  });

  it.each(['claude', 'codex', 'agy'])('%s 녹화가 있고 모든 줄이 JSON이다', (agent) => {
    const files = jsonlFiles(path.join(fixtures, agent));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const lines = readFileSync(f, 'utf8').split('\n').filter((l) => l.trim());
      expect(lines.length, f).toBeGreaterThan(0);
      for (const l of lines) expect(() => JSON.parse(l), `${f}: ${l.slice(0, 80)}`).not.toThrow();
    }
  });

  it('rollout 픽스처에는 계정 ID가 없다', () => {
    for (const f of jsonlFiles(path.join(fixtures, 'codex', 'rollout'))) {
      expect(readFileSync(f, 'utf8')).not.toMatch(/creator_(user|account)_id|base_instructions/);
    }
  });
});
