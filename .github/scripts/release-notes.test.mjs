import assert from 'node:assert/strict';
import {
  buildBody,
  parseEntry,
  translateTitles,
} from './render-release-notes.mjs';
import { parseOldBody } from './backfill-release-notes.mjs';

const sha = '423b030deadbeefdeadbeefdeadbeefdeadbeefdead';
const entries = [
  parseEntry({ sha, title: 'fix(portal): match vanilla nether portal creation and linking (#5407)' }),
  parseEntry({ sha: 'f12cc9d1111111111111111111111111111111111', title: 'feat(scheduler): separate simulation and background work (#5105)' }),
];

const translated = new Map([
  [entries[0].core, '修复（传送门）：与原版下界传送门的创建和连接相匹配'],
  [entries[1].core, '功能（调度器）：将模拟与后台工作分离'],
]);
const body = buildBody({
  head: '99a2b0ec0a8d79cdde53285101151a2e9cc0d5f',
  entries,
  buildTime: '2026-12-30 07:15',
  utcDate: '20261229',
  translations: translated,
});

// 原文 + 翻译两段
assert.match(body, /### 更新内容（英文原文）/);
assert.match(body, /### 中文翻译（机器翻译，仅供参考）/);
assert.match(body, /修复（传送门）/);
// PR 与 commit 都是可点击链接（原文里不能再残留一个裸的 (#5407)）
assert.match(
  body,
  /fix\(portal\): match vanilla nether portal creation and linking \(\[#5407\]\(https:\/\/github\.com\/Pumpkin-MC\/Pumpkin\/pull\/5407\)\)/,
);
assert.doesNotMatch(body, /#5407\) \(\[#5407\]/);
assert.match(
  body,
  new RegExp(`\\(\\[423b030\\]\\(https://github\\.com/Pumpkin-MC/Pumpkin/commit/${sha}\\)\\)`),
);
// 头部提交也链接到上游 commit
assert.match(body, /上游提交：\[99a2b0e/);
// 下载列表保留
assert.match(body, /pumpkin-linux-loongarch64-20261229/);

// 翻译全挂时仍生成英文原文，并给提示
const fallback = buildBody({
  head: 'abc',
  entries,
  buildTime: 'x',
  utcDate: '20261229',
  translations: new Map(),
});
assert.match(fallback, /翻译服务暂不可用/);
assert.match(fallback, /fix\(portal\)/);
assert.match(fallback, /\(\[#5407\]/);

// 连续失败三次后停止调用翻译接口（不把一个 Release 卡死）
let calls = 0;
const none = await translateTitles(
  Array.from({ length: 10 }, (_, i) => ({ core: `commit ${i}` })),
  async () => {
    calls++;
    return null;
  },
);
assert.equal(none.size, 0);
assert.equal(calls, 3);

// 回填解析旧版本 body
const oldBody = [
  '自动构建，上游提交：99a2b0ec0a8d79cdde53285101151a2e9cc0d5f',
  '构建时间：2026-12-30 07:15 UTC+8',
  '',
  '----------------------------------------',
  '- fix(portal): match vanilla nether portal creation and linking (#5407) (423b030)',
  '- feat(scheduler): add region scheduling and ownership (#5106) (9afcc69)',
  '----------------------------------------',
  '下载链接（在 Release 附件中）：',
].join('\n');
const parsed = parseOldBody('Custom-20261229-2315', oldBody);
assert.equal(parsed.entries.length, 2);
assert.equal(parsed.entries[0].sha, '423b030');
assert.deepEqual(parsed.entries[0].prNumbers, ['5407']);
assert.equal(parsed.entries[0].core, 'fix(portal): match vanilla nether portal creation and linking');
assert.equal(parsed.utcDate, '20261229');

console.log('release-notes self-test OK');
