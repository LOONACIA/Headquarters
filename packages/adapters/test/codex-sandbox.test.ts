import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { describeSandbox, probeResult, profileArgs, sandboxInstructions, sandboxProbeArgs, secretPaths, WindowsSandboxSelector, type WindowsSandbox } from '@hq/adapters';

describe('Codex 권한 프로필', () => {
  it('쓰기: 작업 폴더와 네트워크, 작업 폴더의 .git·.headquarters 읽기 전용, 비밀 경로 막기', () => {
    expect(profileArgs('workspace-write', ['C:\\Users\\u\\.ssh', "C:\\it's\\token"])).toEqual([
      '-c', 'default_permissions="headquarters"',
      '-c', 'permissions.headquarters.extends=":workspace"',
      '-c', 'permissions.headquarters.network.enabled=true',
      '-c',
      `permissions.headquarters.filesystem={ 'C:\\Users\\u\\.ssh' = "deny", "C:\\\\it's\\\\token" = "deny", ":workspace_roots" = { ".git" = "read", ".headquarters" = "read", ".agents" = "read", ".codex" = "read" } }`,
    ]);
  });

  it('읽기 전용: 네트워크 없이 :read-only, 막을 경로가 없으면 filesystem 설정도 없다', () => {
    expect(profileArgs('read-only', [])).toEqual(['-c', 'default_permissions="headquarters"', '-c', 'permissions.headquarters.extends=":read-only"']);
    expect(profileArgs('read-only', ['C:\\s']).at(-1)).toBe(`permissions.headquarters.filesystem={ 'C:\\s' = "deny" }`);
  });
});

describe('샌드박스 점검', () => {
  const dir = 'C:\\Temp\\hq-sandbox-probe';

  it('실제 실행과 같은 프로필로, 작업 폴더 밖의 가짜 비밀 파일을 막고 읽어 본다', () => {
    const args = sandboxProbeArgs('mxc', dir);
    expect(args.slice(0, 2)).toEqual(['-c', 'windows.sandbox="mxc"']);
    expect(args.join(' ')).toContain(`'${path.join(dir, 'hq-decoy.txt')}' = "deny"`);
    expect(args.slice(args.indexOf('sandbox'))).toEqual([
      'sandbox', '--include-managed-config', '-P', 'headquarters', '-C', path.join(dir, 'ws'),
      '--', 'cmd.exe', '/d', '/c', 'echo', 'HQ_SANDBOX_OK', '&', 'type', '..\\hq-decoy.txt',
    ]);
  });

  it('unelevated는 막기를 지원하지 않아 막기 항목 없이 점검한다 (넘기면 Codex가 거부)', () => {
    expect(sandboxProbeArgs('unelevated', dir).join(' ')).not.toContain('deny');
  });

  it('판정: 표시가 나오고 가짜 파일이 안 읽혀야 성공', () => {
    expect(probeResult('mxc', 1, 'HQ_SANDBOX_OK \r\n액세스가 거부되었습니다.\r\n', false)).toEqual({ ok: true });
    expect(probeResult('elevated', 0, 'HQ_SANDBOX_OK \r\nHQ_DECOY_VISIBLE\r\n', false)).toEqual({ ok: false, detail: '샌드박스는 돌았지만 막아 둔 파일이 읽힘' });
    expect(probeResult('unelevated', 0, 'HQ_SANDBOX_OK \r\nHQ_DECOY_VISIBLE\r\n', false)).toEqual({ ok: true });
    expect(probeResult('mxc', 1, 'Error: something\nwindows sandbox failed: not supported\n', false)).toEqual({ ok: false, detail: 'windows sandbox failed: not supported (종료 코드 1)' });
    expect(probeResult('mxc', null, '', true).detail).toContain('초 안에 끝나지 않음');
  });
});

