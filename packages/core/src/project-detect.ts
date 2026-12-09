// 거래처 등록: 저장소 파일만 보고 설치 명령·검사·개발 서버를 바로 추정한다 (에이전트를 부르지 않음, 0초, 2026-12-07 길드장 결정).
// 설정 제안(project-suggest.ts)과 같은 모양으로 돌려주어 화면이 똑같이 채운다. 더 정확히 하려면 설정 제안을 받는다.
// 규칙은 설정 제안과 같다: 명령은 cmd.exe에서 실행, 감시 모드로 끝나지 않는 검사는 빼고, 개발 서버는 흔하지 않은 포트에 고정한다.
// 데스크톱 앱 실행 명령은 채우지 않는다. 감정 때 앱이 실제 데이터 폴더를 쓰는지는 코드를 읽어야 알 수 있어서 설정 제안에 맡긴다 (설계 7.1절).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { CheckConfig, DevServerConfig } from './schemas.js';

/** 추정한 개발 서버의 포트 (설정 제안과 같은 흔하지 않은 포트) */
export const DETECT_DEV_PORT = 5199;

export interface ProjectDetection {
  setupCommand: string | null;
  /** 설치 명령을 그렇게 정한(또는 비운) 이유 */
  setupWhy: string;
  checks: (CheckConfig & { why: string })[];
  devServer: DevServerConfig | null;
  devServerWhy: string | null;
  /** 언제나 null (위 설명). 데스크톱 앱으로 보이면 desktop에 적는다 */
  desktopApp: null;
  /** 데스크톱 앱으로 보이면 무엇으로 보았는가 (예: "WPF (src/App/App.csproj)") */
  desktop: string | null;
  /** 무슨 저장소로 보았는가 (예: "Node (npm)", ".NET"). 알아보지 못하면 null */
  kind: string | null;
  /** 보고 정한 파일 */
  basis: string[];
  /** 길드장에게 알릴 점 */
  notes: string[];
}

type Found = Omit<ProjectDetection, 'desktopApp'> & { weight: number };

const SKIP_DIRS = new Set(['node_modules', '.git', 'bin', 'obj', '.vs', '.vscode', '.idea', 'dist', 'build', 'out', 'target', 'packages', '.headquarters', '.venv', 'venv', '__pycache__']);
const MAX_ENTRIES = 3_000;

