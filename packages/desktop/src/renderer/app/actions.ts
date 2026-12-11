// 여러 칸에서 부르는 일: 거래처 설정 열기, 새 의뢰·거래처 뒤처리, 스킬 확인, 패널에 넘기는 ctx
import type { Project } from '@hq/core';
import { nextWaiting } from '@hq/service/protocol';
import { api } from '../api.js';
import { openAgentsCheck, openEditProject, openNewRun, SKILL_TARGET_TEXT } from '../dialogs.js';
import { errorText } from '../dom.js';
import type { PanelCtx } from '../panels.js';
import { loadProjects, loadRuns, renderFilter } from './board.js';
import { pickedRoles } from './log.js';
import { hall, view } from './scene-view.js';
import { scheduleDetail, select } from './selection.js';
import { state } from './state.js';
import { toast } from './toast.js';
import { goNext } from './waiting.js';

/** 고른 거래처(목록에서 하나를 골랐거나, 거래처가 하나뿐일 때)의 설정 고치기 */
/** 거래처 설정 창: projectId가 없으면 위 목록에서 고른 거래처 */
export async function editProject(projectId?: string): Promise<void> {
  // 앱을 연 뒤 CLI(hq project edit)로 고친 설정을 덮어쓰지 않게, 열 때마다 백엔드에서 다시 읽는다
  try {
    await loadProjects();
  } catch (e) {
    toast('error', errorText(e));
    return;
  }
  const p = state.projects.find((x) => x.id === (projectId ?? state.filter)) ?? (state.projects.length === 1 ? state.projects[0] : undefined);
  if (!p) {
    toast('warn', state.projects.length ? '위 목록에서 거래처를 하나 고르세요' : '먼저 거래처(대상 저장소)를 등록하세요');
    return;
  }
  openEditProject(
    p,
    (updated) => {
      state.projects = state.projects.map((x) => (x.id === updated.id ? updated : x));
      renderFilter();
    },
    toast,
    (id) => void afterRemoveProject(id),
  );
}

/** 거래처를 지운 뒤: 그 거래처를 고르고 있었으면 모든 거래처로, 보던 의뢰가 그 거래처 것이면 닫는다 */
export async function afterRemoveProject(id: string): Promise<void> {
  if (state.filter === id) {
    state.filter = '';
    localStorage.setItem('hq.filter', '');
  }
  if (state.detail?.run.projectId === id) await select(null);
  await loadProjects();
  await loadRuns();
}

/** 설치한 스킬이 이전 것이면(앱의 스킬 글이나 hq 경로가 바뀜) 앱을 열 때 알리고 버튼으로 그곳들을 업데이트 */
export function checkSkill(): void {
  api.call('skill.status', {}).then(
    (list) => {
      const old = list.filter((s) => s.state === 'outdated');
      if (!old.length) return;
      const names = old.map((s) => SKILL_TARGET_TEXT[s.target]).join(', ');
      toast('warn', `스킬 "hq"가 이전 것입니다 (${names}). 새 세션이 바뀐 사용법을 쓰려면 업데이트하세요.`, {
        label: '업데이트',
        id: 'skill-update',
        run: () =>
          void old
            .reduce<Promise<unknown>>((p, s) => p.then(() => api.call('skill.install', { target: s.target })), Promise.resolve())
            .then(
              () => toast('info', `스킬 "hq"를 업데이트했습니다 (${names}). 새 세션부터 씁니다`),
              (e: unknown) => toast('error', `스킬 업데이트 실패: ${errorText(e)}`),
            ),
      });
    },
    () => {}, // 빌드 전 등: 길드 설정에서 다시 볼 수 있음
  );
}

/** 다시 붙일 때 그 의뢰에 붙였던 참고 자료: 그 의뢰의 첨부 폴더에서 다시 복사한다 (결정 65) */
function repostAttachments(runId: string): string[] {
  const a = state.detail?.run.id === runId ? state.detail.attachments : null;
  return a ? a.entries.map((e) => `${a.dir}\\${e.name}`) : [];
}

export const ctx: PanelCtx = {
  toast,
  refresh: () => scheduleDetail(0),
  select: (runId) => void select(runId),
  // 그 의뢰가 접수할 때 거래처 설정과 다르게 고른 역할도 (접수 이벤트에 남음). 고르지 않은 역할은 지금 거래처 설정대로
  repost: (run) =>
    openNewRun(state.projects, run.projectId, (r) => void afterCreate(r), toast, {
      goal: run.goal,
      roles: pickedRoles(run.id === state.detail?.run.id ? state.logEvents : []),
      // 붙였던 참고 자료는 그 의뢰의 첨부 폴더에서 다시 복사한다
      attachments: repostAttachments(run.id),
      busy: () => hall.busy(),
    }),
  openAgents: () => void openAgentsCheck(toast),
  editProject: (projectId) => void editProject(projectId),
  decided: (runId) => {
    // 받은 편지함처럼: 결재를 하나 끝내면 오래 기다린 다음 결재를 연다 (토스트를 읽을 틈을 두고)
    window.setTimeout(() => {
      const next = nextWaiting(state.waiting, runId);
      if (!next || state.selected !== runId) return;
      const rest = state.waiting.filter((w) => w.runId !== runId).length;
      toast('info', `다음 결재로 넘어왔습니다 (남은 결재 ${rest}건). 방금 의뢰는 게시판에서 다시 열 수 있습니다`);
      void goNext();
    }, 700);
  },
};

export async function afterCreate(run: { id: string; goal: string }): Promise<void> {
  // 의뢰인이 정문으로 들어와 창구에 의뢰를 낸다 (본부 화면의 연출)
  view.visit(run.goal);
  await loadRuns();
  await select(run.id);
}

export async function afterAddProject(p: Project): Promise<void> {
  await loadProjects();
  state.filter = p.id;
  localStorage.setItem('hq.filter', p.id);
  renderFilter();
  await loadRuns();
}
