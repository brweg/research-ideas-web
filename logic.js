// 科研想法管理 v2 - 纯逻辑层(无 DOM 依赖,可在 Node 中测试)
(function(root){
  const Logic = {};

  Logic.genId = function(){ return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); };
  Logic.pad2 = function(n){ return String(n).padStart(2, '0'); };
  Logic.todayStr = function(){ const d = new Date(); return d.getFullYear() + '-' + Logic.pad2(d.getMonth()+1) + '-' + Logic.pad2(d.getDate()); };
  Logic.fmtDate = function(s){ if(!s) return ''; const p = s.split('-'); return p[0] + '/' + p[1] + '/' + p[2]; };
  Logic.fmtTime = function(ts){ const d = new Date(ts); return d.getFullYear() + '-' + Logic.pad2(d.getMonth()+1) + '-' + Logic.pad2(d.getDate()) + ' ' + Logic.pad2(d.getHours()) + ':' + Logic.pad2(d.getMinutes()); };

  // deadline 距今剩余天数(以今天为 0,昨天为 -1)
  Logic.daysUntil = function(deadline, today){
    if(!deadline) return null;
    const t = today || Logic.todayStr();
    const a = new Date(t + 'T00:00:00');
    const b = new Date(deadline + 'T00:00:00');
    return Math.round((b - a) / 86400000);
  };

  // 紧迫度 0..100
  Logic.urgency = function(deadline, today){
    const d = Logic.daysUntil(deadline, today);
    if(d === null) return 20;
    if(d < 0) return 100;
    if(d === 0) return 95;
    if(d <= 3) return 85;
    if(d <= 7) return 70;
    if(d <= 14) return 55;
    if(d <= 30) return 40;
    return 25;
  };

  // 自动评分 0..100
  Logic.score = function(t, today){
    if(t && t.priorityOverride !== null && t.priorityOverride !== undefined){
      return Math.max(0, Math.min(100, Math.round(t.priorityOverride)));
    }
    const imp = t && t.impact ? t.impact : 3;
    const exe = t && t.executable ? t.executable : 3;
    return Math.round(35 * imp / 5 + 25 * exe / 5 + 40 * Logic.urgency(t && t.deadline, today) / 100);
  };

  const ST_COMP = { todo: 0, doing: 50, done: 100 };
  Logic.subComp = function(st){ return ST_COMP[st] !== undefined ? ST_COMP[st] : 0; };

  // 总估算(分钟)与总进度(0..100)
  Logic.totalEstimate = function(t){
    if(!t || !Array.isArray(t.subtasks)) return 0;
    return t.subtasks.reduce(function(s, x){ return s + (Number(x.estimateMinutes) || 0); }, 0);
  };
  Logic.progress = function(t){
    if(!t) return 0;
    if(t.status === 'done') return 100;
    const subs = Array.isArray(t.subtasks) ? t.subtasks : [];
    if(subs.length){
      let w = 0, tot = 0;
      subs.forEach(function(x){
        const e = Number(x.estimateMinutes) || 0;
        tot += e; w += e * Logic.subComp(x.status);
      });
      if(tot === 0) return 0;
      return Math.round(w / tot);
    }
    const o = Number(t.progressOverride);
    return (o === o && o >= 0) ? Math.min(100, Math.round(o)) : 0;
  };

  Logic.newTask = function(projectId){
    return {
      id: Logic.genId(), name: '', description: '', status: 'next', deadline: null,
      impact: 3, executable: 3, priorityOverride: null, progressOverride: null,
      subtasks: [], log: [], sectionId: null,
      createdAt: Date.now(), updatedAt: Date.now()
    };
  };
  Logic.newProject = function(){
    return { id: Logic.genId(), name: '', color: '#6366f1', archived: false, sections: [], tasks: [], createdAt: Date.now(), updatedAt: Date.now() };
  };

  Logic.touch = function(obj){ if(obj) obj.updatedAt = Date.now(); };

  // 状态变更/截止变更等自动写时间线
  Logic.addLog = function(t, text, kind){
    if(!t) return;
    if(!Array.isArray(t.log)) t.log = [];
    t.log.unshift({ id: Logic.genId(), at: Date.now(), text: text, kind: kind || 'note' });
    if(t.log.length > 200) t.log.length = 200;
  };

  // v1 -> v2 迁移
  Logic.migrate = function(v1){
    const projects = [];
    const dirs = (v1 && Array.isArray(v1.directions)) ? v1.directions : [];
    dirs.forEach(function(d){
      const p = {
        id: d.id || Logic.genId(), name: d.name || '未命名方向',
        color: d.color || '#6366f1', archived: false,
        sections: (Array.isArray(d.sections) ? d.sections : []).map(function(s){ return { id: s.id, name: s.name }; }),
        tasks: [], createdAt: d.createdAt || Date.now(), updatedAt: d.updatedAt || Date.now()
      };
      const topics = Array.isArray(d.topics) ? d.topics : [];
      topics.forEach(function(t){
        const stMap = { now: 'now', delegate: 'waiting', incubate: 'next' };
        const map3 = function(v){ return v === 'high' ? 4 : (v === 'low' ? 2 : 3); };
        let desc = t.description || '';
        if(t.notes){ desc = desc ? (desc + '\n\n' + t.notes) : t.notes; }
        const task = {
          id: t.id || Logic.genId(), name: t.name || '未命名课题',
          description: desc, status: stMap[t.status] || 'next', deadline: null,
          impact: (t.impact === null || t.impact === undefined) ? 3 : map3(t.impact),
          executable: (t.executable === null || t.executable === undefined) ? 3 : map3(t.executable),
          priorityOverride: null, progressOverride: null,
          subtasks: [], log: [], sectionId: t.sectionId || null,
          createdAt: t.createdAt || Date.now(), updatedAt: t.updatedAt || Date.now()
        };
        p.tasks.push(task);
      });
      projects.push(p);
    });
    return { schemaVersion: 2, updatedAt: Date.now(), projects: projects };
  };

  Logic.sampleData = function(){
    const mk = function(proj, name, status, deadline, imp, exe, subs){
      const t = Logic.newTask(proj.id); t.name = name; t.status = status; t.deadline = deadline;
      t.impact = imp; t.executable = exe;
      t.subtasks = (subs || []).map(function(s){
        return { id: Logic.genId(), name: s[0], estimateMinutes: s[1], status: s[2] || 'todo', note: '' };
      });
      return t;
    };
    const p1 = Logic.newProject(); p1.name = '示例项目 A(液滴类)'; p1.color = '#4f46e5';
    p1.sections = [{ id: 's1', name: '自己做' }, { id: 's2', name: '合作' }];
    const d = Logic.daysUntil.bind(Logic);
    const inDays = function(n){ const x = new Date(); x.setDate(x.getDate()+n); return x.getFullYear()+'-'+Logic.pad2(x.getMonth()+1)+'-'+Logic.pad2(x.getDate()); };
    p1.tasks.push(mk(p1, '示例任务:回复审稿意见', 'now', inDays(2), 4, 5,
      [['通读意见并分类', 60, 'done'], ['补对比图', 120, 'doing'], ['写回复信', 180, 'todo']]));
    p1.tasks.push(mk(p1, '示例任务:冷表面数据整理', 'next', inDays(6), 3, 4, [['导出算例', 90, 'todo']]));
    p1.tasks.push(mk(p1, '示例任务:文献综述', 'someday', null, 2, 3));
    p1.tasks[1].sectionId = 's1';
    const p2 = Logic.newProject(); p2.name = '示例项目 B(专利类)'; p2.color = '#d97706';
    p2.tasks.push(mk(p2, '示例任务:专利交底书初稿', 'next', inDays(12), 4, 3, [['画流程图', 120, 'doing'], ['写权利要求', 180, 'todo']]));
    return { schemaVersion: 2, updatedAt: Date.now(), projects: [p1, p2] };
  };

  root.Logic = Logic;
  if(typeof module !== 'undefined' && module.exports){ module.exports = Logic; }
})(typeof window !== 'undefined' ? window : globalThis);