function readText(file: string, max = 512 * 1024): string | null {
  try {
    if (statSync(file).size > max) return null;
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** 저장소 안의 파일을 얕게 찾는다 (깊이 depth까지, 상대 경로는 /로) */
function findFiles(repo: string, depth: number, match: (name: string) => boolean): string[] {
  const out: string[] = [];
  let seen = 0;
  const walk = (rel: string, d: number) => {
    let entries;
    try {
      entries = readdirSync(path.join(repo, rel), { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (++seen > MAX_ENTRIES) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (d < depth && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(r, d + 1);
      } else if (match(e.name)) out.push(r);
    }
  };
  walk('', 1);
  return out;
}

/** cmd.exe에 넘길 경로: 빈칸이 있으면 따옴표로 */
const arg = (p: string): string => (/\s/.test(p) ? `"${p}"` : p);
const short = (s: string, n = 70): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// ------------------------------------------------------------------ Node

type Pm = 'npm' | 'pnpm' | 'yarn' | 'yarn-berry' | 'bun';
const PM_NAME: Record<Pm, string> = { npm: 'npm', pnpm: 'pnpm', yarn: 'Yarn', 'yarn-berry': 'Yarn', bun: 'Bun' };
const LOCKS: [string, Pm][] = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
];

/** 검사로 쓸 스크립트: [검사 이름, 스크립트 이름 후보] (이 순서로 실행) */
const CHECK_SCRIPTS: [string, string[]][] = [
  ['typecheck', ['typecheck', 'type-check', 'check-types', 'types', 'tsc']],
  ['lint', ['lint']],
  ['test', ['test']],
  ['build', ['build']],
];

/** 감시 모드로 끝나지 않는 스크립트 (-w는 watching()이 따로 본다) */
const WATCHING = /(?:^|\s)--watch(?:All)?(?:=true)?(?=\s|$)|\b(?:vitest|jest)\s+watch\b|\bnodemon\b|\bchokidar\b/;

/**
 * 감시 모드로 끝나지 않는 스크립트인지.
 * -w는 tsc·rollup·webpack 같은 도구에는 감시지만 npm에는 --workspace <이름>, pnpm에는 --workspace-root라,
 * 명령(&&, ||, ;, |)마다 누구의 -w인지 본다. npm·pnpm으로 시작하는 명령에서 exec·dlx나 -- 앞에 있으면 npm·pnpm의 것이다.
 */
function watching(body: string): boolean {
  if (WATCHING.test(body)) return true;
  return body.split(/&&|\|\||[;|]/).some((part) => {
    const words = part.trim().split(/\s+/);
    let i = 0;
    while (i < words.length && (/^\w+=/.test(words[i] as string) || words[i] === 'cross-env')) i++;
    const own = /^p?npm$/.test(words[i] ?? '');
    return words.some((w, at) => {
      if (w !== '-w' || at < i) return false;
      if (!own) return true;
      return words.slice(i + 1, at).some((b) => b === '--' || b === 'exec' || b === 'dlx');
    });
  });
}
/** 검사로 돌리기엔 무거운 꾸리기(설치 파일 만들기) */
const PACKAGING = /\belectron-builder\b|\belectron-forge\s+(?:make|package|publish)\b|\btauri\s+build\b|\bpkg\s/;

interface DevKind {
  name: string;
  /** 포트를 정하는 인자 (스크립트 뒤에 붙인다) */
  args: string;
}

/** 개발 서버 스크립트에서 무슨 도구인지 */
function devKind(script: string): DevKind | null {
  const p = String(DETECT_DEV_PORT);
  if (/\belectron\b|electron-vite/.test(script)) return null;
  if (/\bvite\b(?!\s+(?:build|preview|optimize)\b)/.test(script)) return { name: 'Vite', args: `--port ${p} --strictPort` };
  if (/\bnext\s+dev\b/.test(script)) return { name: 'Next.js', args: `--port ${p}` };
  if (/\bastro(?:\s+dev)?\s*$|\bastro\s+dev\b/.test(script)) return { name: 'Astro', args: `--port ${p}` };
  if (/\bnuxi?\s+dev\b/.test(script)) return { name: 'Nuxt', args: `--port ${p}` };
  if (/\bng\s+serve\b/.test(script)) return { name: 'Angular', args: `--port ${p}` };
  if (/\bwebpack\s+serve\b|\bwebpack-dev-server\b/.test(script)) return { name: 'webpack', args: `--port ${p}` };
  if (/\bgatsby\s+develop\b/.test(script)) return { name: 'Gatsby', args: `--port ${p}` };
  if (/\bparcel\b(?!\s+build\b)/.test(script)) return { name: 'Parcel', args: `--port ${p}` };
  return null;
}

/** 스크립트에 이미 적힌 포트 */
function portIn(script: string): number | null {
  const m = /(?:--port[=\s]+|(?:^|\s)-p\s+)(\d{2,5})\b/.exec(script);
  return m ? Number(m[1]) : null;
}

function nodeProject(repo: string): Found | null {
  const text = readText(path.join(repo, 'package.json'));
  if (text === null) return null;
  const has = (f: string) => existsSync(path.join(repo, f));
  const base: Found = { setupCommand: null, setupWhy: '', checks: [], devServer: null, devServerWhy: null, desktop: null, kind: 'Node', basis: ['package.json'], notes: [], weight: 1 };
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { ...base, notes: ['package.json을 읽지 못했습니다 (JSON 형식 오류).'] };
  }
  const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const scripts = Object.fromEntries(Object.entries(obj(pkg.scripts)).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].trim() !== ''));
  const deps = { ...obj(pkg.dependencies), ...obj(pkg.devDependencies), ...obj(pkg.optionalDependencies) };
  const hasDep = (n: string) => n in deps;

  // 패키지 관리자: packageManager 칸, 없으면 잠금 파일
  const lock = LOCKS.find(([f]) => has(f));
  const declared = /^(npm|pnpm|yarn|bun)@(\d+)/.exec(typeof pkg.packageManager === 'string' ? pkg.packageManager : '');
  let pm: Pm = 'npm';
  if (declared) pm = declared[1] === 'yarn' ? (Number(declared[2]) >= 2 ? 'yarn-berry' : 'yarn') : (declared[1] as Pm);
  else if (lock) pm = lock[1] === 'yarn' && has('.yarnrc.yml') ? 'yarn-berry' : lock[1];
  const ownLock = LOCKS.find(([f, p]) => (p === pm || (p === 'yarn' && pm === 'yarn-berry')) && has(f))?.[0] ?? null;
  const basis = ['package.json', ...(ownLock ? [ownLock] : [])];
  const kindName = `Node (${PM_NAME[pm]})`;

  // 설치
  let setupCommand: string | null = null;
  let setupWhy: string;
  const anyDeps = Object.keys(deps).length > 0 || pkg.workspaces !== undefined;
  if (!anyDeps) setupWhy = 'package.json에 의존성이 없어 설치할 것이 없습니다';
  else {
    const frozen: Record<Pm, string> = { npm: 'npm ci', pnpm: 'pnpm install --frozen-lockfile', yarn: 'yarn install --frozen-lockfile', 'yarn-berry': 'yarn install --immutable', bun: 'bun install --frozen-lockfile' };
    const loose: Record<Pm, string> = { npm: 'npm install', pnpm: 'pnpm install', yarn: 'yarn install', 'yarn-berry': 'yarn install', bun: 'bun install' };
    setupCommand = ownLock ? frozen[pm] : loose[pm];
    setupWhy = ownLock ? `${ownLock}에 적힌 판 그대로 설치` : '잠금 파일이 없어 기본 설치 명령';
  }

  const run = (script: string, extra = ''): string => {
    const head = pm === 'npm' ? (script === 'test' ? 'npm test' : `npm run ${script}`) : pm === 'pnpm' ? `pnpm run ${script}` : pm === 'bun' ? `bun run ${script}` : `yarn run ${script}`;
    if (!extra) return head;
    // npm만 스크립트에 넘길 인자 앞에 --가 필요하다 (pnpm·yarn·bun은 그대로 넘기고, --를 주면 그것까지 넘길 수 있다)
    return pm === 'npm' ? `${head} -- ${extra}` : `${head} ${extra}`;
  };

  // 데스크톱 앱 (Electron, Tauri)
  const desktop = hasDep('electron') ? 'Electron' : hasDep('@tauri-apps/cli') || hasDep('@tauri-apps/api') ? 'Tauri' : null;

  // 검사
  const notes: string[] = [];
  const checks: Found['checks'] = [];
  for (const [name, keys] of CHECK_SCRIPTS) {
    const key = keys.find((k) => scripts[k] !== undefined);
    if (!key) continue;
    const body = scripts[key] as string;
    if (name === 'test' && /no test specified/.test(body)) continue;
    if (watching(body)) {
      notes.push(`"${key}" 스크립트는 감시 모드로 끝나지 않아 검사에서 뺐습니다: ${short(body)}`);
      continue;
    }
    if (name === 'build' && PACKAGING.test(body)) {
      notes.push(`"${key}" 스크립트는 설치 파일을 만드는 무거운 작업이라 검사에서 뺐습니다: ${short(body)}`);
      continue;
    }
    // create-react-app의 test는 터미널이 아니어도 감시 모드로 들어간다
    const extra = name === 'test' && /\breact-scripts\s+test\b/.test(body) && !/--watchAll=false/.test(body) ? '--watchAll=false' : '';
    checks.push({ name, command: run(key, extra), why: `package.json의 "${key}" 스크립트: ${short(body)}` });
  }
  // 타입 검사 스크립트가 없어도 TypeScript 설정이 있으면 tsc로 (빌드가 이미 tsc를 돌리면 넣지 않음)
  if (!checks.some((c) => c.name === 'typecheck') && hasDep('typescript') && !Object.values(scripts).some((s) => /\btsc\b/.test(s))) {
    const tsconfig = readText(path.join(repo, 'tsconfig.json'));
    if (tsconfig !== null && !/"references"\s*:/.test(tsconfig)) {
      const tsc: Record<Pm, string> = { npm: 'npx tsc --noEmit', pnpm: 'pnpm exec tsc --noEmit', yarn: 'yarn tsc --noEmit', 'yarn-berry': 'yarn tsc --noEmit', bun: 'bunx tsc --noEmit' };
      checks.unshift({ name: 'typecheck', command: tsc[pm], why: 'tsconfig.json이 있어 TypeScript 타입 검사' });
      basis.push('tsconfig.json');
    }
  }

  // 개발 서버 (웹 앱일 때만)
  let devServer: DevServerConfig | null = null;
  let devServerWhy: string | null = null;
  if (!desktop) {
    for (const key of ['dev', 'start', 'serve']) {
      const body = scripts[key];
      if (!body) continue;
      const kind = devKind(body);
      if (!kind) {
        if (key === 'dev') notes.push(`"dev" 스크립트의 포트를 정하는 방법을 몰라 개발 서버를 비워 두었습니다: ${short(body)}`);
        continue;
      }
      const fixed = portIn(body);
      // 스크립트에 이미 포트가 있으면 그 포트를 쓴다 (같은 인자를 두 번 주지 않게)
      devServer = { command: fixed ? run(key) : run(key, kind.args), url: `http://localhost:${fixed ?? DETECT_DEV_PORT}/` };
      devServerWhy = `package.json의 "${key}" 스크립트(${kind.name})${fixed ? '에 적힌 포트' : `를 포트 ${DETECT_DEV_PORT}에 고정`}`;
      break;
    }
    if (!devServer && /\breact-scripts\s+start\b/.test(scripts.start ?? '')) notes.push('create-react-app 개발 서버는 포트를 환경 변수로 정해야 해서 비워 두었습니다. 설정 제안을 받아 보세요.');
  }

  return {
    setupCommand,
    setupWhy,
    checks,
    devServer,
    devServerWhy,
    desktop,
    kind: desktop ? `${kindName} · ${desktop}` : kindName,
    basis,
    notes,
    weight: 1 + checks.length + (devServer ? 2 : 0),
  };
}