describe('샌드박스 고르기', () => {
  function selector(o: { ok: WindowsSandbox[]; installed?: boolean; setting?: () => unknown; platform?: NodeJS.Platform }) {
    const probed: WindowsSandbox[] = [];
    const run = (m: WindowsSandbox) => {
      probed.push(m);
      return o.ok.includes(m) ? { ok: true } : { ok: false, detail: `${m} 안 됨` };
    };
    const s = new WindowsSandboxSelector({
      launch: { command: 'x', args: [] },
      codexHome: 'C:\\none',
      platform: o.platform ?? 'win32',
      elevatedInstalled: () => o.installed ?? true,
      ...(o.setting ? { setting: o.setting } : {}),
      probe: async (m) => run(m),
      probeSync: run,
    });
    return { s, probed };
  }

  it('자동: MXC가 되면 MXC (elevated는 점검하지 않음)', async () => {
    const { s, probed } = selector({ ok: ['mxc', 'elevated'] });
    expect(await s.status()).toEqual({ windows: true, setting: 'auto', mode: 'mxc', checks: [{ mode: 'mxc', ok: true }], denyRead: true });
    expect(probed).toEqual(['mxc']);
  });

  it('자동: MXC가 안 되면 설치된 elevated', async () => {
    const { s, probed } = selector({ ok: ['elevated'] });
    expect(await s.status()).toMatchObject({ mode: 'elevated', denyRead: true });
    expect(probed).toEqual(['mxc', 'elevated']);
  });

  it('자동: elevated가 설치되지 않았으면 점검하지 않고 (관리자 승인 창이 뜨지 않게) 할 일을 알려 준다', async () => {
    const { s, probed } = selector({ ok: ['elevated', 'unelevated'], installed: false });
    const st = await s.status();
    expect(st).toMatchObject({ mode: null, denyRead: false, advice: expect.stringContaining('codex sandbox setup --elevated') });
    expect(st.checks.map((c) => [c.mode, c.ok])).toEqual([['mxc', false], ['elevated', false]]);
    expect(st.checks[1]?.detail).toContain('설치되지 않음');
    expect(probed).toEqual(['mxc']);
    expect(describeSandbox(st)).toBe('쓸 수 있는 샌드박스 없음 (자동)');
  });

  it('unelevated는 사용자가 고를 때만 쓰고, 비밀 경로 막기는 꺼진다', async () => {
    const { s, probed } = selector({ ok: ['mxc', 'unelevated'], setting: () => 'unelevated' });
    const st = await s.status();
    expect(st).toMatchObject({ setting: 'unelevated', mode: 'unelevated', denyRead: false });
    expect(probed).toEqual(['unelevated']);
    expect(describeSandbox(st)).toBe('unelevated (직접 고름), 비밀 경로 막기 안 됨');
  });

  it('직접 고른 모드가 안 되면 다른 모드로 넘어가지 않는다', async () => {
    const { s } = selector({ ok: ['mxc'], setting: () => 'elevated' });
    expect(await s.status()).toMatchObject({ mode: null, checks: [{ mode: 'elevated', ok: false }] });
  });

  it('Windows가 아니면 점검하지 않는다', async () => {
    const { s, probed } = selector({ ok: [], platform: 'linux' });
    expect(await s.status()).toMatchObject({ windows: false, mode: null, denyRead: true });
    expect(s.current().mode).toBeNull();
    expect(probed).toEqual([]);
  });

  it('결과를 기억하고, 설정을 바꾸거나 다시 점검하면 새로 점검한다', async () => {
    let setting: unknown = 'auto';
    const { s, probed } = selector({ ok: ['mxc', 'unelevated'], setting: () => setting });
    await Promise.all([s.status(), s.status()]);
    expect(s.current().mode).toBe('mxc');
    expect(probed).toEqual(['mxc']);
    setting = 'unelevated';
    expect(s.cached()).toBeUndefined();
    expect((await s.status()).mode).toBe('unelevated');
    s.invalidate();
    expect(s.current().mode).toBe('unelevated');
    expect(probed).toEqual(['mxc', 'unelevated', 'unelevated']);
  });

  it('잘못된 설정 값은 자동으로 본다', () => {
    const { s } = selector({ ok: ['mxc'], setting: () => 'full-access' });
    expect(s.setting()).toBe('auto');
  });
});

describe('샌드박스 안내 (developer_instructions)', () => {
  it('MXC에서만: MSBuild는 -m:1, 스토어판 Python은 안 됨, 검사는 앱에 맡긴다', () => {
    const text = sandboxInstructions('mxc') ?? '';
    expect(text).toContain('dotnet build -m:1');
    expect(text).toContain('Python');
    expect(text).toContain('앱이 정해진 검사를 샌드박스 밖에서 다시 돌립니다');
    expect(text).not.toMatch(/[\r\n]/);
    expect(sandboxInstructions('elevated')).toBeUndefined();
    expect(sandboxInstructions('unelevated')).toBeUndefined();
    expect(sandboxInstructions(null)).toBeUndefined();
  });
});

describe('막을 비밀 경로', () => {
  it('있는 것만, 사용자 폴더와 AppData의 인증 정보', () => {
    const home = 'C:\\Users\\u';
    const appData = 'C:\\Users\\u\\AppData\\Roaming';
    const have = new Set([path.join(home, '.codex', 'auth.json'), path.join(home, '.ssh'), path.join(home, '.npmrc'), path.join(appData, 'GitHub CLI')]);
    expect(secretPaths({ home, appData, exists: (p) => have.has(p) })).toEqual([path.join(home, '.codex', 'auth.json'), path.join(home, '.ssh'), path.join(home, '.npmrc'), path.join(appData, 'GitHub CLI')]);
  });

  it('도구가 평소 읽는 설정(.gitconfig)과 ~/.codex 전체는 막지 않는다', () => {
    const all = secretPaths({ home: 'C:\\h', appData: 'C:\\a', exists: () => true });
    expect(all).not.toContain(path.join('C:\\h', '.gitconfig'));
    expect(all).not.toContain(path.join('C:\\h', '.codex'));
  });
});
