// 앱 서비스 (Node): 엔진·어댑터를 메서드 호출(HqService.call)과 알림(push)으로 내놓는다.
// 화면은 이 프로세스 안에서 HqService를 바로 만들거나, server.js를 띄워 JSON 줄로 주고받는다.
export { HqService, MAX_CONCURRENCY, type ServiceOptions } from './service.js';
export { Driver, type DriverOptions } from './driver.js';
export { UsageTracker } from './usage.js';
export { createFakeAgents } from './fake-agents.js';
export { diffArtifact } from './diff-artifact.js';
export * from './protocol/index.js';