// ------------------------------------------------------------------ .NET

function dotnetProject(repo: string): Found | null {
  const files = findFiles(repo, 3, (n) => /\.(slnx?|csproj|fsproj|vbproj)$/i.test(n));
  if (!files.length) return null;
  const slns = files.filter((f) => /\.slnx?$/i.test(f));
  const projs = files.filter((f) => !/\.slnx?$/i.test(f));
  const atRoot = files.filter((f) => !f.includes('/'));
  const base: Found = { setupCommand: null, setupWhy: '', checks: [], devServer: null, devServerWhy: null, desktop: null, kind: '.NET', basis: [], notes: [], weight: 1 };
  // 대상: 맨 위에 솔루션(또는 프로젝트)이 하나뿐이면 dotnet이 스스로 찾는다
  let target: string | null = null;
  if (atRoot.length === 1) target = '';
  else if (atRoot.length === 0 && slns.length === 1) target = slns[0] as string;
  else if (atRoot.length === 0 && slns.length === 0 && projs.length === 1) target = projs[0] as string;
  const proj = projs.slice(0, 40).map((f) => ({ f, text: readText(path.join(repo, f)) ?? '' }));
  const tests = proj.filter((p) => /Microsoft\.NET\.Test\.Sdk|MSTest\.Sdk|<IsTestProject>\s*true/i.test(p.text));
  const ui = proj
    .map((p) => {
      const kind = /<UseWPF>\s*true/i.test(p.text) ? 'WPF' : /<UseWinUI>\s*true/i.test(p.text) ? 'WinUI' : /<UseWindowsForms>\s*true/i.test(p.text) ? 'WinForms' : /Avalonia/.test(p.text) ? 'Avalonia' : /<OutputType>\s*WinExe/i.test(p.text) ? '창 앱' : null;
      return kind ? `${kind} (${p.f})` : null;
    })
    .find((x) => x !== null);
  if (target === null) {
    return { ...base, basis: files.slice(0, 3), desktop: ui ?? null, notes: [`솔루션이나 프로젝트 파일이 여럿이라(${files.slice(0, 3).join(', ')}${files.length > 3 ? ' …' : ''}) 무엇을 빌드할지 정하지 못했습니다. 설정 제안을 받거나 직접 적으세요.`] };
  }
  const t = target ? ` ${arg(target)}` : '';
  const shown = target || (atRoot[0] as string);
  const isSolution = /\.slnx?$/i.test(shown);
  const checks: Found['checks'] = [{ name: 'build', command: `dotnet build${t}`, why: `${shown} 빌드` }];
  const notes: string[] = [];
  if (tests.length && isSolution) checks.push({ name: 'test', command: `dotnet test${t} --no-build`, why: `테스트 프로젝트 ${tests.length}개 (${tests[0]?.f}${tests.length > 1 ? ' …' : ''}). 바로 앞 build 검사의 결과로 실행` });
  else if (tests.length) notes.push(`테스트 프로젝트(${tests[0]?.f})가 있지만 솔루션 파일이 없어 테스트 검사를 넣지 않았습니다.`);
  return {
    setupCommand: `dotnet restore${t}`,
    setupWhy: `${shown}의 NuGet 패키지 받기`,
    checks,
    devServer: null,
    devServerWhy: null,
    desktop: ui ?? null,
    kind: '.NET',
    basis: [shown, ...tests.slice(0, 1).map((p) => p.f)],
    notes,
    weight: 1 + checks.length,
  };
}

