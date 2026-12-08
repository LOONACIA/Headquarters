// 오른쪽 의뢰 상세: 머리, 결재 패널(설계·최종·호출), 산출물 탭.
// 영역마다 panels/에 나눠 두고 여기서는 화면이 쓰는 것만 다시 내보낸다.
export { isTerminalStatus, statusBadge } from './panels/common.js';
export type { PanelCtx } from './panels/common.js';
export { goalTitle, drivingChip, detailHead } from './panels/head.js';
export { dropDelegationBox, gateKey, gatePanel } from './panels/gates.js';
export { updateTryOut } from './panels/tryout.js';
export { reportView } from './panels/report.js';
export { TABS, specTab, reportTab, diffTab, stagesTab } from './panels/tabs.js';
export type { TabId } from './panels/tabs.js';
