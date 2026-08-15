// 科研想法管理 v2 - 应用主逻辑(状态 / GitHub 同步 / 工具)
(function(){
'use strict';
const L = window.Logic;
const $ = function(id){ return document.getElementById(id); };
const LS = {
  get(k){ try { return localStorage.getItem(k); } catch(e){ return null; } },
  set(k,v){ try { localStorage.setItem(k,v); } catch(e){} },
  del(k){ try { localStorage.removeItem(k); } catch(e){} }
};
const K = { cache:'rm2_cache', editToken:'rm2_edit_token', viewToken:'rm2_view_token', owner:'rm2_owner', repo:'rm2_repo', view:'rm2_view' };

const S = {
  data: null, sha: null, branch: null, token: null,
  mode: 'local',            // local | github | view
  owner: 'brweg', repo: 'research-ideas',
  dirty: false, pending: 0, saving: false, pulling: false,
  online: navigator.onLine, currentView: 'cal',
  calCursor: null, currentProjectId: null, editingTaskId: null,
  search: '', lastSyncAt: null, saveTimer: null, cacheTimer: null, showDone: false
};

function esc(s){ return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function toast(msg, kind){
  const t = $('toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(t._tm); t._tm = setTimeout(function(){ t.classList.remove('on'); }, 2600);
}

// ---------------- 数据访问 ----------------
let _taskIndex = null; // { root, ver, map } 任务 id -> { p, t } 索引
let _dataVer = 0;      // 数据版本号,每次改动 +1,用于失效索引
function findTask(id){
  if(!_taskIndex || _taskIndex.root !== S.data || _taskIndex.ver !== _dataVer){
    const map = new Map();
    S.data.projects.forEach(function(p){ p.tasks.forEach(function(t){ map.set(t.id, { p: p, t: t }); }); });
    _taskIndex = { root: S.data, ver: _dataVer, map: map };
  }
  return _taskIndex.map.get(id) || null;
}
function findProject(id){ return S.data.projects.find(function(p){ return p.id === id; }) || null; }
function activeTasks(){ // 非 done 任务
  const out = [];
  S.data.projects.forEach(function(p){ p.tasks.forEach(function(t){ if(t.status !== 'done') out.push({ p: p, t: t }); }); });
  return out;
}
function normalize(j){
  if(!j || typeof j !== 'object') return L.sampleData();
  if(Array.isArray(j.directions)) return L.migrate(j);
  if(!Array.isArray(j.projects)) return L.sampleData();
  j.schemaVersion = 2;
  j.projects.forEach(function(p){
    if(!Array.isArray(p.tasks)) p.tasks = [];
    if(!Array.isArray(p.sections)) p.sections = [];
    p.tasks.forEach(function(t){
      if(!Array.isArray(t.subtasks)) t.subtasks = [];
      if(!Array.isArray(t.log)) t.log = [];
    });
  });
  return j;
}

// ---------------- 本地缓存 ----------------
function saveCache(){ try { LS.set(K.cache, JSON.stringify({ data: S.data, at: Date.now(), sha: S.sha, branch: S.branch, dirty: S.dirty })); } catch(e){} }
function scheduleCache(){
  clearTimeout(S.cacheTimer);
  S.cacheTimer = setTimeout(saveCache, 500);
}
function loadCache(){
  try {
    const c = JSON.parse(LS.get(K.cache) || 'null');
    if(c && c.data){ S.data = normalize(c.data); S.sha = c.sha || null; S.branch = c.branch || null; S.dirty = c.dirty === true; }
  } catch(e){}
}

// ---------------- GitHub API ----------------
function ghHeaders(){ return { Authorization: 'Bearer ' + S.token, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' }; }
async function gh(path, opts){
  opts = opts || {};
  const init = { method: opts.method || 'GET', headers: ghHeaders() };
  if(opts.body !== undefined) init.body = JSON.stringify(opts.body);
  let res;
  try { res = await fetch('https://api.github.com' + path, init); }
  catch(e){ throw Object.assign(new Error('网络不可用'), { code: 'net' }); }
  if(res.status === 401) throw Object.assign(new Error('令牌无效或已过期'), { code: 401 });
  if(res.status === 404) throw Object.assign(new Error('仓库或文件不存在'), { code: 404 });
  if(res.status === 409) throw Object.assign(new Error('conflict'), { code: 409 });
  if(res.status === 403 && (res.headers.get('x-ratelimit-remaining') || '').trim() === '0')
    throw Object.assign(new Error('GitHub 接口限流,稍后会自动重试'), { code: 'rate' });
  if(!res.ok) throw Object.assign(new Error('GitHub API ' + res.status), { code: res.status });
  if(res.status === 204) return null;
  return res.json();
}
function b64d(s){
  const bin = atob(s.replace(/\s/g, ''));
  const b = new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++) b[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(b);
}
function b64e(s){
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for(let i=0;i<bytes.length;i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
async function repoInfo(){
  if(S.branch) return;
  const r = await gh('/repos/' + S.owner + '/' + S.repo);
  S.branch = r.default_branch || 'main';
}
async function getFileJson(ref){
  const url = '/repos/' + S.owner + '/' + S.repo + '/contents/data.json' + (ref ? '?ref=' + encodeURIComponent(ref) : '');
  const r = await gh(url);
  return { json: JSON.parse(b64d(r.content)), sha: r.sha };
}
async function putFileJson(json, sha, msg){
  const body = { message: msg, content: b64e(JSON.stringify(json, null, 2)), branch: S.branch };
  if(sha) body.sha = sha;
  const r = await gh('/repos/' + S.owner + '/' + S.repo + '/contents/data.json', { method: 'PUT', body: body });
  return r && r.content ? r.content.sha : null;
}

// ---------------- 同步引擎 ----------------
function markChanged(){
  if(S.mode === 'view') return;
  _dataVer++;
  S.pending++; S.dirty = true; scheduleCache(); updateSyncBadge();
  if(S.mode === 'github'){ clearTimeout(S.saveTimer); S.saveTimer = setTimeout(pushSave, 2000); }
}
async function pushSave(){
  if(S.saving || S.pulling || S.mode !== 'github' || !S.token) return;
  S.saving = true; updateSyncBadge();
  const msg = '自动保存 · ' + L.fmtTime(Date.now());
  const pendingAtStart = S.pending; // 只结算本次保存前的改动,保存期间新产生的改动保留为待同步
  try {
    let newSha = null;
    try {
      newSha = await putFileJson(S.data, S.sha, msg);
    } catch(err){
      if(err && err.code === 409){
        const cur = await getFileJson(null);
        newSha = await putFileJson(S.data, cur.sha, msg + '(自动合并,对方版本保留在历史中)');
        toast('检测到另一台设备的更新,已自动合并,旧版本保留在历史中', 'warn');
      } else { throw err; }
    }
    if(newSha) S.sha = newSha;
    S.pending = Math.max(0, S.pending - pendingAtStart);
    S.dirty = S.pending > 0;
    S.lastSyncAt = Date.now(); saveCache();
  } catch(err){
    if(err && err.code === 'net'){ S.online = false; }
    else if(err && err.code !== 'rate'){ toast('保存失败:' + err.message, 'err'); }
    else { toast(err.message, 'warn'); }
    // 保留 dirty 状态,联网后重试
    setTimeout(function(){ if(S.dirty && S.online && S.mode === 'github') pushSave(); }, 60000);
  }
  S.saving = false; updateSyncBadge();
}
async function pullFromGithub(){
  if(!S.token || S.pulling || S.saving) return;
  if(S.dirty){ pushSave(); return; } // 本地还有未上传的改动:先推本地,避免被远程旧数据覆盖
  S.pulling = true; updateSyncBadge();
  try {
    await repoInfo();
    const r = await getFileJson(null);
    if(S.dirty){ pushSave(); } // 拉取期间用户又改了:不覆盖,改推本地
    else { S.data = normalize(r.json); S.sha = r.sha; S.lastSyncAt = Date.now(); saveCache(); renderAll(); }
  } catch(err){
    if(err && err.code === 404){ await tryMigrateFromRepo(); }
    else if(err && err.code === 'net'){ S.online = false; }
    else if(err && err.code === 'rate'){ toast(err.message, 'warn'); }
    else { toast('拉取失败:' + err.message, 'err'); }
  }
  S.pulling = false; updateSyncBadge();
}
async function tryMigrateFromRepo(){
  try {
    const r = await gh('/repos/' + S.owner + '/' + S.repo + '/contents/app/data.json');
    const v1 = JSON.parse(b64d(r.content));
    if(!Array.isArray(v1.directions)) { toast('仓库里没有可迁移的旧数据', 'warn'); return; }
    if(!confirm('在仓库中发现旧版数据(app/data.json),是否一键迁移为新版格式?')) return;
    const v2 = L.migrate(v1);
    const newSha = await putFileJson(v2, null, '迁移:v1 数据转换为 v2');
    if(newSha) S.sha = newSha;
    S.data = v2; S.lastSyncAt = Date.now(); saveCache(); renderAll();
    toast('旧数据迁移完成', 'ok');
  } catch(err){
    toast('未找到旧数据文件,继续使用本地数据', 'warn');
  }
}
async function restoreVersion(sha, label){
  if(!confirm('确定恢复到「' + label + '」版本?恢复操作会生成一条新的历史记录,不会丢失任何版本。')) return;
  try {
    const r = await getFileJson(sha);
    const json = normalize(r.json);
    const newSha = await putFileJson(json, r.sha, '回滚到 ' + label + ' 版本');
    if(newSha) S.sha = newSha;
    S.data = json; S.pending = 0; S.dirty = false; S.lastSyncAt = Date.now(); saveCache(); renderAll();
    toast('已恢复,并可再次回滚', 'ok');
  } catch(err){ toast('回滚失败:' + err.message, 'err'); }
}
async function listCommits(){
  return await gh('/repos/' + S.owner + '/' + S.repo + '/commits?path=data.json&per_page=100');
}

function updateSyncBadge(){
  const b = $('syncBadge');
  if(!b) return;
  if(S.mode === 'local'){ b.textContent = '本地模式 · 数据仅存本浏览器'; b.className = 'sync'; return; }
  if(S.mode === 'view'){ b.textContent = '只读 · ' + (S.lastSyncAt ? '更新于 ' + L.fmtTime(S.lastSyncAt) : '同步中…'); b.className = 'sync'; return; }
  if(!S.online){ b.textContent = '离线 · 未同步(' + S.pending + ')'; b.className = 'sync err'; return; }
  if(S.saving || S.pulling){ b.textContent = '正在同步…'; b.className = 'sync warn'; return; }
  if(S.dirty){ b.textContent = '未同步(' + S.pending + ')'; b.className = 'sync warn'; }
  else { b.textContent = '✓ 已同步' + (S.lastSyncAt ? ' · ' + L.fmtTime(S.lastSyncAt) : ''); b.className = 'sync'; }
}

// ---------------- 渲染 ----------------
const ST_TEXT = { now:'进行中', next:'接下来', waiting:'等待', done:'完成', someday:'搁置' };
const PR_COLORS = ['#6366f1','#4f46e5','#0891b2','#059669','#d97706','#dc2626','#7c3aed','#0ea5e9'];

function renderAll(){
  renderSide(); renderCurrentView();
  const mb = $('modeBadge');
  if(mb){ mb.textContent = S.mode === 'view' ? '只读' : '编辑'; }
  updateSyncBadge();
}
function switchView(name){
  S.currentView = name; LS.set(K.view, name);
  document.querySelectorAll('#tabs .tab').forEach(function(b){ b.classList.toggle('on', b.getAttribute('data-view') === name); });
  document.querySelectorAll('.view').forEach(function(v){ v.classList.toggle('on', v.id === 'view-' + name); });
  renderCurrentView();
}
let _lastView = null;
function renderCurrentView(){
  const main = document.querySelector('.main');
  const top = (main && _lastView === S.currentView) ? main.scrollTop : 0;
  _lastView = S.currentView;
  if(S.currentView === 'cal') renderCal();
  else if(S.currentView === 'today') renderToday();
  else if(S.currentView === 'projects') renderProjects();
  else if(S.currentView === 'settings') renderSettings();
  if(main) main.scrollTop = top;
}
function matchesSearch(t){
  if(!S.search) return true;
  const q = S.search.toLowerCase();
  return (t.name || '').toLowerCase().indexOf(q) >= 0 || (t.description || '').toLowerCase().indexOf(q) >= 0;
}

function renderSide(){
  const el = $('sideProjects');
  if(!el) return;
  let h = '<div class="side-label">项目</div>';
  h += '<div class="proj-item' + (S.currentProjectId === null ? ' on' : '') + '" data-action="side-all">📁 全部项目</div>';
  S.data.projects.forEach(function(p){
    if(p.archived) return;
    const n = p.tasks.filter(function(t){ return t.status !== 'done'; }).length;
    h += '<div class="proj-item' + (S.currentProjectId === p.id ? ' on' : '') + '" data-action="side-proj" data-id="' + p.id + '">' +
      '<span class="cdot" style="background:' + esc(p.color) + '"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(p.name || '未命名') + '</span>' +
      '<span class="cnt">' + n + '</span></div>';
  });
  if(S.mode !== 'view') h += '<div class="proj-item" data-action="new-project" style="color:var(--accent)">＋ 新建项目</div>';
  el.innerHTML = h;
}

// ---- 通用任务行 ----
function taskRowHtml(x, showProject){
  const t = x.t;
  const score = L.score(t);
  const prog = L.progress(t);
  const est = L.totalEstimate(t);
  const d = L.daysUntil(t.deadline);
  const dl = t.deadline
    ? (d < 0 ? '<span class="dl red">⏰ 已过期' + Math.abs(d) + '天</span>'
      : d === 0 ? '<span class="dl red">⏰ 今天截止</span>'
      : d <= 3 ? '<span class="dl orange">⏰ 剩' + d + '天</span>'
      : '<span class="dl">⏰ ' + L.fmtDate(t.deadline) + '</span>')
    : '<span class="dl">无截止</span>';
  const doneSub = t.subtasks.filter(function(s){ return s.status === 'done'; }).length;
  const projName = showProject ? '<span class="chip" style="border-color:' + esc(x.p.color) + ';color:' + esc(x.p.color) + '">' + esc(x.p.name || '') + '</span>' : '';
  const estTxt = est ? ' · 估 ' + (est / 60).toFixed(1) + 'h' : '';
  return '<div class="' + (t.status === 'done' ? 'task-row done-row' : 'task-row') + '" data-action="open-detail" data-id="' + t.id + '">' +
    '<span class="score' + (score < 50 ? ' low' : '') + '">' + score + '</span>' +
    '<div class="tinfo"><div class="nm">' + esc(t.name || '未命名任务') + '</div>' +
    '<div class="sub">' + projName + '<span class="chip">' + ST_TEXT[t.status] + '</span>' +
    (t.subtasks.length ? '<span class="chip">子步骤 ' + doneSub + '/' + t.subtasks.length + '</span>' : '') +
    '<span class="chip">进度 ' + prog + '%</span>' + estTxt + '</div></div>' +
    '<div class="tbar"><i style="width:' + prog + '%"></i></div>' + dl + (t.status === 'done' && S.mode !== 'view' ? '<button type="button" class="btn ghost sm" data-action="task-restore" data-id="' + t.id + '">↩ 恢复</button>' : '') + '</div>';
}

// ---- 日历 ----
function renderCal(){
  const el = $('view-cal');
  const now = new Date();
  if(!S.calCursor) S.calCursor = { y: now.getFullYear(), m: now.getMonth() };
  const y = S.calCursor.y, m = S.calCursor.m;
  const offset = (new Date(y, m, 1).getDay() + 6) % 7;
  const days = new Date(y, m + 1, 0).getDate();
  const today = L.todayStr();
  const byD = {};
  S.data.projects.forEach(function(p){
    p.tasks.forEach(function(t){
      if(t.deadline){ (byD[t.deadline] = byD[t.deadline] || []).push({ p: p, t: t }); }
    });
  });
  const act = activeTasks();
  const overdue = act.filter(function(x){ const d = L.daysUntil(x.t.deadline); return d !== null && d < 0; });
  const soon = act.filter(function(x){ const d = L.daysUntil(x.t.deadline); return d !== null && d >= 0 && d <= 3; });
  const noDl = act.filter(function(x){ return !x.t.deadline; });

  let h = '<div class="h1">📅 日历 <button type="button" class="btn ghost sm" data-action="cal-prev">←</button>' +
    '<b>' + y + '年' + (m + 1) + '月</b>' +
    '<button type="button" class="btn ghost sm" data-action="cal-next">→</button>' +
    '<button type="button" class="btn ghost sm" data-action="cal-today">今天</button><span class="spacer"></span>' +
    (S.mode !== 'view' ? '<button type="button" class="btn sm" data-action="new-task-quick">＋ 新建任务</button>' : '') + '</div>';

  if(overdue.length){
    h += '<div class="strip red"><h3>🔥 已过期(' + overdue.length + ')</h3>' +
      overdue.map(function(x){ return '<span class="chip red" data-action="open-detail" data-id="' + x.t.id + '" style="cursor:pointer;margin:2px 4px 2px 0">' + esc(x.t.name) + ' · ' + L.fmtDate(x.t.deadline) + '</span>'; }).join('') + '</div>';
  }
  if(soon.length){
    h += '<div class="strip"><h3>⏰ 3 天内到期(' + soon.length + ')</h3>' +
      soon.map(function(x){ return '<span class="chip orange" data-action="open-detail" data-id="' + x.t.id + '" style="cursor:pointer;margin:2px 4px 2px 0">' + esc(x.t.name) + ' · ' + L.fmtDate(x.t.deadline) + '</span>'; }).join('') + '</div>';
  }

  h += '<div class="cal">';
  ['一','二','三','四','五','六','日'].forEach(function(w){ h += '<div class="dow">' + w + '</div>'; });
  for(let i = 0; i < 42; i++){
    const day = i - offset + 1;
    if(day < 1 || day > days){
      h += '<div class="cell other"></div>'; continue;
    }
    const ds = y + '-' + L.pad2(m + 1) + '-' + L.pad2(day);
    const isToday = ds === today;
    h += '<div class="cell' + (isToday ? ' today' : '') + '"><div class="dn">' + day + (isToday ? ' · 今天' : '') + '</div>';
    (byD[ds] || []).forEach(function(x){
      const d = L.daysUntil(x.t.deadline);
      const cls = x.t.status === 'done' ? 'blue done' : (d < 0 ? 'red' : d <= 3 ? 'orange' : 'blue');
      h += '<span class="ev ' + cls + '" data-action="open-detail" data-id="' + x.t.id + '" title="' + esc(x.t.name) + '">' + esc(x.t.name) + '</span>';
    });
    h += '</div>';
  }
  h += '</div>';
  if(noDl.length){
    h += '<div class="sec-div"><span>无截止日期的任务</span><span class="line"></span></div>';
    noDl.slice(0, 12).forEach(function(x){ h += taskRowHtml(x, true); });
  }
  el.innerHTML = h;
}

// ---- 今日 ----
function renderToday(){
  const el = $('view-today');
  let rows = activeTasks().filter(function(x){ return matchesSearch(x.t); })
    .sort(function(a, b){ const d = L.score(b.t) - L.score(a.t); if(d) return d; const da = L.daysUntil(a.t.deadline), db = L.daysUntil(b.t.deadline); if(da === null) return 1; if(db === null) return -1; return da - db; });
  const top = rows.slice(0, 3);
  let h = '<div class="h1">🎯 今日焦点 · 按评分自动排序<span class="spacer"></span>' +
    (S.mode !== 'view' ? '<button type="button" class="btn sm" data-action="new-task-quick">＋ 新建任务</button>' : '') + '</div>';
  if(top.length){
    h += '<div class="strip"><h3 style="color:var(--orange)">⭐ Top 3</h3>' +
      top.map(function(x){ return taskRowHtml(x, true); }).join('') + '</div>';
    rows = rows.slice(3);
  }
  const over = rows.filter(function(x){ const d = L.daysUntil(x.t.deadline); return d !== null && d < 0; });
  const tod = rows.filter(function(x){ return L.daysUntil(x.t.deadline) === 0; });
  const fut = rows.filter(function(x){ const d = L.daysUntil(x.t.deadline); return d === null || d > 0; });
  function sec(t, xs){ if(!xs.length) return ''; return '<div class="sec-div"><span>' + t + '</span><span class="line"></span></div>' + xs.map(function(x){ return taskRowHtml(x, true); }).join(''); }
  h += sec('🔥 已过期', over) + sec('⏰ 今天截止', tod) + sec('📅 之后', fut);
  if(!top.length && !over.length && !tod.length && !fut.length) h += '<div class="card mut">还没有任务。去「项目」里新建一个,或在日历右上角快速新建。</div>';
  el.innerHTML = h;
}

// ---- 项目 ----
function projectCardHtml(p){
  const all = p.tasks.length;
  const doing = p.tasks.filter(function(t){ return t.status === "now"; }).length;
  const soon = p.tasks.filter(function(t){ const d = L.daysUntil(t.deadline); return t.status !== "done" && d !== null && d <= 3; }).length;
  return "<div class=\"card pc\" style=\"border-left-color:" + esc(p.color) + "\" data-action=\"open-proj\" data-id=\"" + p.id + "\"><b>" + esc(p.name || "未命名") + "</b>" +
    "<div class=\"meta\">" + all + " 任务 · " + doing + " 进行中" + (soon ? " · " + soon + " 即将到期" : "") + (p.archived ? " · 已归档" : "") + "</div>" +
    (S.mode !== "view" ? "<div class=\"meta\" style=\"margin-top:8px\"><button type=\"button\" class=\"btn ghost sm\" data-action=\"edit-project\" data-id=\"" + p.id + "\">✏️</button> " +
    "<button type=\"button\" class=\"btn ghost sm\" data-action=\"archive-project\" data-id=\"" + p.id + "\">" + (p.archived ? "恢复" : "归档") + "</button> " +
    "<button type=\"button\" class=\"btn danger sm\" data-action=\"delete-project\" data-id=\"" + p.id + "\">删除</button></div>" : "") + "</div>";
}
function renderProjects(){
  const el = $('view-projects');
  if(!S.currentProjectId){
    const list = S.data.projects.filter(function(p){ return !p.archived && matchesSearch({ name: p.name, description: "" }); });
    let h = '<div class="h1">🗂 项目<span class="spacer"></span>' +
      (S.mode !== 'view' ? '<button type="button" class="btn sm" data-action="new-project">＋ 新建项目</button>' : '') + '</div><div class="grid">';
    list.forEach(function(p){ h += projectCardHtml(p); });
    h += '</div>';
    if(!list.length) h += '<div class="card mut">暂无项目。</div>';
  const arch = S.data.projects.filter(function(p){ return p.archived; });
  if(arch.length){
    h += "<div class=\"sec-div\"><span>📦 已归档项目(" + arch.length + ")</span><span class=\"line\"></span></div><div class=\"grid\">";
    arch.forEach(function(p){ h += projectCardHtml(p); });
    h += "</div>";
  }
  const doneAll = [];
  S.data.projects.forEach(function(p){ p.tasks.forEach(function(t){ if(t.status === "done") doneAll.push({ p: p, t: t }); }); });
  doneAll.sort(function(a, b){ return (b.t.updatedAt || 0) - (a.t.updatedAt || 0); });
  if(doneAll.length){
    h += "<div class=\"sec-div\"><span>✅ 已完成任务(" + doneAll.length + ")</span><span class=\"line\"></span><button type=\"button\" class=\"btn ghost sm\" data-action=\"toggle-done\">" + (S.showDone ? "收起" : "展开") + "</button></div>";
    if(S.showDone) doneAll.forEach(function(x){ h += taskRowHtml(x, true); });
  }
    el.innerHTML = h; return;
  }
  const p = findProject(S.currentProjectId);
  if(!p){ S.currentProjectId = null; renderProjects(); return; }
  const tasks = p.tasks.filter(function(t){ return matchesSearch(t); })
    .sort(function(a, b){ return L.score(b) - L.score(a); });
  let h = '<div class="h1"><button type="button" class="btn ghost sm" data-action="back-projects">← 全部</button>' +
    '<span style="color:' + esc(p.color) + '">●</span>' + esc(p.name || '未命名项目') +
    (p.archived ? '<span class="chip">已归档</span>' : '') +
    '<span class="spacer"></span>' +
    (S.mode !== 'view' ? '<button type="button" class="btn ghost sm" data-action="manage-sections" data-id="' + p.id + '">📂 分组</button>' + '<button type="button" class="btn sm" data-action="new-task" data-id="' + p.id + '">＋ 新建任务</button>' : '') + '</div>';
  const grouped = {}, ungrouped = [];
  tasks.forEach(function(t){
    if(t.sectionId && p.sections.some(function(s){ return s.id === t.sectionId; })) (grouped[t.sectionId] = grouped[t.sectionId] || []).push(t);
    else ungrouped.push(t);
  });
  p.sections.forEach(function(s){
    const xs = grouped[s.id] || [];
    if(!xs.length) return;
    h += '<div class="sec-div"><span>📂 ' + esc(s.name) + '(' + xs.length + ')</span><span class="line"></span></div>';
    xs.forEach(function(t){ h += taskRowHtml({ p: p, t: t }, false); });
  });
  if(ungrouped.length){
    if(p.sections.length) h += '<div class="sec-div"><span>未分组(' + ungrouped.length + ')</span><span class="line"></span></div>';
    ungrouped.forEach(function(t){ h += taskRowHtml({ p: p, t: t }, false); });
  }
  if(!tasks.length) h += '<div class="card mut">这个项目还没有任务,点右上角新建一个。</div>';
  el.innerHTML = h;
}

// ---------------- 任务详情 ----------------
function numOpts(v){
  let h = '';
  for(let i = 1; i <= 5; i++) h += '<option value="' + i + '"' + (i === v ? ' selected' : '') + '>' + i + '</option>';
  return h;
}
function openDetail(id){
  S.editingTaskId = id;
  $('detailPanel').classList.add('on'); $('overlay').classList.add('on');
  renderDetail();
}
function closeDetail(){
  $('detailPanel').classList.remove('on'); $('overlay').classList.remove('on');
  S.editingTaskId = null;
}
let _detailTask = null;
function captureFocus(container){
  const ae = document.activeElement;
  if(!ae || !container.contains(ae)) return null;
  const path = ae.getAttribute('data-input') || ae.getAttribute('data-sel') || ae.id;
  if(!path) return null;
  const kind = ae.getAttribute('data-input') ? 'input' : (ae.getAttribute('data-sel') ? 'sel' : 'id');
  return { path: path, kind: kind };
}
function restoreFocus(tok){
  if(!tok) return;
  try {
    let el = null;
    if(tok.kind === 'id') el = document.getElementById(tok.path);
    else if(tok.kind === 'sel') el = document.querySelector('[data-sel="' + tok.path + '"]');
    else el = document.querySelector('[data-input="' + tok.path + '"]');
    if(el && el.focus) el.focus();
  } catch(e){}
}
function renderDetail(){
  const el = $('detailPanel');
  const f = findTask(S.editingTaskId);
  if(!f){ el.innerHTML = ''; return; }
  const sameTask = _detailTask === S.editingTaskId;
  const body = el.querySelector('.dp-body');
  const top = (body && sameTask) ? body.scrollTop : 0;
  const focusTok = sameTask ? captureFocus(el) : null;
  _detailTask = S.editingTaskId;
  const t = f.t, p = f.p;
  const score = L.score(t), prog = L.progress(t), est = L.totalEstimate(t);
  const estTxt = est ? (est / 60).toFixed(1) + 'h' : '—';
  let h = '<div class="dp-head"><span class="ttl">📝 任务详情 · <span style="color:' + esc(p.color) + '">' + esc(p.name) + '</span></span>' +
    '<button type="button" class="xbtn" data-action="close-detail">✕</button></div><div class="dp-body">';
  h += '<div class="form"><label>任务名称</label><input type="text" value="' + esc(t.name) + '" placeholder="任务名称" data-input="task.name"></div>';
  h += '<div class="frow"><div class="form"><label>状态</label><select data-sel="task.status">' +
    ['now','next','waiting','done','someday'].map(function(s){ return '<option value="' + s + '"' + (t.status === s ? ' selected' : '') + '>' + ST_TEXT[s] + '</option>'; }).join('') +
    '</select></div><div class="form"><label>截止日期</label><input type="date" value="' + (t.deadline || '') + '" data-sel="task.deadline"></div></div>';
  h += '<div class="frow"><div class="form"><label>影响(重要性)1-5</label><select data-sel="task.impact">' + numOpts(t.impact) + '</select></div>' +
    '<div class="form"><label>可执行性 1-5</label><select data-sel="task.executable">' + numOpts(t.executable) + '</select></div></div>';
  if(S.mode !== 'view'){
    h += '<div class="form"><label>所属分组</label><div style="display:flex;gap:6px"><select data-sel="task.sectionId" style="flex:1"><option value="">未分组</option>' +
      p.sections.map(function(s){ return '<option value="' + s.id + '"' + (t.sectionId === s.id ? ' selected' : '') + '>' + esc(s.name) + '</option>'; }).join('') + '</select>' +
    '<button type="button" class="btn ghost sm" data-action="new-section-in-task">＋ 新建分组</button></div></div>';
  }
  h += '<div class="card"><div class="mut">评分 = 35%×影响 + 25%×可执行 + 40%×紧迫度(按截止日期)</div>' +
    '<div style="display:flex;gap:10px;align-items:center;margin-top:8px;flex-wrap:wrap"><b style="font-size:20px;color:var(--orange)">' + score + '</b>' +
    '<span class="chip">自动' + (t.priorityOverride !== null && t.priorityOverride !== undefined ? ' · 已微调' : '') + '</span>' +
    (S.mode !== 'view'
      ? '<input type="number" min="0" max="100" style="width:100px;background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:5px 8px;color:var(--text)" placeholder="微调0-100" value="' + (t.priorityOverride != null ? t.priorityOverride : '') + '" data-input="task.priorityOverride">' +
        '<button type="button" class="btn ghost sm" data-action="score-restore">恢复自动</button>'
      : '') + '</div></div>';
  h += '<div class="form"><label>自由笔记(想法、细节,随时改)</label><textarea rows="5" data-input="task.description">' + esc(t.description) + '</textarea></div>';
  h += '<div class="card"><div class="mut" style="margin-bottom:10px">子步骤 · 总估算 <b>' + estTxt + '</b> · 总进度 <b>' + prog + '%</b>(未开始0 · 进行中50 · 完成100,按估算加权)</div>';
  t.subtasks.forEach(function(s, i){
    h += '<div class="subt"><button type="button" class="ck ' + (s.status === 'done' ? 'done' : (s.status === 'doing' ? 'doing' : '')) + '" data-action="subt-done" data-i="' + i + '" title="勾选=完成,再点一次=取消完成"></button>' +
      '<input type="text" style="flex:1;min-width:90px;background:transparent;border:0;color:var(--text)" value="' + esc(s.name) + '" placeholder="子步骤名称" data-input="subtasks.' + i + '.name">' +
      '<select style="width:86px;background:transparent;border:0;color:var(--muted);font-size:11.5px;cursor:pointer" data-sel="subtasks.' + i + '.status">' +
      '<option value="todo"' + (s.status === 'todo' ? ' selected' : '') + '>未开始</option>' +
      '<option value="doing"' + (s.status === 'doing' ? ' selected' : '') + '>进行中</option>' +
      '<option value="done"' + (s.status === 'done' ? ' selected' : '') + '>完成</option></select>' +
      '<input type="number" min="0" step="15" style="width:66px;background:transparent;border:0;color:var(--muted);text-align:right" value="' + (s.estimateMinutes || '') + '" placeholder="分钟" title="估算时长(分钟)" data-input="subtasks.' + i + '.estimateMinutes">' +
      (S.mode !== 'view' ? '<button type="button" class="xbtn" data-action="subt-del" data-i="' + i + '">✕</button>' : '') + '</div>' +
      '<div class="subt" style="background:transparent;padding:0 8px 10px 32px"><textarea rows="2" style="flex:1;background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:6px 8px;color:var(--text);font-size:12px;resize:vertical" placeholder="进展备注:还差多少、卡在哪" data-input="subtasks.' + i + '.note">' + esc(s.note || '') + '</textarea></div>';
  });
  if(S.mode !== 'view') h += '<button type="button" class="btn ghost sm" data-action="subt-add">＋ 添加子步骤</button>';
  h += '</div>';
  h += '<div class="card"><div class="mut" style="margin-bottom:8px">进展时间线(自动记录状态/截止/完成,也可手动记)</div>';
  if(S.mode !== 'view') h += '<div style="display:flex;gap:6px;margin-bottom:10px"><input type="text" id="logNew" style="flex:1;background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:6px 10px;color:var(--text)" placeholder="记一条进展…"><button type="button" class="btn sm" data-action="log-add">添加</button></div>';
  (t.log || []).forEach(function(g){ h += '<div class="log-item"><b>' + L.fmtTime(g.at) + '</b> · ' + esc(g.text) + '</div>'; });
  if(!(t.log || []).length) h += '<div class="mut">还没有进展记录。</div>';
  h += '</div></div>';
  h += '<div class="dp-foot">' +
    (S.mode !== 'view'
      ? (t.status !== 'done' ? '<button type="button" class="btn sm" data-action="task-done">✓ 完成并归档</button>' : '<button type="button" class="btn sm" data-action="task-restore" data-id="' + t.id + '">↩ 从归档恢复</button>') +
        '<button type="button" class="btn danger sm" data-action="delete-task">🗑 删除任务</button>'
      : '') +
    '<button type="button" class="btn ghost" data-action="close-detail">关闭</button></div>';
  el.innerHTML = h;
  const body2 = el.querySelector('.dp-body');
  if(body2) body2.scrollTop = top;
  if(focusTok) restoreFocus(focusTok);
}
// ---------------- 弹窗 ----------------
function openModal(title, body, actions){
  let m = $('modalWrap');
  if(!m){ m = document.createElement('div'); m.id = 'modalWrap'; m.className = 'modal-wrap'; document.body.appendChild(m); }
  m.innerHTML = '<div class="modal"><h3>' + title + '</h3><div>' + body + '</div><div class="mrow">' +
    (actions || '<button type="button" class="btn" data-action="close-modal">知道了</button>') + '</div></div>';
  m.classList.add('on');
}
function closeModal(){ const m = $('modalWrap'); if(m) m.classList.remove('on'); }
let pickColor = PR_COLORS[0];

function openNewProject(){
  openModal('新建项目',
    '<div class="form"><label>项目名称</label><input type="text" id="mName" placeholder="如:液滴撞击动力学"></div>' +
    '<div style="margin-top:10px"><label class="mut">颜色</label><div id="mColors">' +
    PR_COLORS.map(function(c){ return '<span class="color-dot" data-action="pick-color" data-c="' + c + '" style="background:' + c + '"></span>'; }).join('') + '</div></div>',
    '<button type="button" class="btn ghost" data-action="close-modal">取消</button><button type="button" class="btn" data-action="new-project-save">创建</button>');
}
function openEditProject(id){
  const p = findProject(id); if(!p) return;
  openModal('编辑项目',
    '<div class="form"><label>项目名称</label><input type="text" id="mName" value="' + esc(p.name) + '"></div>' +
    '<div style="margin-top:10px"><label class="mut">颜色</label><div id="mColors">' +
    PR_COLORS.map(function(c){ return '<span class="color-dot' + (p.color === c ? ' sel' : '') + '" data-action="pick-color" data-c="' + c + '" style="background:' + c + '"></span>'; }).join('') + '</div></div>',
    '<button type="button" class="btn ghost" data-action="close-modal">取消</button><button type="button" class="btn" data-action="edit-project-save" data-id="' + id + '">保存</button>');
  pickColor = p.color;
}
function openNewTask(projectId){
  let projSel = "";
  let secSel = "";
  if(!projectId){
    projSel = "<div class=\"form\" style=\"margin-bottom:8px\"><label>所属项目</label><select id=\"mProj\">" +
      S.data.projects.map(function(p){ return "<option value=\"" + p.id + "\">" + esc(p.name) + "</option>"; }).join("") + "</select></div>";
  } else {
    const p = findProject(projectId);
    if(p){
      secSel = "<div class=\"form\" style=\"margin-bottom:8px\"><label>分组</label><select id=\"mSection\">" +
        "<option value=\"\">未分组</option>" +
        p.sections.map(function(s){ return "<option value=\"" + s.id + "\">" + esc(s.name) + "</option>"; }).join("") +
        "<option value=\"__new__\">＋ 新建分组…</option></select>" +
        "<div id=\"mSectionNameWrap\" style=\"display:none;margin-top:8px\"><input type=\"text\" id=\"mSectionName\" placeholder=\"新分组名称,如:带老蔡做\"></div></div>";
    }
  }
  openModal("新建任务", projSel + secSel + "<div class=\"form\"><label>任务名称</label><input type=\"text\" id=\"mName\" placeholder=\"如:回复审稿意见\"></div>",
    "<button type=\"button\" class=\"btn ghost\" data-action=\"close-modal\">取消</button><button type=\"button\" class=\"btn\" data-action=\"new-task-save\" data-id=\"" + (projectId || "") + "\">创建</button>");
}

function openManageSections(pid){
  const p = findProject(pid); if(!p) return;
  let rows = (p.sections || []).map(function(s){
    return "<div class=\"frow\" style=\"margin-bottom:6px\"><input type=\"text\" value=\"" + esc(s.name) + "\" data-sname=\"" + s.id + "\" style=\"flex:1;background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:6px 10px;color:var(--text)\">" +
      "<button type=\"button\" class=\"btn danger sm\" data-action=\"section-del\" data-sid=\"" + s.id + "\" data-id=\"" + pid + "\">删除</button></div>";
  }).join("");
  openModal("管理分组 · " + esc(p.name),
    (rows || "<div class=\"mut\" style=\"margin-bottom:8px\">还没有分组。</div>") +
    "<div class=\"frow\"><input type=\"text\" id=\"mName\" placeholder=\"新分组名称\" style=\"flex:1;background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:6px 10px;color:var(--text)\">" +
    "<button type=\"button\" class=\"btn sm\" data-action=\"section-add\" data-id=\"" + pid + "\">添加</button></div>",
    "<button type=\"button\" class=\"btn\" data-action=\"close-modal\">完成</button>");
}

// ---------------- 设置 ----------------
function renderSettings(){
  const el = $('view-settings');
  const urlBase = location.href.split('#')[0];
  const viewToken = LS.get(K.viewToken) || '';
  const modeText = S.mode === 'github' ? 'GitHub 编辑模式(全自动同步)' : S.mode === 'view' ? '手机只读模式(不可修改)' : '本地模式(数据仅存本浏览器,不会跨设备)';
  let h = '<div class="h1">⚙️ 设置</div>';
  h += '<div class="card" style="margin-bottom:12px"><div style="font-weight:600;margin-bottom:8px">数据模式</div>' +
    '<div class="mut" style="margin-bottom:10px">当前:<b>' + modeText + '</b></div>' +
    '<div class="frow"><div class="form"><label>仓库所有者</label><input type="text" id="setOwner" value="' + esc(S.owner) + '"></div>' +
    '<div class="form"><label>仓库名</label><input type="text" id="setRepo" value="' + esc(S.repo) + '"></div></div>' +
    (S.mode !== 'view' ? '<div class="form" style="margin-top:8px"><label>编辑令牌(仅存本浏览器;权限:该仓库 Contents 读写)</label><input type="password" id="setToken" placeholder="github_pat_…" value="' + (S.mode === 'github' ? esc(S.token) : '') + '"></div>' : '') +
    '<div class="mrow">' +
    '<button type="button" class="btn ghost" data-action="open-token-help">如何创建令牌?</button>' +
    (S.mode !== 'view' ? '<button type="button" class="btn" data-action="enable-github">保存并启用 GitHub 同步</button>' +
      (S.mode === 'github' ? '<button type="button" class="btn ghost" data-action="disable-github">切回本地模式</button>' : '') : '') +
    '</div></div>';
  h += '<div class="card" style="margin-bottom:12px"><div style="font-weight:600;margin-bottom:8px">📱 手机只读</div>' +
    '<div class="mut">创建一个只读令牌(权限:Contents 只读),粘贴后生成链接,把链接发到手机收藏。手机打开即最新,只能看不能改。</div>' +
    '<div class="form" style="margin-top:8px"><input type="password" id="viewTokenIn" placeholder="只读令牌 github_pat_…" value="' + esc(viewToken) + '"></div>' +
    '<div class="frow" style="margin-top:8px"><button type="button" class="btn sm" data-action="gen-phone">生成手机链接</button>' +
    '<input type="text" id="phoneLink" readonly style="flex:1;background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:6px 10px;color:var(--muted);font-size:12px" value=""></div></div>';
  h += '<div class="card" style="margin-bottom:12px"><div style="font-weight:600;margin-bottom:8px">🕘 历史版本 / 回滚</div>' +
    '<div id="histList" class="mut">' + ((S.mode === 'github' || S.mode === 'view') ? '加载中…' : '启用 GitHub 同步后可用。每次保存都会自动形成一个历史版本。') + '</div></div>';
  h += '<div class="card"><div style="font-weight:600;margin-bottom:8px">💾 数据备份</div>' +
    '<div class="frow"><button type="button" class="btn ghost sm" data-action="export">📤 导出 JSON</button>' +
    '<button type="button" class="btn ghost sm" data-action="import">📥 导入 JSON(旧版数据会自动迁移)</button>' +
    '<input type="file" id="importFile" accept=".json" style="display:none"></div></div>';
  el.innerHTML = h;
  if(S.mode === 'github' || S.mode === 'view') loadHistList();
}
async function loadHistList(){
  const el = $('histList'); if(!el) return;
  try {
    const cs = await listCommits();
    el.innerHTML = (cs || []).map(function(c){
      const d = new Date(c.commit.committer.date);
      const label = L.fmtTime(d.getTime());
      return '<div class="hist-item"><span style="flex:1;min-width:0"><b>' + label + '</b>' +
        '<div class="mut" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + esc(c.commit.message) + '</div></span>' +
        (S.mode !== 'view'
          ? '<button type="button" class="btn ghost sm" data-action="hist-preview" data-sha="' + c.sha + '" data-label="' + esc(label) + '">预览</button>' +
            '<button type="button" class="btn ghost sm" data-action="hist-restore" data-sha="' + c.sha + '" data-label="' + esc(label) + '">恢复</button>'
          : '') + '</div>';
    }).join('') || '<div class="mut">还没有历史版本。</div>';
  } catch(e){ el.innerHTML = '<div class="mut" style="color:var(--red)">加载失败:' + esc(e.message) + '</div>'; }
}
async function previewCommit(sha, label){
  try {
    const r = await getFileJson(sha);
    const j = normalize(r.json);
    let n = 0, t2 = 0; j.projects.forEach(function(p){ n++; t2 += p.tasks.length; });
    openModal('版本预览 · ' + label,
      '<div class="mut">该版本包含 ' + n + ' 个项目、' + t2 + ' 个任务。恢复到它会生成一条新历史记录,可随时再回滚。</div>',
      '<button type="button" class="btn ghost" data-action="close-modal">取消</button>' +
      '<button type="button" class="btn" data-action="hist-confirm" data-sha="' + sha + '" data-label="' + esc(label) + '">确认恢复</button>');
  } catch(e){ toast('预览失败:' + e.message, 'err'); }
}

// ---------------- 数据路径辅助 ----------------
function getPath(obj, path){
  const parts = path.split('.');
  let o = obj;
  for(let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
  return o[parts[parts.length - 1]];
}
function applyPath(obj, path, v){
  const parts = path.split('.');
  let o = obj;
  for(let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
  const k = parts[parts.length - 1];
  if(k === 'estimateMinutes') o[k] = v === '' ? 0 : Math.max(0, Number(v) || 0);
  else if(k === 'priorityOverride') o[k] = v === '' ? null : Math.max(0, Math.min(100, Number(v) || 0));
  else o[k] = v;
}

// ---------------- 导入导出 ----------------
function downloadData(){
  const blob = new Blob([JSON.stringify(S.data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'research-ideas-backup-' + L.todayStr() + '.json';
  a.click();
  URL.revokeObjectURL(a.href);
}
function importFile(ev){
  const file = ev.target.files[0];
  if(!file) return;
  const rd = new FileReader();
  rd.onload = function(){
    try {
      const j = JSON.parse(rd.result);
      const wasV1 = Array.isArray(j.directions);
      S.data = normalize(j);
      markChanged(); renderAll();
      toast(wasV1 ? '导入成功,旧版数据已自动迁移' : '导入成功', 'ok');
    } catch(e){ toast('导入失败:文件格式不对', 'err'); }
    ev.target.value = '';
  };
  rd.readAsText(file, 'utf-8');
}

// ---------------- GitHub 设置 ----------------
function enableGithub(){
  const owner = $('setOwner').value.trim();
  const repo = $('setRepo').value.trim();
  const token = $('setToken').value.trim();
  if(!owner || !repo){ toast('请填写仓库所有者和仓库名', 'err'); return; }
  if(!token){ toast('请粘贴编辑令牌', 'err'); return; }
  LS.set(K.editToken, token); LS.set(K.owner, owner); LS.set(K.repo, repo);
  S.token = token; S.owner = owner; S.repo = repo; S.mode = 'github'; S.branch = null; S.sha = null;
  S.dirty = false; S.pending = 0; // 已自动备份本地数据,首次启用先采用远程最新
  downloadData();
  toast('已启用,正在拉取最新数据…(已自动下载一份本地备份)', 'ok');
  pullFromGithub(); renderAll();
}
function disableGithub(){
  LS.del(K.editToken);
  S.token = null; S.mode = 'local'; S.sha = null;
  renderAll(); toast('已切回本地模式', 'ok');
}
function genPhone(){
  const t = $('viewTokenIn').value.trim();
  if(!t){ toast('先粘贴只读令牌', 'err'); return; }
  LS.set(K.viewToken, t);
  $('phoneLink').value = location.href.split('#')[0] + '#token=' + encodeURIComponent(t);
  toast('链接已生成,复制发到手机收藏即可', 'ok');
}
function openTokenHelp(){
  openModal('创建 GitHub 令牌(2 分钟)',
    '<div class="mut" style="line-height:1.9">' +
    '1. 打开 github.com → 右上角头像 → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token<br>' +
    '2. Repository access 选 <b>Only select repositories</b>,勾选 <b>research-ideas</b><br>' +
    '3. Permissions → Repository permissions:<br>&nbsp;&nbsp;· <b>Contents: Read and write</b>(电脑编辑用;手机只读选 <b>Read-only</b>)<br>&nbsp;&nbsp;· <b>Metadata: Read-only</b>(默认即可)<br>' +
    '4. 生成后复制 <b>github_pat_</b> 开头的令牌,粘贴回输入框<br>' +
    '5. 令牌只保存在你自己的浏览器里,不经过任何第三方' +
    '</div>');
}

// ---------------- 事件委托 ----------------
function bindEvents(){
  document.addEventListener('click', function(e){
    const el = e.target.closest('[data-action]');
    if(!el) return;
    const a = el.getAttribute('data-action');
    const id = el.getAttribute('data-id');
    const i = el.getAttribute('data-i');
    const sha = el.getAttribute('data-sha');
    const label = el.getAttribute('data-label');

    if(a === 'tab'){ switchView(el.getAttribute('data-view')); }
    else if(a === 'side-all'){ S.currentProjectId = null; switchView('projects'); }
    else if(a === 'side-proj' || a === 'open-proj'){ S.currentProjectId = id; switchView('projects'); }
    else if(a === 'back-projects'){ S.currentProjectId = null; renderProjects(); }
    else if(a === 'open-detail'){ openDetail(id); }
    else if(a === 'close-detail'){ closeDetail(); }
    else if(a === 'cal-prev'){ S.calCursor.m--; if(S.calCursor.m < 0){ S.calCursor.m = 11; S.calCursor.y--; } renderCal(); }
    else if(a === 'cal-next'){ S.calCursor.m++; if(S.calCursor.m > 11){ S.calCursor.m = 0; S.calCursor.y++; } renderCal(); }
    else if(a === 'cal-today'){ const n = new Date(); S.calCursor = { y: n.getFullYear(), m: n.getMonth() }; renderCal(); }
    else if(a === 'new-project'){ openNewProject(); }
    else if(a === 'pick-color'){
      pickColor = el.getAttribute('data-c');
      document.querySelectorAll('#mColors .color-dot').forEach(function(d){ d.classList.toggle('sel', d.getAttribute('data-c') === pickColor); });
    }
    else if(a === 'new-project-save'){
      const nm = $('mName').value.trim();
      if(!nm){ toast('先填项目名称', 'err'); return; }
      const p = L.newProject(); p.name = nm; p.color = pickColor;
      S.data.projects.push(p); closeModal(); markChanged();
      S.currentProjectId = p.id; switchView('projects'); renderAll();
    }
    else if(a === 'edit-project'){ openEditProject(id); }
    else if(a === 'edit-project-save'){
      const p = findProject(id); if(!p) return;
      const nm = $('mName').value.trim();
      if(!nm){ toast('先填项目名称', 'err'); return; }
      p.name = nm; p.color = pickColor; L.touch(p);
      closeModal(); markChanged(); renderAll();
    }
    else if(a === 'archive-project'){
      const p = findProject(id); if(!p) return;
      p.archived = !p.archived; L.touch(p);
      markChanged(); renderAll();
    }
    else if(a === 'delete-project'){
      const p = findProject(id); if(!p) return;
      if(!confirm('确定删除项目「' + p.name + '」及其全部任务?')) return;
      S.data.projects = S.data.projects.filter(function(x){ return x.id !== id; });
      S.currentProjectId = null; markChanged(); renderAll();
    }
    else if(a === 'new-task'){ openNewTask(id); }
    else if(a === 'new-task-quick'){ openNewTask(S.currentProjectId || null); }
    else if(a === 'new-task-save'){
      const nm = $('mName').value.trim();
      if(!nm){ toast('先填任务名称', 'err'); return; }
      const pid = id || ($('mProj') ? $('mProj').value : null);
      const p = findProject(pid);
      if(!p){ toast('请先创建一个项目', 'err'); return; }
      let secId = null;
      const mSec = $('mSection');
      if(mSec){
        if(mSec.value === '__new__'){
          const sn = $('mSectionName') ? $('mSectionName').value.trim() : '';
          if(!sn){ toast('填一下新分组名称', 'err'); return; }
          const s = { id: L.genId(), name: sn };
          p.sections.push(s); secId = s.id;
        } else if(mSec.value){ secId = mSec.value; }
      }
      const t = L.newTask(p.id); t.name = nm; t.sectionId = secId;
      p.tasks.push(t); L.touch(p);
      closeModal(); markChanged(); renderAll(); openDetail(t.id);
    }
    else if(a === 'manage-sections'){ openManageSections(id); }
    else if(a === 'section-add'){
      const pj = findProject(id); if(!pj) return;
      const sn = $('mName').value.trim();
      if(!sn){ toast('填一下分组名称', 'err'); return; }
      pj.sections.push({ id: L.genId(), name: sn }); L.touch(pj);
      markChanged(); renderAll(); openManageSections(id);
    }
    else if(a === 'section-del'){
      const sid = el.getAttribute('data-sid');
      const pj = findProject(id); if(!pj) return;
      pj.sections = pj.sections.filter(function(s){ return s.id !== sid; });
      pj.tasks.forEach(function(t){ if(t.sectionId === sid) t.sectionId = null; });
      L.touch(pj); markChanged(); renderAll(); openManageSections(id);
    }
    else if(a === 'new-section-in-task'){
      openModal('新建分组', '<div class="form"><label>分组名称</label><input type="text" id="mName" placeholder="如:带老蔡做"></div>',
        '<button type="button" class="btn ghost" data-action="close-modal">取消</button><button type="button" class="btn" data-action="new-section-save" data-id="' + S.editingTaskId + '">创建</button>');
    }
    else if(a === 'new-section-save'){
      const f = findTask(id); if(!f) return;
      const sn = $('mName').value.trim();
      if(!sn){ toast('填一下分组名称', 'err'); return; }
      const s = { id: L.genId(), name: sn };
      f.p.sections.push(s); f.t.sectionId = s.id; L.touch(f.t);
      closeModal(); markChanged(); renderDetail(); renderAll();
    }
    else if(a === 'subt-done'){
      const f = findTask(S.editingTaskId); if(!f) return;
      const s = f.t.subtasks[Number(i)]; if(!s) return;
      s.status = s.status === 'done' ? 'todo' : 'done';
      if(s.status === 'done') L.addLog(f.t, '完成子步骤:' + (s.name || '未命名'), 'subtask');
      L.touch(f.t); markChanged(); renderDetail(); renderAll();
    }
    else if(a === 'task-done'){
      const f = findTask(S.editingTaskId); if(!f) return;
      f.t.status = 'done';
      L.addLog(f.t, '完成任务并归档', 'status');
      L.touch(f.t); markChanged(); renderDetail(); renderAll();
    }
    else if(a === 'task-restore'){
      const f2 = findTask(id); if(!f2) return;
      f2.t.status = 'next';
      L.addLog(f2.t, '从归档恢复为接下来', 'status');
      L.touch(f2.t); markChanged(); renderAll();
    }
    else if(a === 'toggle-done'){ S.showDone = !S.showDone; renderProjects(); }
    else if(a === 'subt-del'){
      const f = findTask(S.editingTaskId); if(!f) return;
      f.t.subtasks.splice(Number(i), 1);
      L.touch(f.t); markChanged(); renderDetail(); renderAll();
    }
    else if(a === 'subt-add'){
      const f = findTask(S.editingTaskId); if(!f) return;
      f.t.subtasks.push({ id: L.genId(), name: '', estimateMinutes: 60, status: 'todo', note: '' });
      L.touch(f.t); markChanged(); renderDetail();
    }
    else if(a === 'log-add'){
      const f = findTask(S.editingTaskId); if(!f) return;
      const inp = $('logNew'); if(!inp) return;
      const txt = inp.value.trim();
      if(!txt){ toast('先写点内容', 'err'); return; }
      L.addLog(f.t, txt, 'note');
      L.touch(f.t); markChanged(); renderDetail();
    }
    else if(a === 'score-restore'){
      const f = findTask(S.editingTaskId); if(!f) return;
      f.t.priorityOverride = null; L.touch(f.t);
      markChanged(); renderDetail(); renderAll();
    }
    else if(a === 'delete-task'){
      const f = findTask(S.editingTaskId); if(!f) return;
      if(!confirm('确定删除任务「' + (f.t.name || '未命名') + '」?')) return;
      f.p.tasks = f.p.tasks.filter(function(x){ return x.id !== f.t.id; });
      L.touch(f.p); closeDetail(); markChanged(); renderAll();
    }
    else if(a === 'enable-github'){ enableGithub(); }
    else if(a === 'disable-github'){ disableGithub(); }
    else if(a === 'open-token-help'){ openTokenHelp(); }
    else if(a === 'gen-phone'){ genPhone(); }
    else if(a === 'export'){ downloadData(); }
    else if(a === 'import'){ const f = $('importFile'); if(f) f.click(); }
    else if(a === 'hist-preview'){ previewCommit(sha, label); }
    else if(a === 'hist-restore'){ restoreVersion(sha, label); }
    else if(a === 'hist-confirm'){ closeModal(); restoreVersion(sha, label); }
    else if(a === 'close-modal'){ closeModal(); }
  });

  document.addEventListener('input', function(e){
    const rn = e.target.closest('[data-sname]');
    if(rn && S.mode !== 'view'){
      const sid = rn.getAttribute('data-sname');
      const pj = S.data.projects.find(function(p){ return p.sections.some(function(s){ return s.id === sid; }); });
      if(pj){ const s2 = pj.sections.find(function(s){ return s.id === sid; }); if(s2){ s2.name = rn.value; L.touch(pj); markChanged(); } }
      return;
    }
    const el = e.target.closest('[data-input]');
    if(!el || S.mode === 'view') return;
    const f = findTask(S.editingTaskId); if(!f) return;
    applyPath(f.t, el.getAttribute('data-input').replace(/^task\./,''), el.value);
    L.touch(f.t); markChanged();
  });
  document.addEventListener('change', function(e){
    if(e.target && e.target.id === 'importFile'){ importFile(e); return; }
    if(e.target && e.target.id === 'mSection'){
      const w = $('mSectionNameWrap');
      if(w) w.style.display = e.target.value === '__new__' ? 'block' : 'none';
      return;
    }
    const el = e.target.closest('[data-sel]');
    const inp = e.target.closest('[data-input]');
    if(S.mode === 'view') return;
    const f = findTask(S.editingTaskId); if(!f) return;
    if(el){
      const path = el.getAttribute('data-sel');
      applyPath(f.t, path.replace(/^task\./,''), el.value);
      if(path === 'task.status') L.addLog(f.t, '状态调整为:' + ST_TEXT[el.value], 'status');
      if(path === 'task.deadline') L.addLog(f.t, el.value ? '截止日期调整为:' + L.fmtDate(el.value) : '清除了截止日期', 'deadline');
      if(path.indexOf('subtasks.') === 0 && path.slice(-7) === '.status' && el.value === 'done'){
        const idx = Number(path.split('.')[1]); const st2 = f.t.subtasks[idx];
        if(st2) L.addLog(f.t, '完成子步骤:' + (st2.name || '未命名'), 'subtask');
      }
      L.touch(f.t); markChanged(); renderDetail(); renderAll();
    } else if(inp){
      const path = inp.getAttribute('data-input');
      if(path === 'task.priorityOverride'){
        applyPath(f.t, path.replace(/^task\./,''), inp.value);
        if(inp.value !== '') L.addLog(f.t, '手动评分调整为:' + inp.value, 'score');
        L.touch(f.t); markChanged(); renderDetail(); renderAll();
      }
    }
  });
}

// ---------------- 启动 ----------------
function scheduleSave(){
  if(S.mode !== 'github') return;
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(pushSave, 2000);
}
function init(){
  const m = location.hash.match(/[#&]token=([^&]+)/);
  if(m) LS.set(K.viewToken, decodeURIComponent(m[1]));
  const edit = LS.get(K.editToken);
  const view = LS.get(K.viewToken);
  S.owner = LS.get(K.owner) || 'brweg';
  S.repo = LS.get(K.repo) || 'research-ideas';
  loadCache();
  if(!S.data) S.data = L.sampleData();
  if(edit){ S.token = edit; S.mode = 'github'; }
  else if(view){ S.token = view; S.mode = 'view'; }
  else S.mode = 'local';
  S.currentView = LS.get(K.view) || 'cal';
  bindEvents();
  $('searchInput').addEventListener('input', function(){
    S.search = this.value.trim();
    if(S.currentView === 'today' || S.currentView === 'projects') renderCurrentView();
  });
  $('overlay').addEventListener('click', closeDetail);
  const imp = $('importFile');
  if(imp) imp.addEventListener('change', importFile);
  renderAll();
  if(S.mode === 'github' || S.mode === 'view') pullFromGithub();
  window.addEventListener('focus', function(){ if(S.mode === 'github' || S.mode === 'view') pullFromGithub(); });
  window.addEventListener('online', function(){ S.online = true; updateSyncBadge(); if(S.mode === 'github'){ if(S.dirty) pushSave(); pullFromGithub(); } });
  window.addEventListener('offline', function(){ S.online = false; updateSyncBadge(); });
  window.addEventListener('beforeunload', function(){ clearTimeout(S.cacheTimer); saveCache(); });
  setInterval(function(){
    if(S.mode === 'github'){
      if(S.dirty && S.online && !S.saving) pushSave();
      else if(!S.dirty && !S.saving) pullFromGithub();
    }
  }, 600000);
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();

})();