// ------------------------------------------------------------------ Rust, Go, Python

function rustProject(repo: string): Found | null {
  if (readText(path.join(repo, 'Cargo.toml')) === null) return null;
  return {
    setupCommand: 'cargo fetch',
    setupWhy: 'Cargo.toml의 의존성 받기',
    checks: [
      { name: 'build', command: 'cargo build', why: 'Cargo.toml 빌드' },
      { name: 'test', command: 'cargo test', why: 'cargo 테스트' },
    ],
    devServer: null,
    devServerWhy: null,
    desktop: null,
    kind: 'Rust',
    basis: ['Cargo.toml'],
    notes: [],
    weight: 3,
  };
}

function goProject(repo: string): Found | null {
  if (readText(path.join(repo, 'go.mod')) === null) return null;
  return {
    setupCommand: 'go mod download',
    setupWhy: 'go.mod의 모듈 받기',
    checks: [
      { name: 'build', command: 'go build ./...', why: '모든 패키지 빌드' },
      { name: 'test', command: 'go test ./...', why: '모든 패키지 테스트' },
    ],
    devServer: null,
    devServerWhy: null,
    desktop: null,
    kind: 'Go',
    basis: ['go.mod'],
    notes: [],
    weight: 3,
  };
}

function pythonProject(repo: string): Found | null {
  const read = (f: string) => readText(path.join(repo, f));
  const markers = ['pyproject.toml', 'requirements.txt', 'setup.py', 'setup.cfg'].filter((f) => read(f) !== null);
  if (!markers.length) return null;
  const tool = read('uv.lock') !== null ? 'uv' : read('poetry.lock') !== null ? 'poetry' : null;
  const prefix = tool === 'uv' ? 'uv run ' : tool === 'poetry' ? 'poetry run ' : '';
  const notes: string[] = [];
  const all = markers.map(read).join('\n') + (read('requirements-dev.txt') ?? '');
  const checks: Found['checks'] = [];
  if (/\bpytest\b/.test(all) || read('pytest.ini') !== null || read('conftest.py') !== null) checks.push({ name: 'test', command: `${prefix}${prefix ? 'pytest' : 'python -m pytest'}`, why: 'pytest를 쓰는 저장소' });
  else if (findFiles(repo, 2, (n) => /^test.*\.py$/.test(n)).some((f) => f.startsWith('tests/'))) checks.push({ name: 'test', command: `${prefix}python -m unittest discover -s tests`, why: 'tests 폴더의 unittest' });
  if (!tool) notes.push('가상 환경을 어떻게 만드는지(uv, poetry 등) 알 수 없어 설치 명령을 비워 두었습니다.');
  return {
    setupCommand: tool === 'uv' ? 'uv sync' : tool === 'poetry' ? 'poetry install' : null,
    setupWhy: tool ? `${tool === 'uv' ? 'uv.lock' : 'poetry.lock'}에 맞춰 가상 환경 만들기` : '설치 방법을 알 수 없음',
    checks,
    devServer: null,
    devServerWhy: null,
    desktop: null,
    kind: tool ? `Python (${tool})` : 'Python',
    basis: [...markers.slice(0, 1), ...(tool ? [tool === 'uv' ? 'uv.lock' : 'poetry.lock'] : [])],
    notes,
    weight: 1 + checks.length + (tool ? 1 : 0),
  };
}

