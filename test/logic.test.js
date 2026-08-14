const assert = require('assert');
const L = require('../logic.js');

// 评分:自动分与手动微调
const today = '2026-08-14';
const t1 = { impact: 4, executable: 5, deadline: '2026-08-16', priorityOverride: null };
assert.strictEqual(L.score(t1, today), Math.round(35*4/5 + 25*5/5 + 40*85/100)); // 81
assert.strictEqual(L.score({ impact: 1, executable: 1, deadline: null, priorityOverride: null }, today), Math.round(7+5+8)); // 20
assert.strictEqual(L.score({ impact: 1, executable: 1, deadline: '2026-08-01', priorityOverride: null }, today), Math.round(7+5+40)); // 52
assert.strictEqual(L.score({ impact: 1, executable: 1, deadline: null, priorityOverride: 66 }, today), 66);

// 紧迫度
assert.strictEqual(L.urgency('2026-08-10', today), 100); // 过期
assert.strictEqual(L.urgency('2026-08-14', today), 95);  // 今天
assert.strictEqual(L.urgency('2026-08-17', today), 85);  // 3天
assert.strictEqual(L.urgency(null, today), 20);

// 进度:按估算加权,子步骤完成度 todo=0 doing=50 done=100
const tk = { status: 'now', subtasks: [
  { name: 'a', estimateMinutes: 60, status: 'done' },
  { name: 'b', estimateMinutes: 120, status: 'doing' },
  { name: 'c', estimateMinutes: 20, status: 'todo' }
], progressOverride: null };
assert.strictEqual(L.progress(tk), Math.round((60*100 + 120*50 + 0) / 200)); // 60
assert.strictEqual(L.totalEstimate(tk), 200);
assert.strictEqual(L.progress({ status: 'done', subtasks: [], progressOverride: null }), 100);
assert.strictEqual(L.progress({ status: 'now', subtasks: [], progressOverride: 40 }), 40);

// 迁移:v1 → v2
const v1 = { directions: [
  { id: 'd1', name: '液滴', color: '#4f46e5', sections: [{ id: 's1', name: '自己做' }], topics: [
    { id: 't1', name: '审稿', status: 'now', priority: 'high', executable: 'high', impact: 'high', description: '正在审稿', notes: '第二轮', sectionId: 's1' },
    { id: 't2', name: '委托的事', status: 'delegate', priority: null, executable: null, impact: null, description: '', notes: '', sectionId: null },
    { id: 't3', name: '孵化中', status: 'incubate', priority: 'low', executable: 'low', impact: 'low', description: '', notes: '', sectionId: null }
  ] }
] };
const v2 = L.migrate(v1);
assert.strictEqual(v2.schemaVersion, 2);
assert.strictEqual(v2.projects.length, 1);
assert.strictEqual(v2.projects[0].name, '液滴');
assert.strictEqual(v2.projects[0].sections.length, 1);
assert.strictEqual(v2.projects[0].tasks.length, 3);
assert.strictEqual(v2.projects[0].tasks[0].status, 'now');
assert.strictEqual(v2.projects[0].tasks[0].impact, 4);
assert.strictEqual(v2.projects[0].tasks[0].executable, 4);
assert.ok(v2.projects[0].tasks[0].description.indexOf('正在审稿') >= 0);
assert.ok(v2.projects[0].tasks[0].description.indexOf('第二轮') >= 0);
assert.strictEqual(v2.projects[0].tasks[1].status, 'waiting');
assert.strictEqual(v2.projects[0].tasks[1].impact, 3);
assert.strictEqual(v2.projects[0].tasks[2].status, 'next');
assert.strictEqual(v2.projects[0].tasks[2].impact, 2);

// 示例数据
const s = L.sampleData();
assert.strictEqual(s.schemaVersion, 2);
assert.ok(s.projects.length >= 2);

// 时间线追加
const lg = { log: [] };
L.addLog(lg, '完成子步骤:x', 'subtask');
assert.strictEqual(lg.log.length, 1);
assert.ok(lg.log[0].id);

console.log('logic tests: ALL PASSED');