/** 저장소 파일만 보고 설정을 추정한다. 알아보지 못하면 비어 있는 결과 (kind: null) */
export function detectProjectConfig(repo: string): ProjectDetection {
  const found = [nodeProject, dotnetProject, rustProject, goProject, pythonProject].map((f) => f(repo)).filter((x): x is Found => x !== null);
  if (!found.length) {
    return { setupCommand: null, setupWhy: '', checks: [], devServer: null, devServerWhy: null, desktopApp: null, desktop: null, kind: null, basis: [], notes: ['알아볼 수 있는 빌드 파일(package.json, .sln, Cargo.toml 등)이 없습니다. 설정 제안을 받거나 직접 적으세요.'] };
  }
  // 여럿이면 할 일이 가장 많이 보이는 것 하나로 (먼저 찾은 것이 같으면 앞)
  const best = found.reduce((a, b) => (b.weight > a.weight ? b : a));
  const others = found.filter((f) => f !== best).map((f) => f.kind);
  const { weight: _w, ...rest } = best;
  return {
    ...rest,
    desktopApp: null,
    notes: [
      ...(rest.desktop ? [`데스크톱 앱(${rest.desktop})으로 보입니다. 앱 실행 명령은 앱이 데이터를 어디에 쓰는지 확인해야 해서 비워 두었습니다. 설정 제안을 받으세요.`] : []),
      ...rest.notes,
      ...(others.length ? [`${others.join(', ')}도 보이지만 ${rest.kind} 기준으로만 정했습니다.`] : []),
    ],
  };
}
