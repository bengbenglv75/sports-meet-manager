/* ============================================================
 * domain.js — 领域逻辑层（纯函数，无第三方依赖，便于随时修改）
 * 负责：校验 / 号码编排 / 人数统计 / 分组 / 晋级 / 计分 / 破纪录 / 纪录查询 / 导出 / 打印
 * ============================================================ */
(function (global) {
  'use strict';

  var Domain = {};

  /* ---------- 通用工具 ---------- */
  function uid(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  Domain.uid = uid;
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function byId(arr, id) { for (var i = 0; i < arr.length; i++) if (arr[i] && arr[i].id === id) return arr[i]; return null; }
  Domain.byId = byId;
  // §6.124：纪录按运动会名称各自独立。旧版本纪录没有 meetName 字段，视为属于当前运动会（兜底不丢历史数据）。
  function recordForMeet(r, meetName) {
    return !!r && (!r.meetName || r.meetName === meetName);
  }
  Domain.recordForMeet = recordForMeet;
  // 随机抽签（Fisher-Yates）。用于竞赛分组与道次/顺序的随机分配（预赛标准做法）。
  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  Domain.shuffle = shuffle;

  // 单位方向：track 时间越小越好；field 距离/分数越大越好
  function betterIsLower(unit) { return unit === 's' || unit === 'time'; }

  // 临场状态：弃权/取消的成绩不参与排名与计分
  var EXCLUDED_STATUSES = ['弃权', '取消'];
  function entryStatusMap(heats) {
    var map = {}; // heatId -> {athleteId:true}
    (heats || []).forEach(function (h) {
      (h.entries || []).forEach(function (en) {
        if (EXCLUDED_STATUSES.indexOf(en.status) >= 0) { (map[h.id] = map[h.id] || {})[en.athleteId] = true; }
      });
    });
    return map;
  }
  // 按竞赛类别计算每组容量（接力队伍级在 Phase2 处理）
  // 从项目名解析米数（如「200米」「110米栏」「4×100米接力」-> 200 / 110 / 100）
  function eventMeters(name) {
    var mm = /(\d+(?:\.\d+)?)\s*米/.exec(String(name || ''));
    return mm ? parseFloat(mm[1]) : Infinity;
  }
  // 取某径赛项目每组应使用的道次数：直道项目用 直道数量，弯道项目（含接力）用 弯道数量；田赛无道次返回 null
  // 抢道（不分道）径赛：无道次，按「顺序 1..N」排列（如 1000米、1500米）
  Domain.isNonLaneEvent = function (ev) { return !!(ev && ev.type === 'track' && ev.category === '抢道'); };
  Domain.lanesForEvent = function (meet, ev) {
    if (!ev || ev.type === 'field') return null;
    if (ev.category === '直道') return (meet && meet.straightLanes) || 8;
    if (ev.category === '接力') return Math.max(4, Math.min(8, (meet && meet.curveLanes) || 8));
    if (ev.category === '抢道') return null; // 抢道项目无道次：按 顺序 1..N 排列，不分配道次
    if (ev.category === '分道' || ev.category === '弯道') return (meet && meet.curveLanes) || 8;
    // 未显式指定竞赛类别：按距离推断（100米及以内直道，其余弯道；接力已处理）
    var dist = eventMeters(ev.name);
    if (isFinite(dist) && dist <= 100) return (meet && meet.straightLanes) || 8;
    return (meet && meet.curveLanes) || 8;
  };

  // 中文数字（0~99）→ 阿拉伯数字。例：十七→17、十三→13、二十三→23、十→10、一→1
  function cnToNum(cn) {
    if (!cn) return '';
    cn = String(cn).trim();
    if (/^\d+$/.test(cn)) return cn;
    var digits = { '零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
    if (cn === '十') return '10';
    var idx = cn.indexOf('十');
    if (idx >= 0) {
      var pre = cn.slice(0, idx), post = cn.slice(idx + 1);
      var tens = pre === '' ? 1 : (digits[pre] || 0);
      var ones = post === '' ? 0 : (digits[post] || 0);
      return String(tens * 10 + ones);
    }
    var r = '';
    for (var i = 0; i < cn.length; i++) { if (digits[cn[i]] !== undefined) r += digits[cn[i]]; }
    return r;
  }

  // 代表队全称 → 紧凑简称（仅在未显式登记 shortName 时使用）。
  // 例：高一、十七班 → 高一.17；高二、一、十三班 → 高二.1/13；高三2班 → 高三.2；兖州区第一中学代表队 → 兖州区第一中学
  Domain.shortTeamName = function (name) {
    if (!name) return '';
    var s = String(name).trim();
    if (!s) return '';
    s = s.replace(/代表队$|代表$|队$/, '');          // 去掉常见的「代表队/代表/队」后缀
    var parts = s.split(/[、，,\s（）()·•]/).filter(function (x) { return x; });
    var grade = '', classes = [];
    parts.forEach(function (part) {
      var gm = part.match(/^(高一|高二|高三|初一|初二|初三|七年级|八年级|九年级|一年级|二年级|三年级|四年级|五年级|六年级|小一|小二|小三|小四|小五|小六)/);
      if (gm) {
        grade = gm[1].replace(/年级$/, '');           // 高一年级 → 高一
        var rest = part.slice(gm[1].length).replace(/班$/, '').replace(/[（）()]/g, '');
        var c = cnToNum(rest); if (c) classes.push(c);
      } else if (/班$/.test(part) || /[一二三四五六七八九十百千零\d]/.test(part)) {
        var c2 = cnToNum(part.replace(/班$/, '')); if (c2) classes.push(c2);
      }
    });
    // 去重（如「初三（2）班」拆分后 2 会出现两次）
    var uniq = []; classes.forEach(function (v) { if (uniq.indexOf(v) < 0) uniq.push(v); });
    if (grade && uniq.length) return grade + '.' + uniq.join('/');
    return s.trim();
  };

  // 代表队简称：优先用登记的「简称」，未登记时自动压缩全称。用于竞赛分组/成绩公告等空间有限的表格。
  Domain.teamShort = function (team) {
    if (!team) return '';
    var s = team.shortName;
    if (s && String(s).trim()) return String(s).trim();
    return Domain.shortTeamName(team.name) || team.name || '';
  };

  // 按"录取人数"派生记分规则：第1名 n+1，之后第k名 n+1-k（n=录取人数）。
  // 例：n=6 → [7,5,4,3,2,1]；n=8 → [9,7,6,5,4,3,2,1]。
  Domain.computeScoringRule = function (n) {
    n = Number(n) || 0;
    if (n <= 0) return [];
    var arr = [];
    for (var k = 1; k <= n; k++) arr.push(k === 1 ? n + 1 : n + 1 - k);
    return arr;
  };
  Domain.scoringRuleFor = function (meet) { return Domain.computeScoringRule(meet && meet.scorePlaces || 0); };

  // 比赛类型（竞赛类别）默认值：按项目名与类型推断
  // 100米及以下→直道；200米~800米→分道；1500米及以上→抢道；接力→接力；田赛按距离/计数给默认值。
  Domain.defaultCategoryFor = function (name, type) {
    name = String(name || '');
    if (type !== 'track') {
      // 田赛按成绩计量方式细分：高度（跳高/撑杆跳）、个数（引体/仰卧等计数）、远度（跳/投/掷类距离）、其他
      if (/(跳高|撑杆|撑竿|杆跳)/.test(name)) return '高度';
      if (/(引体|仰卧|俯卧|个数|数量|跳绳|计数)/.test(name)) return '个数';
      if (/(跳远|三级|跳|投|掷|铅球|标枪|铁饼|实心球|远度|沙坑)/.test(name)) return '远度';
      return '其他';
    }
    if (/接力/.test(name)) return '接力';
    var m = eventMeters(name);
    if (isFinite(m)) {
      if (m <= 100) return '直道';
      if (m <= 800) return '分道';
      return '抢道';
    }
    return '分道';
  };
  function heatCap(meet, ev) {
    if (ev && ev.category === '接力') return Domain.lanesForEvent(meet, ev) || 8; // 接力按弯道道次数分组，与 generateHeats 一致
    if (ev && ev.type === 'field') return 12;
    if (Domain.isNonLaneEvent(ev)) return 15; // 抢道（不分道）：不超15人一组；超15人按最多15人一组均分
    return Domain.lanesForEvent(meet, ev) || 8;
  }
  // 按报名人数与跑道数量估算应分几组（与生成分组的容量一致）：组数 = ceil(人数 / 每组道次)
  // 田赛统一为一组比赛（无论人数多少），故固定返回 1。
  Domain.suggestGroupCount = function (meet, ev, count) {
    if (!count || count <= 0) return 0;
    if (ev && ev.type === 'field') return 1;
    return Math.ceil(count / heatCap(meet, ev));
  };

  // §6.77：赛次链按「项目 × 子组」独立设置。
  // ev.rounds 保留为项目默认链（旧数据 / 未单独设置的子组用它）；
  // ev.roundsBySubGroup[sgId] 是该子组的覆盖链，缺省或为空时回退默认链。
  // 全链路（校验、编排、分组生成、晋级、打印、成绩录入）统一经本函数解析，不再直读 ev.rounds。
  Domain.roundsFor = function (ev, subGroupId) {
    if (!ev) return [];
    var ov = (ev.roundsBySubGroup && subGroupId) ? ev.roundsBySubGroup[subGroupId] : null;
    return (ov && ov.length ? ov : ev.rounds) || [];
  };

  // 某赛次的理论参赛人数：预赛/复赛按报名总人数；决赛按录取人数（封顶报名总人数）。
  // 单一赛次（仅决赛）即整场，按总人数处理。用于「日程安排」按赛次分别估算人数与组数。
  // §6.77：多传一个 subGroupId，按该子组自己的赛次链判断（旧调用不传时回退项目默认链）。
  Domain.roundParticipantCount = function (meet, ev, roundIndex, total, subGroupId) {
    var rounds = Domain.roundsFor(ev, subGroupId);
    if (rounds.length <= 1) return total;
    var r = rounds[roundIndex];
    if (r && r.kind === '决赛') {
      if (ev && ev.category === '接力') {
        // 接力决赛人数 = 上一轮「录取队数」（团体按队计，与 scorePlaces 无关）
        var prev = rounds[roundIndex - 1];
        var rq = (prev && prev.qualifierCount) || 0;
        return rq > 0 ? Math.min(rq, total) : total;
      }
      var q = (meet && meet.scorePlaces) || 0;
      return q > 0 ? Math.min(q, total) : total;
    }
    return total;
  };

  // 成绩字符串 -> 数值（用于比较/排序）。time 形如 "1:05.32" 转秒；"12.34" 直接转；去掉单位字符
  function valueToNumber(str, unit) {
    if (str == null) return null;
    var s = String(str).trim().replace(/[^\d:.\-]/g, '');
    if (s === '' || s === '-') return null;
    if (betterIsLower(unit) && s.indexOf(':') >= 0) {
      var p = s.split(':');
      var sec = 0;
      for (var i = 0; i < p.length; i++) sec = sec * 60 + parseFloat(p[i]);
      return sec;
    }
    var n = parseFloat(s);
    return isNaN(n) ? null : n;
  }
  Domain.valueToNumber = valueToNumber;

  // 加载 SheetJS：index.html 已同步引入本地 libs/xlsx.full.min.js（离线可用）；
  // 优先用本地已加载的 XLSX（挂在 window/globalThis 上），万一本地缺失再回退 CDN（需联网）。
  var xlsxPromise = null;
  function resolveXLSX() {
    if (typeof XLSX !== 'undefined' && XLSX) return XLSX;
    if (typeof window !== 'undefined' && window.XLSX) return window.XLSX;
    if (typeof globalThis !== 'undefined' && globalThis.XLSX) return globalThis.XLSX;
    if (typeof global !== 'undefined' && global.XLSX) return global.XLSX;
    return null;
  }
  Domain.loadXlsx = function () {
    var existing = resolveXLSX();
    if (existing) return Promise.resolve(existing);
    if (xlsxPromise) return xlsxPromise;
    xlsxPromise = new Promise(function (resolve, reject) {
      if (typeof document === 'undefined') { reject(new Error('SheetJS 不可用')); return; }
      var s = document.createElement('script');
      s.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
      s.onload = function () { var x = resolveXLSX(); x ? resolve(x) : reject(new Error('SheetJS 加载失败')); };
      s.onerror = function () { reject(new Error('SheetJS 加载失败（离线将无法处理 .xlsx，请用 CSV）')); };
      document.head.appendChild(s);
    });
    return xlsxPromise;
  };

  /* ============================================================
   * 1. 运动会初始设置（MeetConfig）
   * ============================================================ */

  // 默认基础常用项目：新运动会初始化时自动预置（含个人项目与接力等团体项目）
  // 既作为新会默认清单，也取代原先的「常用项目库」勾选入口。
  var DEFAULT_EVENT_PRESETS = [
    { name: '50米', type: 'track', unit: 's' },
    { name: '60米', type: 'track', unit: 's' },
    { name: '100米', type: 'track', unit: 's' },
    { name: '200米', type: 'track', unit: 's' },
    { name: '400米', type: 'track', unit: 's' },
    { name: '800米', type: 'track', unit: 's' },
    { name: '1000米', type: 'track', unit: 's' },
    { name: '1500米', type: 'track', unit: 's' },
    { name: '3000米', type: 'track', unit: 's' },
    { name: '5000米', type: 'track', unit: 's' },
    { name: '跳远', type: 'field', unit: 'm' },
    { name: '跳高', type: 'field', unit: 'm' },
    { name: '三级跳远', type: 'field', unit: 'm' },
    { name: '铅球', type: 'field', unit: 'm' },
    { name: '标枪', type: 'field', unit: 'm' },
    { name: '立定三级跳', type: 'field', unit: 'm' },
    { name: '引体向上', type: 'field', unit: '次' },
    { name: '4×100米接力', type: 'track', unit: 's', category: '接力' },
    { name: '4×400米接力', type: 'track', unit: 's', category: '接力' }
  ];
  Domain.DEFAULT_EVENT_PRESETS = DEFAULT_EVENT_PRESETS;
  // 由默认清单生成完整赛事对象（含 id、系数、赛次、竞赛类别）
  Domain.defaultEvents = function () {
    return DEFAULT_EVENT_PRESETS.map(function (p) {
      var rounds = p.type === 'track'
        ? [{ kind: '预赛', qualifierCount: 8 }, { kind: '决赛' }]
        : [{ kind: '决赛' }];
      return {
        id: Domain.uid('ev'),
        name: p.name,
        type: p.type,
        unit: p.unit,
        coefficient: 1,
        category: p.category || Domain.defaultCategoryFor(p.name, p.type),
        rounds: rounds
      };
    });
  };
  Domain.emptyMeet = function () {
    return {
      name: '', location: '', startDate: '', endDate: '',
      groups: [], events: Domain.defaultEvents(), venues: [], timeUnits: [],
      recordsBonus: { enabled: false, points: 5 },
      teamScore: { enabled: true, mode: 'combined', categories: [] },
      relays: {},
      straightLanes: 8, // 直道数量（道）：用于 100米及以内直道径赛每组道次
      curveLanes: 8,    // 弯道数量（道）：用于 200米及以上弯道径赛、接力每组道次
      scorePlaces: 8,   // 录取人数：总分取前 N 名计分（记分规则据此派生）
      maxEventsPerAthlete: 0, // §6.91：每人限报项数（0=不限），全赛会统一
      entryLimitPerEvent: 0 // 每项目限报人数（0=不限），超过则在导入报名单时提示
    };
  };

  // §6.91：每人限报项数由子组级上移为全赛会统一字段。旧数据没有 meet.maxEventsPerAthlete，
  // 回退取各子组 maxEventsPerAthlete 的最大值（兼容旧配置，无需迁移）；新数据一律读全局字段。
  Domain.maxEventsPerAthlete = function (meet) {
    var m = meet || {};
    if (m.maxEventsPerAthlete != null) return Number(m.maxEventsPerAthlete) || 0;
    var max = 0;
    Domain.allSubGroups(m).forEach(function (s) {
      var v = Number(s.maxEventsPerAthlete || 0);
      if (v > max) max = v;
    });
    return max;
  };

  Domain.validateMeet = function (meet) {
    var errors = [];
    if (!meet.name || !meet.name.trim()) errors.push('请填写比赛名称');
    if (!meet.location || !meet.location.trim()) errors.push('请填写比赛地点');
    if (meet.groups.length === 0) errors.push('至少设置一个组别（如甲组/乙组）');
    meet.groups.forEach(function (g) {
      if (!g.name.trim()) errors.push('存在未命名的大组');
      if (g.children.length === 0) errors.push('大组「' + g.name + '」下至少需要一个子组');
      g.children.forEach(function (sg) { if (!sg.name.trim()) errors.push('存在未命名的子组'); });
    });
    if (meet.events.length === 0) errors.push('至少设置一个比赛项目');
    meet.events.forEach(function (e) {
      if (!e.name.trim()) errors.push('存在未命名项目');
      var checkRounds = function (rs, label) {
        if (!rs || !rs.length) { errors.push(label + '未设置赛次'); return; }
        if (rs[rs.length - 1].kind !== '决赛') errors.push(label + '最后一个赛次必须是「决赛」');
        rs.forEach(function (r) {
          if (r.kind !== '决赛' && (!r.qualifierCount || r.qualifierCount < 1)) errors.push(label + '的「' + r.kind + '」需设置录取人数');
        });
      };
      // §6.77：项目默认链与每个子组的单独链都要合法，避免「女子预赛+决赛 / 男子仅决赛」时漏校验。
      checkRounds(e.rounds, '项目「' + e.name + '」');
      if (e.roundsBySubGroup) Object.keys(e.roundsBySubGroup).forEach(function (sgId) {
        checkRounds(Domain.roundsFor(e, sgId), '项目「' + e.name + '」的单独赛次（子组 ' + sgId + '）');
      });
    });
    if (meet.timeUnits.length === 0) errors.push('请至少添加一个时间单元（如第1天 上午）');
    meet.timeUnits.forEach(function (t) {
      if (!t.name.trim() || !t.date || !t.startTime || !t.endTime) errors.push('时间单元「' + (t.name || '?') + '」信息不完整');
    });
    return { ok: errors.length === 0, errors: errors };
  };

  // 派生「项目×子组」可报名组合
  Domain.deriveCombos = function (meet) {
    var combos = [];
    var allSG = Domain.allSubGroups(meet);
    meet.events.forEach(function (e) {
      allSG.forEach(function (sg) {
        combos.push({ eventId: e.id, subGroupId: sg.id });
      });
    });
    return combos;
  };
  Domain.allSubGroups = function (meet) {
    var list = [];
    meet.groups.forEach(function (g) { g.children.forEach(function (sg) { list.push(sg); }); });
    return list;
  };
  // 某项目「适用子组」集合：
  // - 个别项目（非接力）默认全子组参与，沿用历史行为；
  // - 团体项目（接力）支持按「大组」范围选派：ev.groupIds 为空/未设 = 适用全部大组（兼容旧数据）；
  //   ev.groupIds 非空 = 仅取这些大组下的子组参赛/统计/编排。
  Domain.subGroupIdsForEvent = function (meet, ev) {
    if (!ev || !ev.groupIds || !ev.groupIds.length) return Domain.allSubGroups(meet).map(function (s) { return s.id; });
    var set = {};
    (meet.groups || []).forEach(function (g) {
      if (ev.groupIds.indexOf(g.id) >= 0) (g.children || []).forEach(function (sg) { set[sg.id] = true; });
    });
    return Object.keys(set);
  };

  /* §6.81 团建项目：teamKind === 'team'。
     与接力(teamEvent + category='接力')的区别：团建**无子组、不分男女**，整代表队参赛，
     以「适用大组」为唯一比赛与计分单位（选了高一 / 高二，就各出一组、各排一次名次、各记一分榜）。
     为了不改变全系统以 subGroupId 为聚合键的链路（分组、录分、计分、奖牌、打印），
     团建直接把**大组 id 当作虚拟子组键**存进 heat / score；计分类别的 scope 同时纳入大组 id（见 effectiveCategories）。
     旧数据没有 teamKind 时所有 helper 回退原语义，零迁移。 */
  Domain.isTeamBuild = function (ev) { return !!(ev && ev.teamKind === 'team'); };
  // 团建适用大组 id；groupIds 空/未设 = 全部大组（与团体项目同口径）。非团建返回 null。
  Domain.teamBuildGroupIds = function (meet, ev) {
    if (!Domain.isTeamBuild(ev)) return null;
    var ids = (ev && ev.groupIds && ev.groupIds.length) ? ev.groupIds : (meet.groups || []).map(function (g) { return g.id; });
    return ids.filter(function (id) { return (meet.groups || []).some(function (g) { return g.id === id; }); });
  };
  // 项目比赛单位 id：团建 = 大组 id（虚拟子组键）；接力 = 适用子组；个人 = 全部子组。
  Domain.unitIdsForEvent = function (meet, ev) {
    if (Domain.isTeamBuild(ev)) return Domain.teamBuildGroupIds(meet, ev) || [];
    if (ev && ev.category === '接力') return Domain.subGroupIdsForEvent(meet, ev);
    return Domain.allSubGroups(meet).map(function (s) { return s.id; });
  };
  // 比赛单位显示名：大组 id（团建）显示大组名，子组 id 显示子组名，未匹配回退 id。
  Domain.unitNameOf = function (meet, id) {
    var g = (meet.groups || []).filter(function (x) { return x.id === id; })[0];
    if (g) return g.name;
    var sg = Domain.allSubGroups(meet).filter(function (x) { return x.id === id; })[0];
    return sg ? sg.name : (id || '');
  };
  // 某大组下参赛的代表队 id：把该大组**全部子组**的队员合并去重，即「整队参赛、不分男女」。
  // 团建不依赖个人报名（报名单里的团体项目已被忽略），只要队里有人属于该大组即可。
  Domain.teamBuildTeamIds = function (meet, athletes, gid) {
    var g = (meet.groups || []).filter(function (x) { return x.id === gid; })[0];
    if (!g) return [];
    var sgIds = (g.children || []).map(function (sg) { return sg.id; });
    var seen = {}, out = [];
    (athletes || []).forEach(function (a) {
      if (a.teamId && sgIds.indexOf(a.subGroupId) >= 0 && !seen[a.teamId]) { seen[a.teamId] = true; out.push(a.teamId); }
    });
    return out;
  };

  /* ============================================================
   * 2. 代表队名单（解析 / 校验 / 模板）
   * ============================================================ */
  // 把 .xlsx / .csv 文件解析为 {rows:[{代表队,姓名,子组,号码,报名项目,备注}], headers}
  Domain.readRosterFile = function (file) {
    return new Promise(function (resolve, reject) {
      var name = file.name.toLowerCase();
      var reader = new FileReader();
      reader.onload = function (ev) {
        try {
          if (name.endsWith('.csv')) {
            resolve({ rows: Domain.csvToObjects(ev.target.result), from: 'csv' });
          } else if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
            Domain.loadXlsx().then(function (XLSX) {
              var wb = XLSX.read(ev.target.result, { type: 'array' });
              var ws = wb.Sheets[wb.SheetNames[0]];
              var rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
              resolve({ rows: rows, from: 'xlsx' });
            }).catch(reject);
          } else { reject(new Error('仅支持 .csv / .xlsx 文件')); }
        } catch (e) { reject(e); }
      };
      reader.onerror = function () { reject(new Error('文件读取失败')); };
      if (name.endsWith('.csv')) reader.readAsText(file, 'utf-8');
      else reader.readAsArrayBuffer(file);
    });
  };

  // 读取工作簿的全部工作表（支持单个文件含多个报名表），csv 视为单表
  Domain.readRosterWorkbook = function (file) {
    return new Promise(function (resolve, reject) {
      var name = file.name.toLowerCase();
      var reader = new FileReader();
      reader.onload = function (ev) {
        try {
          if (name.endsWith('.csv')) {
            resolve({ fileName: file.name, sheets: [{ name: file.name.replace(/\.[^.]+$/, ''), rows: Domain.csvToObjects(ev.target.result) }], from: 'csv' });
          } else if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
            Domain.loadXlsx().then(function (XLSX) {
              var wb = XLSX.read(ev.target.result, { type: 'array' });
              var sheets = wb.SheetNames.map(function (sn) {
                var ws = wb.Sheets[sn];
                return {
                  name: sn,
                  rows: XLSX.utils.sheet_to_json(ws, { defval: '' }),
                  // 原始二维数组：报名包（勾选矩阵）不是「首行表头」结构，需按固定坐标解析
                  aoa: XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false })
                };
              });
              resolve({ fileName: file.name, sheets: sheets, from: 'xlsx' });
            }).catch(reject);
          } else { reject(new Error('仅支持 .csv / .xlsx / .xls 文件')); }
        } catch (e) { reject(e); }
      };
      reader.onerror = function () { reject(new Error('文件读取失败')); };
      if (name.endsWith('.csv')) reader.readAsText(file, 'utf-8');
      else reader.readAsArrayBuffer(file);
    });
  };

  Domain.csvToObjects = function (text) {
    var lines = text.replace(/\r/g, '').split('\n').filter(function (l) { return l.trim() !== ''; });
    if (lines.length === 0) return [];
    function splitLine(line) {
      var out = [], cur = '', q = false;
      for (var i = 0; i < line.length; i++) {
        var c = line[i];
        if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
        else if (c === ',' && !q) { out.push(cur); cur = ''; }
        else cur += c;
      }
      out.push(cur); return out;
    }
    var headers = splitLine(lines[0]).map(function (h) { return h.trim(); });
    return lines.slice(1).map(function (line) {
      var cells = splitLine(line), obj = {};
      headers.forEach(function (h, i) { obj[h] = (cells[i] || '').trim(); });
      return obj;
    });
  };

  // §6.98：性别口径工具。优先取子组显式 gender（男/女）；旧数据无 gender 时按子组名称兜底，
  // 仍取不到则返回空串（归为「未分性别」独立一桶，不误拦旧数据）。与 §6.75 界面性别兜底同口径。
  function genderKeyOf(sg) {
    if (!sg) return '';
    var g = String(sg.gender || '').trim();
    if (g === '男' || g === '女') return g;
    var nm = String(sg.name || '');
    if (nm.indexOf('女') >= 0) return '女';
    if (nm.indexOf('男') >= 0) return '男';
    return '';
  }

  // 报名限报校验。口径（§6.91 起，§6.98 修订）：
  //  - 每人限报项：全赛会统一 meet.maxEventsPerAthlete（旧数据回退各子组最大值），0=不限；
  //  - 每队每项目限报人数：按「代表队 × 项目 × 性别」累计，男女各算各的，取 meet.entryLimitPerEvent（0=不限）。
  //    旧版此值是「全赛会按子组统计」，已按用户要求改为按队口径，字段名保留以兼容旧数据。
  Domain.validateRegistrationLimits = function (meet, athletes, teams) {
    var errors = [], sgMap = {}, teamMap = {}, evMap = {};
    Domain.allSubGroups(meet).forEach(function (s) { sgMap[s.id] = s; });
    (teams || []).forEach(function (t) { teamMap[t.id] = t; });
    (meet.events || []).forEach(function (e) { evMap[e.id] = e; });
    var maxPer = Domain.maxEventsPerAthlete(meet);
    athletes.forEach(function (a) {
      var sg = sgMap[a.subGroupId];
      var cnt = (a.registeredEventIds || []).length;
      if (maxPer > 0 && cnt > maxPer) {
        errors.push(a.name + '（' + (sg ? sg.name : '') + '）报名 ' + cnt + ' 项，超过每人限报 ' + maxPer + ' 项');
      }
    });
    var perTeamLimit = Number(meet.entryLimitPerEvent || 0);
    if (perTeamLimit > 0) {
      // §6.98：计数键加入性别（男女各算各的名额），性别取子组 gender，缺失按名称兜底。
      var byTeamEvent = {}, order = [];
      athletes.forEach(function (a) {
        var gd = genderKeyOf(sgMap[a.subGroupId]);
        (a.registeredEventIds || []).forEach(function (eid) {
          var k = a.teamId + '\u0001' + eid + '\u0001' + gd;
          if (!byTeamEvent[k]) { byTeamEvent[k] = { teamId: a.teamId, eventId: eid, gender: gd, count: 0 }; order.push(k); }
          byTeamEvent[k].count++;
        });
      });
      order.forEach(function (k) {
        var it = byTeamEvent[k];
        if (it.count > perTeamLimit) {
          var tn = teamMap[it.teamId] ? teamMap[it.teamId].name : it.teamId;
          var en = evMap[it.eventId] ? evMap[it.eventId].name : it.eventId;
          var gdTxt = it.gender ? (it.gender + '组') : '未分性别';
          errors.push('代表队「' + tn + '」' + gdTxt + '项目「' + en + '」报名 ' + it.count + ' 人，超过每队每项目限报 ' + perTeamLimit + ' 人（男女分别计算）');
        }
      });
    }
    return { ok: errors.length === 0, errors: errors };
  };

  // 由项目名称推断赛事类型/单位/类别（用于自动补建）
  function detectEventType(name) {
    var n = String(name || '').trim();
    var cat = '', type = 'field', unit = 'm';
    if (/接力/.test(n) || /^[0-9][*×xX]?[0-9]*\s*米$/.test(n) && /4[*×xX]/.test(n)) {
      cat = '接力'; type = 'track'; unit = 's';
    } else if (/(100|200|400|800|1000|1500|3000|5000)\s*米|米跑|竞走/.test(n)) {
      type = 'track'; unit = 's';
    } else if (/^[0-9]+\s*米$/.test(n)) { // 其余纯距离（如50米）按径赛计秒处理
      type = 'track'; unit = 's';
    } else if (/(跳高|跳远|三级|铅球|标枪|铁饼|实心球|远度|投掷)/.test(n)) {
      type = 'field'; unit = 'm';
    } else if (/(引体|仰卧|俯卧|个数|次|数量)/.test(n)) {
      type = 'field'; unit = '次';
    } else if (/(米跑|跑|走)/.test(n)) {
      type = 'track'; unit = 's';
    } else {
      type = 'field'; unit = 'm';
    }
    return { type: type, unit: unit, category: Domain.defaultCategoryFor(name, type) };
  }
  Domain.detectEventType = detectEventType;

  // 从一行报名数据里取「代表队 / 单位」名称，兼容多种常见表头
  // 优先级：代表队 > 队名 > 单位全称 > 单位名称/单位名 > 单位 > 班级 > 队伍 > 队
  // 兜底：既无专门的单位列、又同时含「大组」与「班级」时，组合为「大组、班级」（如 高一、一班）
  function teamNameFromRow(r) {
    var name = (r['代表队'] || r['队名'] || r['单位全称'] || r['单位名称'] || r['单位名'] || r['单位'] || r['班级'] || r['队伍'] || r['队'] || '').trim();
    if (name) return name;
    var big = (r['大组'] || r['组别大类'] || r['年级'] || '').trim();
    var cls = (r['班级'] || '').trim();
    if (big && cls) return big + '、' + cls;
    return '';
  }
  Domain.teamNameFromRow = teamNameFromRow;

  // 从代表队名称中提取「大组」：如「高一、一班」→「高一」、「高二（1）班」→「高二」、
  // 「教工一队」（无分隔符）→「教工一队」。用于「按大组统计代表队数量」。
  Domain.bigGroupOfTeam = function (name) {
    var n = (name || '').trim();
    if (!n) return '未命名';
    var head = n.split(/[、，,·•\s（(]/)[0];
    return head || n;
  };

  // 代表队所属大组（§6.52）：优先读报名包落库的显式大组名数组（校际比赛一名对应一个大组时不再靠猜），
  // 旧数据没有该字段时回退到按队名首段猜测，保证兼容。一队跨多大组时返回多个名字。
  Domain.teamGroupNames = function (team) {
    if (team && team.groupNames && team.groupNames.length) return team.groupNames.slice();
    return [Domain.bigGroupOfTeam(team ? team.name : '')];
  };

  // 将解析行转换为 Team/Athlete，并校验
  // opts.autoConfig: 报名表中存在、但初始设置里缺失的项目/组别，自动补建（而非整行丢弃）
  Domain.buildRoster = function (rows, meet, existingTeams, existingAthletes, opts) {
    opts = opts || {};
    var autoConfig = !!opts.autoConfig;
    var errors = [], teams = clone(existingTeams || []), athletes = clone(existingAthletes || []);
    // 工作副本：autoConfig 模式下允许就地补建项目/组别，随后整体回写运动会设置
    var groups = clone(meet.groups || []);
    var events = clone(meet.events || []);
    // 子组索引改为「大组 + 子组」组合键（§6.52）：不同大组下同名子组（如高中组/初中组都有「男子组」）不再串。
    // 同时保留「空大组 + 子组名」的宽松索引，兼容不带「大组」列的旧报名模板。
    var subGroupByKey = {};
    function sgKey(big, sub) { return String(big || '').trim() + '\u0001' + String(sub || '').trim(); }
    groups.forEach(function (g) {
      g.children.forEach(function (sg) {
        subGroupByKey[sgKey(g.name, sg.name)] = sg;
        if (!subGroupByKey[sgKey('', sg.name)]) subGroupByKey[sgKey('', sg.name)] = sg;
      });
    });
    var eventByName = {};
    events.forEach(function (e) { eventByName[e.name.trim()] = e; });
    var addedEvents = [], addedSubGroups = [];
    function eachSG(cb) { groups.forEach(function (g) { g.children.forEach(function (sg) { cb(sg, g); }); }); }
    function allSGIds() { var ids = []; eachSG(function (sg) { ids.push(sg.id); }); return ids; }

    function ensureEvent(name) {
      var key = String(name).trim();
      if (eventByName[key]) return eventByName[key];
      if (!autoConfig) return null;
      var d = detectEventType(name);
      var e = { id: uid('ev'), name: name, type: d.type, unit: d.unit, coefficient: 1, category: d.category, rounds: [{ kind: '决赛', qualifierCount: 0 }] };
      events.push(e); eventByName[key] = e; addedEvents.push(e);
      return e;
    }
    function ensureSubGroup(name, bigName) {
      var key = String(name).trim();
      if (subGroupByKey[sgKey(bigName, key)]) return subGroupByKey[sgKey(bigName, key)];
      if (subGroupByKey[sgKey('', key)]) return subGroupByKey[sgKey('', key)];
      if (!autoConfig) return null;
      var gender = key.indexOf('女子') >= 0 ? '女' : (key.indexOf('男子') >= 0 ? '男' : '');
      var group = groups.filter(function (g) { return g.name.trim() === (bigName || '').trim(); })[0];
      if (!group) { group = { id: uid('gp'), name: bigName || '默认大组', children: [] }; groups.push(group); }
      var sg = { id: uid('sg'), name: name, gender: gender, maxEventsPerAthlete: 0 };
      group.children.push(sg);
      subGroupByKey[sgKey(bigName, key)] = sg;
      if (!subGroupByKey[sgKey('', key)]) subGroupByKey[sgKey('', key)] = sg;
      addedSubGroups.push(sg);
      return sg;
    }

    var teamByName = {};
    teams.forEach(function (t) { teamByName[t.name.trim()] = t; });
    var usedNumbers = {};
    athletes.forEach(function (a) { if (a.number) usedNumbers[a.number] = true; });

    var rowNo = 0;
    var unknownSG = {}, unknownEV = {}; // 汇总不存在的子组/项目，避免每行刷屏
    rows.forEach(function (r) {
      rowNo++;
      // 代表队别名：兼容「单位全称/单位名称/单位/班级/队伍/队」等常见表头
      var teamName = teamNameFromRow(r);
      var athName = (r['姓名'] || r['运动员'] || '').trim();
      // 组别别名：兼容「大组/子组/组别/分组」
      var bigName = (r['大组'] || r['组别大类'] || r['年级'] || '').trim();
      var subName = (r['子组'] || r['组别'] || r['分组'] || '').trim();
      var number = (r['号码'] || '').trim();
      // 项目列：支持单列「报名项目/项目」，或「项目1/项目2/项目3…」多列（学校总报名表常见）
      var evParts = [];
      evParts.push((r['报名项目'] || r['项目'] || '').trim());
      Object.keys(r).forEach(function (k) { if (/^项目\d+$/.test(k)) { var v = (r[k] || '').trim(); if (v) evParts.push(v); } });
      var eventsRaw = evParts.filter(function (x) { return x; }).join('；');
      var notes = (r['备注'] || '').trim();
      // 领队 / 教练：报名单按「代表队」整队填写，取该队首条非空值（字段缺失则视为无）
      var leader = (r['领队'] || '').trim();
      var coach = (r['教练'] || '').trim();
      if (!teamName) { errors.push('第' + rowNo + '行：缺少代表队'); return; }
      if (!athName) { errors.push('第' + rowNo + '行：缺少姓名'); return; }
      if (!subName) { errors.push('第' + rowNo + '行：缺少组别'); return; }
      var sg = subGroupByKey[sgKey(bigName, subName)] || subGroupByKey[sgKey('', subName)] || ensureSubGroup(subName, bigName);
      if (!sg) { unknownSG[subName] = true; return; }
      var eventIds = [], rawEventCount = 0;
      if (eventsRaw) {
        eventsRaw.split(/[、,，;；]/).forEach(function (en) {
          en = en.trim(); if (!en) return;
          rawEventCount++;
          if (/接力/.test(en)) return; // 接力为团体项目，由各代表队整队参赛，报名单中的接力项忽略不计
          var ev = eventByName[en] || ensureEvent(en);
          if (!ev) { unknownEV[en] = true; return; }
          if (eventIds.indexOf(ev.id) < 0) eventIds.push(ev.id);
        });
      }
      // §6.95：项目列全空的行不再丢弃——仍导入为运动员（registeredEventIds 为空），
      // 名单管理里可见并由「自动编排号码 / 导入后按单位编号」分到号码，方便临时补报或只报到的队员。
      // 仅含接力等团体项目、无个人项目的行同样导入（接力按整队参赛，不由个人报名驱动）。
      if (number) {
        if (usedNumbers[number] && usedNumbers[number] !== athName) errors.push('第' + rowNo + '行：号码 ' + number + ' 重复');
        usedNumbers[number] = athName;
      }
      var team = teamByName[teamName];
      if (!team) {
        team = { id: uid('tm'), name: teamName, shortName: (r['代表队简称'] || r['简称'] || r['队简称'] || '').trim(), leader: '', coach: '', groupNames: [] };
        teams.push(team); teamByName[teamName] = team;
      }
      // 显式落库各队自填的大组（校际比赛不再靠队名猜）；旧队伍对象补空数组以兼容。
      if (!team.groupNames) team.groupNames = [];
      if (bigName && team.groupNames.indexOf(bigName) < 0) team.groupNames.push(bigName);
      if (leader && !team.leader) team.leader = leader;
      if (coach && !team.coach) team.coach = coach;
      athletes.push({ id: uid('at'), teamId: teamByName[teamName].id, name: athName, number: number || '', subGroupId: sg.id, registeredEventIds: eventIds, notes: notes });
    });
    var unknownSGNames = Object.keys(unknownSG), unknownEVNames = Object.keys(unknownEV);
    if (unknownSGNames.length) errors.unshift('以下组别在「初始设置」中不存在，请先添加：' + unknownSGNames.join('、'));
    if (unknownEVNames.length) errors.unshift('以下项目在「初始设置」中不存在，请先添加：' + unknownEVNames.join('、'));
    var lim = Domain.validateRegistrationLimits(meet, athletes, teams);
    errors = errors.concat(lim.errors);

    // 保证运动员存储顺序：先按代表队（单位）出现顺序，队内按报名单行序。
    // 这样「名单管理」按导入顺序显示，且「按单位依次连续编号」得到干净的 1~N 序列。
    var teamIdx = {};
    teams.forEach(function (t, i) { teamIdx[t.id] = i; });
    var buckets = teams.map(function () { return []; });
    var rest = [];
    athletes.forEach(function (a) {
      var ti = teamIdx[a.teamId];
      if (ti != null) buckets[ti].push(a); else rest.push(a);
    });
    athletes = Array.prototype.concat.apply([], buckets.concat([rest]));

    return { teams: teams, athletes: athletes, errors: errors, ok: errors.length === 0, events: events, groups: groups, addedEvents: addedEvents, addedSubGroups: addedSubGroups };
  };

  // 将多个工作簿（多文件 / 多工作表）的报名数据合并解析为 Team / Athlete
  // books: [{ fileName, sheets:[{ name, rows }], from }]
  // opts.useSheetName: 工作表内未填写「代表队」列时，以工作表名称作为代表队
  Domain.buildRosterFromWorkbooks = function (books, meet, existingTeams, existingAthletes, opts) {
    opts = opts || {};
    var allRows = [], sources = [];
    books.forEach(function (bk) {
      bk.sheets.forEach(function (sh) {
        var rows = sh.rows;
        if (opts.useSheetName) {
          var hasTeam = rows.some(function (r) { return teamNameFromRow(r); });
          if (!hasTeam) rows = rows.map(function (r) { r = Object.assign({}, r); r['代表队'] = (bk.sheets.length > 1 ? sh.name : bk.fileName.replace(/\.[^.]+$/, '')); return r; });
        }
        var firstTeam = rows.length ? teamNameFromRow(rows[0]) : '';
        sources.push({ label: (bk.sheets.length > 1 ? (bk.fileName + ' / ' + sh.name) : bk.fileName), team: firstTeam, count: rows.length });
        allRows = allRows.concat(rows);
      });
    });
    var built = Domain.buildRoster(allRows, meet, existingTeams, existingAthletes, { autoConfig: opts.autoConfig });
    built.sources = sources;
    return built;
  };

  // 生成报名表模板（CSV 文本）；列与「下载模板(Excel)」保持一致（§6.67）。
  // 列：单位全称 / 简称 / 大组 / 组别 / 号码 / 姓名 / 项目1..N / 领队 / 教练；
  // 项目列数 N = max(3, 全赛会每人限报项数)（§6.91 由子组级上移为全局）。
  Domain.rosterTemplateCSV = function (meet) {
    meet = meet || {};
    var groups = meet.groups || [], events = meet.events || [], sgs = [];
    groups.forEach(function (g) { (g.children || []).forEach(function (sg) { sgs.push(sg); }); });
    var nProj = Math.max(3, Domain.maxEventsPerAthlete(meet));
    var headerCells = ['单位全称', '简称', '大组', '组别', '号码', '姓名'];
    for (var i = 1; i <= nProj; i++) headerCells.push('项目' + i);
    headerCells.push('领队', '教练');
    var g0 = groups[0], sg0 = sgs[0];
    var indEvs = events.filter(function (e) { return !Domain.packIsTeamEvent(e); });
    var ev0 = indEvs[0];
    var example = ['（示例）' + (g0 ? g0.name : '高一') + '1班', '示例1', g0 ? g0.name : '高一', sg0 ? sg0.name : '男子组', '101', '张三', ev0 ? ev0.name : '50米'];
    for (var k = 2; k <= nProj; k++) example.push('');
    example.push('领队姓名', '教练姓名');
    var header = headerCells.join(',');
    var exampleLine = example.map(function (c) { return /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; }).join(',');
    var projList = []; for (var j = 1; j <= nProj; j++) projList.push('项目' + j);
    return header + '\n' + exampleLine + '\n'
      + '说明：① 单位全称填代表队完整名称；② 简称≤4字且与各队不重复；③ 大组/组别按初始设置填写；'
      + '④ 个人项目在「' + projList.join('/') + '」依次填写本届项目名（如 ' + (ev0 ? ev0.name : '50米') + '），接力由整队参赛、个人无需填报；'
      + '⑤ 领队/教练按代表队填写（可留空）\n';
  };

  /* ============================================================
   * 2b. 分布式报名包（§6.52）：规则快照 / 填报包解析 / 汇总校验 / 完整报名表
   *     无服务器、跨校可用；规则只从「初始设置」导出，报名端不写死任何限报数字。
   * ============================================================ */
  Domain.PACK_MARK = 'smm-registration-pack';
  Domain.PACK_VERSION = 'RP1';
  Domain.SHORT_NAME_MAX = 4;

  function packHash(src) {
    var h = 0x811c9dc5;
    for (var i = 0; i < src.length; i++) { h ^= src.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
    return ('00000000' + h.toString(16)).slice(-8);
  }
  function packIsTeam(ev) {
    if (!ev) return false;
    if (ev.teamEvent === true) return true;
    if (ev.teamEvent === false) return false;
    return (ev.category || '') === '接力';
  }
  Domain.packIsTeamEvent = packIsTeam;
  function packCell(aoa, r, c) {
    if (!aoa || !aoa[r] || aoa[r][c] == null) return '';
    return String(aoa[r][c]).trim();
  }
  // 在 [rlo, rhi] 行内查找标签文本出现的位置（兼容抬头布局随版本变化）。
  function packFindLabel(aoa, labels, rlo, rhi) {
    for (var r = rlo; r <= rhi; r++) {
      var rowArr = aoa[r] || [];
      for (var c = 0; c < rowArr.length; c++) {
        var t = packCell(aoa, r, c);
        if (labels.indexOf(t) >= 0) return { r: r, c: c };
      }
    }
    return null;
  }

  // 规则快照：大组→子组、项目清单（含团体标记与适用大组）、两类限报、简称规则。
  // fingerprint 只取规则体，不含生成时间，因此设置未变时反复生成的包指纹一致。
  // §6.91：每人限报项数上移为全赛会统一字段；同时仍写入每个子组的 maxEventsPerAthlete，
  // 使报名表「本行上限」的既有 VLOOKUP 映射天然取到同一全局值（公式结构零改动）。
  Domain.registrationRules = function (meet) {
    var m = meet || {};
    var maxPer = Domain.maxEventsPerAthlete(m);
    var groups = (m.groups || []).map(function (g) {
      return {
        id: g.id, name: String(g.name || '').trim(),
        subGroups: (g.children || []).map(function (s) {
          // §6.98：子组性别进规则快照——报名包据此做「子组 → 男/女」映射，性别变动也会更新指纹使旧包过期。
          return { id: s.id, name: String(s.name || '').trim(), maxEventsPerAthlete: maxPer, gender: genderKeyOf(s) };
        })
      };
    });
    var events = (m.events || []).map(function (e) {
      return { id: e.id, name: String(e.name || '').trim(), isTeam: packIsTeam(e), groupIds: (e.groupIds || []).slice() };
    });
    var limit = Number(m.entryLimitPerEvent || 0);
    return {
      format: Domain.PACK_MARK, version: Domain.PACK_VERSION,
      fingerprint: packHash(JSON.stringify({ g: groups, e: events, l: limit, p: maxPer, s: Domain.SHORT_NAME_MAX })),
      meetName: String(m.name || ''),
      generatedAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
      groups: groups, events: events,
      maxEventsPerAthlete: maxPer,
      entryLimitPerTeamEvent: limit,
      shortNameMax: Domain.SHORT_NAME_MAX, shortNameRequired: true
    };
  };

  Domain.isRegistrationPack = function (book) {
    if (!book || !book.sheets) return false;
    return book.sheets.some(function (sh) { return sh.name === '_规则'; });
  };

  // 把「勾选矩阵」填报包转换为现有 buildRoster 认识的标准行（表头与导入模板同构）。
  // 坐标随版本变化（§6.55 抬头含教练/状态两行、§6.56 合并为一行并下移矩阵表头），
  // 故此处改为按标签定位：队伍字段固定在第 1 行 B/D/F/H，教练按「教练」标签、矩阵表头按「姓名*」定位。
  Domain.parseRegistrationPack = function (book, meet) {
    var main = null, cfg = null;
    (book.sheets || []).forEach(function (sh) {
      if (sh.name === '_规则') cfg = sh;
      // §6.54：工作簿新增了可见「填写说明」页，显式按名字认主表，避免说明页排在前面时被误取。
      else if (sh.name === '报名表') main = sh;
      else if (!main && sh.aoa) main = sh;
    });
    var base = { ok: false, rows: [], errors: [], info: null };
    if (!cfg || !main) { base.errors.push('报名包结构不完整（缺少报名表或 _规则 工作表）'); return base; }
    var rules = null;
    try { rules = JSON.parse(packCell(cfg.aoa, 0, 0)); } catch (e) { rules = null; }
    if (!rules || rules.format !== Domain.PACK_MARK) {
      base.errors.push('规则页无法识别，请使用本系统生成的报名包'); return base;
    }
    var aoa = main.aoa, errors = [];
    var teamName = packCell(aoa, 1, 1), shortName = packCell(aoa, 1, 3);
    var bigName = packCell(aoa, 1, 5), leader = packCell(aoa, 1, 7);
    // §6.55：版本 / 指纹不再显示在主表抬头，统一从隐藏 _规则 页的规则快照读取。
    // 旧表（第 3 行 D 列写 RP1）的 JSON 同样带 version，因此新旧表都无需迁移。
    // §6.56：教练标签位置随抬头合并而变化（旧表 B3、本版合并到 B2..J2 行），按标签定位最稳。
    var coachPos = packFindLabel(aoa, ['教练'], 1, 4);
    var coach = coachPos ? packCell(aoa, coachPos.r, coachPos.c + 1) : '';
    var version = String(rules.version || '');

    // 矩阵表头：按「姓名*」标签定位，兼容 §6.55（第 5 行）与 §6.56（第 4 行）两种布局。
    var headRow = -1;
    for (var hr = 1; hr < aoa.length && hr < 10; hr++) {
      if (packCell(aoa, hr, 0).indexOf('姓名') >= 0) { headRow = hr; break; }
    }
    if (headRow < 0) { base.errors.push('找不到报名矩阵表头（姓名列），模板可能已损坏'); return base; }
    var head = aoa[headRow] || [], evNames = [];
    for (var c = 2; c < head.length; c++) {
      var n = packCell(aoa, headRow, c);
      if (!n || n === '已报项数' || n === '本行状态') break;
      evNames.push(n);
    }
    var declared = {};
    (rules.events || []).forEach(function (e) { if (!e.isTeam) declared[e.name] = true; });
    evNames.forEach(function (n) {
      if (!declared[n]) errors.push('报名表列头「' + n + '」不是当前设置的个人项目，模板可能被改动');
    });

    var rows = [], subNames = [];
    for (var r = headRow + 1; r < aoa.length; r++) {
      var nm = packCell(aoa, r, 0);
      if (!nm || nm === '本队合计' || nm === '每队上限' || nm.indexOf('合计') >= 0 || nm.indexOf('上限') >= 0) continue;
      var sub = packCell(aoa, r, 1);
      var picked = [];
      for (var j = 0; j < evNames.length; j++) {
        var v = packCell(aoa, r, 2 + j);
        if (v && v !== '0' && v !== 'FALSE' && v !== 'false') picked.push(evNames[j]);
      }
      // §6.95：勾选全空的行不再阻断——仍转成标准行导入为运动员（报名项目为空），
      // 名单管理可见并自动编号；与 buildRoster 对空项目行的口径一致。
      if (!nm && !sub && !picked.length) continue;
      else if (!nm && picked.length) errors.push('第 ' + (r + 1) + ' 行勾选了项目但未填写姓名');
      if (sub && subNames.indexOf(sub) < 0) subNames.push(sub);
      rows.push({
        '代表队': teamName, '代表队简称': shortName, '大组': bigName,
        '姓名': nm, '子组': sub, '号码': '',
        '报名项目': picked.join(';'),
        '领队': leader, '教练': coach, '备注': ''
      });
    }
    var info = {
      fileName: book.fileName || '', teamName: teamName, shortName: shortName,
      bigName: bigName, leader: leader, coach: coach,
      version: version, fingerprint: rules.fingerprint, rules: rules,
      subNames: subNames, rowCount: rows.length, errors: errors
    };
    return { ok: true, rows: rows, errors: errors, info: info };
  };

  // 汇总端硬校验：文件内校验可被粘贴覆盖/删公式/旧模板绕过，这里做最后一道闸门。
  Domain.validateRegistrationPacks = function (infos, meet) {
    var problems = [], cur = Domain.registrationRules(meet), shortOwner = {};
    var seenPack = {}, teamMeta = {}; // §6.54：表内队伍信息由各队自填，汇总端兜住重复回传 / 抬头打架
    function add(it, msg, hint) {
      problems.push({ team: (it && it.teamName) || '', file: (it && it.fileName) || '', message: msg, hint: hint || '' });
    }
    (infos || []).forEach(function (it) {
      (it.errors || []).forEach(function (e) { add(it, e, '请勿改动模板列头，使用本系统生成的报名包'); });
      if (!it.teamName) add(it, '报名包未填写代表队全称', '请在报名表抬头填写');
      if (it.version !== Domain.PACK_VERSION) {
        add(it, '报名包版本不一致（' + (it.version || '空') + ' ≠ ' + Domain.PACK_VERSION + '）', '请用本系统最新生成的报名包');
      }
      if (it.fingerprint !== cur.fingerprint) {
        add(it, '规则快照已过期：初始设置（项目／组别／限报人数）已变更', '请重新生成并分发报名包');
      }
      var sn = it.shortName || '';
      if (!sn) add(it, '代表队简称未填写（必填）', '填写不超过 ' + Domain.SHORT_NAME_MAX + ' 个字的简称');
      else if (sn.length > Domain.SHORT_NAME_MAX) {
        add(it, '代表队简称「' + sn + '」共 ' + sn.length + ' 字，超过 ' + Domain.SHORT_NAME_MAX + ' 字', '缩短简称；分组表与成绩录入表会因队名过长而排版错乱');
      }
      if (sn) {
        if (shortOwner[sn] && shortOwner[sn] !== it.teamName) {
          add(it, '简称「' + sn + '」与代表队「' + shortOwner[sn] + '」重复', '两队简称必须不同，否则竞赛分组表分不清');
        }
        shortOwner[sn] = it.teamName;
      }
      if (!it.bigName) add(it, '未选择所属大组', '在报名表抬头选择大组，整表生效');
      else {
        var g = cur.groups.filter(function (x) { return x.name === it.bigName; })[0];
        if (!g) add(it, '大组「' + it.bigName + '」不在初始设置中', '大组名称必须取自初始设置');
        else {
          var allowed = {};
          g.subGroups.forEach(function (s) { allowed[s.name] = true; });
          (it.subNames || []).forEach(function (s) {
            if (s && !allowed[s]) add(it, '子组「' + s + '」不属于大组「' + it.bigName + '」', '请从该大组下的子组中重新选择');
          });
        }
      }
      if (!it.rowCount) add(it, '报名表未填写任何运动员', '至少填写一名运动员并勾选项目');

      // §6.54：不再预填队名后，同一队可能回传多份（合法的跨大组 / 误操作的重复提交）。
      // 「队名 + 大组」重复 = 误提交，必须阻断；跨大组多份合法，但抬头简称 / 领队 / 教练须一致，
      // 否则 buildRoster 按队取首条非空值会静默覆盖，导致汇总结果与某队所填不符。
      var tn = it.teamName || '', key = tn + '\u0001' + (it.bigName || '');
      if (tn) {
        if (seenPack[key]) {
          add(it, '同一代表队同一大组回传了多份报名表（' + (seenPack[key] || '') + '、' + (it.fileName || '') + '）',
            '同一队同一大组请只回传一份；跨大组参赛请复制文件并改抬头大组');
        } else seenPack[key] = it.fileName || '';
        var meta = teamMeta[tn];
        if (!meta) teamMeta[tn] = { short: it.shortName || '', leader: it.leader || '', coach: it.coach || '' };
        else {
          [['简称', 'short', it.shortName || ''], ['领队', 'leader', it.leader || ''], ['教练', 'coach', it.coach || '']].forEach(function (p) {
            if (meta[p[1]] && p[2] && meta[p[1]] !== p[2]) {
              add(it, '同一代表队「' + tn + '」的' + p[0] + '与另一份报名表不一致（' + meta[p[1]] + ' / ' + p[2] + '）',
                '跨大组的多份文件请保持抬头信息一致，否则汇总时会互相覆盖');
            }
          });
        }
      }
    });
    return problems;
  };

  Domain.registrationReturnRows = function (problems) {
    var out = [['代表队', '来源文件', '问题', '修改建议']];
    // 按代表队归拢，主办方筛选一列即可把某队的问题整段发回；队内保持原始检出顺序。
    var sorted = (problems || []).map(function (p, i) { return { p: p, i: i }; }).sort(function (a, b) {
      var x = a.p.team || a.p.file || '', y = b.p.team || b.p.file || '';
      return x < y ? -1 : (x > y ? 1 : a.i - b.i);
    });
    sorted.forEach(function (it) {
      var p = it.p;
      out.push([p.team || '', p.file || '', p.message || '', p.hint || '']);
    });
    return out;
  };

  // 完整报名表：明细（与导入模板表头同构，可回灌）＋ 按队分表 ＋ 每队每项目人数汇总
  Domain.fullRosterExportSheets = function (state) {
    var st = state || {}, meet = st.meet || {}, teams = st.teams || [], athletes = st.athletes || [];
    var sgMap = {}, sgBig = {}, evMap = {}, teamMap = {};
    (meet.groups || []).forEach(function (g) {
      (g.children || []).forEach(function (s) { sgMap[s.id] = s; sgBig[s.id] = g.name; });
    });
    (meet.events || []).forEach(function (e) { evMap[e.id] = e; });
    teams.forEach(function (t) { teamMap[t.id] = t; });
    var head = ['代表队', '代表队简称', '大组', '姓名', '子组', '号码', '报名项目', '领队', '教练', '备注'];
    function evText(a) {
      return (a.registeredEventIds || []).map(function (id) { return evMap[id] ? evMap[id].name : ''; })
        .filter(function (x) { return x; }).join(';');
    }
    var detail = [head];
    athletes.forEach(function (a) {
      var t = teamMap[a.teamId] || {}, sg = sgMap[a.subGroupId];
      detail.push([
        t.name || '', t.shortName || '', sg ? (sgBig[sg.id] || '') : '',
        a.name || '', sg ? sg.name : '', a.number || '', evText(a),
        t.leader || '', t.coach || '', a.notes || ''
      ]);
    });
    var sheets = [{ name: '报名明细', aoa: detail }];
    teams.forEach(function (t, i) {
      var rows = detail.filter(function (r, k) { return k > 0 && r[0] === t.name; });
      var nm = String(t.shortName || t.name || '队伍').replace(/[\\\/\?\*\[\]:]/g, '_').slice(0, 22);
      sheets.push({ name: (i + 1) + '.' + nm + '(' + rows.length + ')', aoa: [head].concat(rows) });
    });
    // §6.98：人数汇总按「代表队 × 项目 × 性别」拆分，男女各占一份名额，分别判断超额。
    var limit = Number(meet.entryLimitPerEvent || 0), counts = {}, order = [];
    athletes.forEach(function (a) {
      var tn = teamMap[a.teamId] ? (teamMap[a.teamId].name || '') : '';
      var gd = genderKeyOf(sgMap[a.subGroupId]);
      (a.registeredEventIds || []).forEach(function (eid) {
        var en = evMap[eid] ? evMap[eid].name : eid, k = tn + '\u0001' + en + '\u0001' + gd;
        if (!counts[k]) { counts[k] = { team: tn, event: en, gender: gd, n: 0 }; order.push(k); }
        counts[k].n++;
      });
    });
    var sum = [['代表队', '简称', '项目', '性别', '本队已报人数', '每队每项目上限', '状态']];
    order.forEach(function (k) {
      var it = counts[k], t = teams.filter(function (x) { return x.name === it.team; })[0] || {}, n = it.n;
      sum.push([it.team, t.shortName || '', it.event, it.gender || '未分性别', n, limit > 0 ? limit : '不限', (limit > 0 && n > limit) ? '❌ 超额' : '✅ 正常']);
    });
    sheets.push({ name: '人数汇总', aoa: sum });
    return sheets;
  };

  /* ============================================================
   * 3. 运动员号码编排
   * ============================================================ */
  Domain.autoAssignNumbers = function (athletes, teams, opts) {
    opts = opts || {};
    var scheme = opts.scheme || 'perTeamContinuous';
    var overwrite = !!opts.overwrite;
    var out = clone(athletes);
    if (scheme === 'globalSequence') {
      var n = 1;
      out.forEach(function (a) {
        if (overwrite || !a.number) { a.number = String(n); n++; }
      });
      return dedupeGlobal(out);
    }
    // perTeamContinuous：按单位（代表队）顺序，各单位内顺序编号且单位间连续
    // 例：单位1 有 10 人 → 1~10 号；单位2 有 10 人 → 11~20 号
    if (scheme === 'perTeamContinuous') {
      var off = 0;
      teams.forEach(function (t) {
        var members = out.filter(function (a) { return a.teamId === t.id; });
        var seq = 1;
        members.forEach(function (a) { if (overwrite || !a.number) { a.number = String(off + seq); seq++; } });
        off += members.length;
      });
      return dedupeGlobal(out);
    }
    // perTeamPrefix：每队一个号段（队序*100 + 队内序号）
    var teamOrder = {};
    teams.forEach(function (t, i) { teamOrder[t.id] = i + 1; });
    teams.forEach(function (t) {
      var seq = 1;
      out.filter(function (a) { return a.teamId === t.id; }).forEach(function (a) {
        if (overwrite || !a.number) { a.number = String(teamOrder[t.id] * 100 + seq); seq++; }
      });
    });
    return dedupeGlobal(out);
  };
  function dedupeGlobal(list) {
    var seen = {};
    list.forEach(function (a) {
      if (!a.number) return;
      if (seen[a.number]) { var base = a.number, i = 1; while (seen[base + '_' + i]) i++; a.number = base + '_' + i; }
      seen[a.number] = true;
    });
    return list;
  }

  /* ============================================================
   * 4. 报名统计 / 人数校验 / 日程
   * ============================================================ */
  Domain.countParticipants = function (athletes, meet) {
    var map = {}; // eventId -> {total, bySubGroup:{sgId:count}, isRelay}
    meet.events.forEach(function (e) { map[e.id] = { total: 0, bySubGroup: {}, isRelay: (e.category === '接力') }; });
    athletes.forEach(function (a) {
      a.registeredEventIds.forEach(function (eid) {
        if (map[eid]) { map[eid].total++; map[eid].bySubGroup[a.subGroupId] = (map[eid].bySubGroup[a.subGroupId] || 0) + 1; }
      });
    });
    // 接力（团体）：每队默认整队参赛，以「代表队」为单位统计，不依赖个人报名（报名单中的接力项已被忽略）
    // §6.81 团建：同样以代表队为单位，但按「适用大组」统计（无子组、不分男女），虚拟子组键 = 大组 id。
    meet.events.forEach(function (e) {
      if (e.category !== '接力') return;
      var isTB = Domain.isTeamBuild(e);
      map[e.id].isTeamBuild = isTB;
      var teamBySg = {};
      athletes.forEach(function (a) {
        if (!a.teamId) return;
        teamBySg[a.subGroupId] = teamBySg[a.subGroupId] || {};
        teamBySg[a.subGroupId][a.teamId] = true;
      });
      var total = 0;
      if (isTB) {
        // 团建：每个适用大组把全部子组的代表队合并去重，按大组 id 记一笔（不再逐子组展开）
        (Domain.teamBuildGroupIds(meet, e) || []).forEach(function (gid) {
          var n = Domain.teamBuildTeamIds(meet, athletes, gid).length;
          if (!n) return;
          map[e.id].bySubGroup[gid] = n; total += n;
        });
      } else {
        // 接力：逐子组统计（旧行为不变）
        var sgIds = Domain.subGroupIdsForEvent(meet, e);
        sgIds.forEach(function (sgId) {
          if (!teamBySg[sgId]) return;
          var n = Object.keys(teamBySg[sgId]).length;
          map[e.id].bySubGroup[sgId] = n; total += n;
        });
      }
      map[e.id].total = total;
    });
    return map;
  };
  Domain.findUnderEnrolled = function (counts, min) {
    min = min || 3;
    var out = [];
    Object.keys(counts).forEach(function (eid) { if (counts[eid].total < min) out.push(eid); });
    return out;
  };
  Domain.validateScheduleReadiness = function (meet, athletes) {
    var counts = Domain.countParticipants(athletes, meet);
    // 取消「不足三人禁止编排」限制：报名人数不足 3 人的项目也允许直接编排（按用户要求）。
    // 仍返回 counts 供统计表与编排逻辑使用；ready 恒为 true，不再阻断编排。
    return { ready: true, blockedEvents: [], counts: counts };
  };

  Domain.buildEmptyPlan = function (eventIds, timeUnits) {
    return { assignments: [] };
  };
  // 按「比赛单元」数字（1 起）取对应的时间单元 id；若超出已配置数量则自动补建占位单元，保证编排可用。
  // 单元以「半天」为单位：1=第1天上午、2=第1天下午、3=第2天上午……（与初始设置「按天数生成单元」保持一致）
  Domain.ensureTimeUnitByNumber = function (meet, n) {
    if (!meet.timeUnits) meet.timeUnits = [];
    if (n < 1) return '';
    while (meet.timeUnits.length < n) {
      var idx = meet.timeUnits.length; // 0 起的下一个索引
      var day = Math.floor(idx / 2) + 1;
      var period = (idx % 2 === 0) ? '上午' : '下午';
      meet.timeUnits.push({
        id: uid('tu'), name: '第' + day + '天 ' + period, date: '',
        startTime: (period === '上午' ? '08:00' : '14:00'),
        endTime: (period === '上午' ? '12:00' : '18:00')
      });
    }
    return meet.timeUnits[n - 1].id;
  };
  Domain.assignEvent = function (plan, eventId, timeUnitId, order) {
    var p = clone(plan);
    p.assignments = p.assignments.filter(function (a) { return a.eventId !== eventId; });
    p.assignments.push({ eventId: eventId, timeUnitId: timeUnitId, order: order || 0 });
    return p;
  };
  Domain.unassignEvent = function (plan, eventId) {
    var p = clone(plan);
    p.assignments = p.assignments.filter(function (a) { return a.eventId !== eventId; });
    return p;
  };
  Domain.validateSessionPlan = function (plan, validEventIds, timeUnits, meet, athletes) {
    var errors = [];
    // 每个（项目 × 子组 × 赛次）都需安排到时间单元（仅校验有报名的子组；未传 athletes 时退化为校验所有适用子组）
    if (meet && meet.events) {
      var sgMap = {}; Domain.allSubGroups(meet).forEach(function (s) { sgMap[s.id] = s; });
      var sgName = function (id) { return Domain.unitNameOf(meet, id); };
      meet.events.forEach(function (ev) {
        // 团体（接力）项目按「适用大组」筛选子组；其余项目沿用全部子组；
        // §6.81 团建按「适用大组」本身（虚拟单位 id = 大组 id）校验，不再逐子组。
        var sgs = Domain.isTeamBuild(ev) ? (Domain.teamBuildGroupIds(meet, ev) || [])
          : (ev.category === '接力') ? Domain.subGroupIdsForEvent(meet, ev) : Domain.allSubGroups(meet).map(function (s) { return s.id; });
        sgs.forEach(function (sgId) {
          var hasParticipant = true;
          if (athletes) {
            hasParticipant = Domain.isTeamBuild(ev)
              ? Domain.teamBuildTeamIds(meet, athletes, sgId).length > 0
              : athletes.some(function (at) { return at.subGroupId === sgId && at.registeredEventIds.indexOf(ev.id) >= 0; });
          }
          if (!hasParticipant) return;
          // §6.77：按该子组自己的赛次链校验，女子预赛+决赛 / 男子仅决赛互不影响。
          Domain.roundsFor(ev, sgId).forEach(function (r, ri) {
            var found = (plan.assignments || []).some(function (a) {
              return a.eventId === ev.id && (a.subGroupId == null || (a.subGroupId || '') === sgId) && ((a.roundIndex === ri) || (a.roundIndex == null && ri === 0));
            });
            if (!found) errors.push('项目「' + ev.name + '」的' + (Domain.isTeamBuild(ev) ? '大组' : '子组') + '「' + sgName(sgId) + '」的「' + r.kind + '」尚未安排到时间单元');
          });
        });
      });
    } else {
      var ids = plan.assignments.map(function (a) { return a.eventId; });
      validEventIds.forEach(function (eid) { if (ids.indexOf(eid) < 0) errors.push('有项目未安排到时间单元'); });
    }
    // 同（单元 × 类型）下 order 冲突：顺序号是「单元内、分类型」唯一的（径赛 1~N、田赛 1~M，跨类型可重复），
    // 故判重键必须是 (时间单元 + 类型 + 顺序号)；单看「单元 + 顺序号」会把合规的跨类型重复误判为冲突。
    var tuNameById = {}; if (timeUnits) timeUnits.forEach(function (t) { tuNameById[t.id] = t.name || t.id; });
    var byUnitType = {};
    (plan.assignments || []).forEach(function (a) {
      if (!a.timeUnitId) return;
      var ev = meet ? byId(meet.events, a.eventId) : null;
      var type = ev && ev.type ? ev.type : 'unknown';
      byUnitType[a.timeUnitId] = byUnitType[a.timeUnitId] || {};
      byUnitType[a.timeUnitId][type] = byUnitType[a.timeUnitId][type] || [];
      byUnitType[a.timeUnitId][type].push(a);
    });
    Object.keys(byUnitType).forEach(function (u) {
      Object.keys(byUnitType[u]).forEach(function (type) {
        var seen = {};
        var hasDup = false;
        byUnitType[u][type].forEach(function (a) { if (a.order) { if (seen[a.order]) hasDup = true; seen[a.order] = true; } });
        if (hasDup) {
          var typeLabel = type === 'track' ? '径赛' : type === 'field' ? '田赛' : type;
          var unitLabel = tuNameById[u] || ('单元' + u);
          errors.push('单元「' + unitLabel + '」的' + typeLabel + '存在重复的顺序号');
        }
      });
    });
    return { ok: errors.length === 0, errors: errors };
  };

  /* ============================================================
   * 5. 按日程自动生成竞赛分组（首轮）
   * ============================================================ */
  Domain.LANE_CAP = 8; // 径赛每组最多道次
  // 径赛道次优先顺序（中道优先、外道靠后）：3,4,5 → 2,6 → 7 → 1,8。
  // 不足 8 人时取前 N 个道次；实际道数 < 8 时按可用道数裁剪，仍为 1~cap 的有效排列。
  Domain.LANE_PRIORITY = [3, 4, 5, 2, 6, 7, 1, 8];
  Domain.generateHeats = function (meet, athletes, session) {
    var heats = [];
    session.assignments.forEach(function (a) {
      var ev = byId(meet.events, a.eventId);
      if (!ev) return;
      // §6.77：按该编排条目所属子组的赛次链分组；旧版不带 subGroupId 的条目回退项目默认链。
      var rounds = Domain.roundsFor(ev, a.subGroupId);
      if (!rounds.length) return;
      // 按日程中编排的赛次（roundIndex）生成对应轮次的分组；若该赛次已被删除则回退到末轮
      var ri = (a.roundIndex != null) ? a.roundIndex : 0;
      if (ri >= rounds.length) ri = rounds.length - 1;
      var chosenRound = rounds[ri];
      // 该编排条目对应的子组：带 subGroupId 时只排该子组；旧版（无 subGroupId）兼容所有适用子组
      var sgIdsForThis = a.subGroupId ? [a.subGroupId] : Domain.allSubGroups(meet).map(function (s) { return s.id; });
      // 后续赛次（非首轮）先生成「空壳」分组：本身不预填运动员，待「晋级下一赛次」按上一轮成绩选拔后填充。
      // 这样既能把决赛排进日程（满足赛程安排需求），又避免把全部报名者直接塞进决赛导致重复。
      if (ri > 0) {
        sgIdsForThis.forEach(function (sgId) {
          heats.push({
            id: uid('ht'), eventId: ev.id, subGroupId: sgId,
            roundIndex: ri, roundKind: chosenRound.kind, timeUnitId: a.timeUnitId, order: a.order || 0,
            entries: [], relayEntries: [], status: 'pending'
          });
        });
        return;
      }
      // 接力事件：以「报名了接力项目的代表队」为参赛基础，棒次表（meet.relays）可填可不填。
      // - 已填写棒次表的队：使用其明确指定的队员与棒次；
      // - 未填写的队：默认参赛，自动取该队报名接力的队员（最多 4 名，按报名顺序）作为棒次占位，
      //   仍可在现场成绩录入时补全/调整。两种情况下都能正常编组与比赛。
      if (Domain.isTeamBuild(ev)) {
        // §6.81 团建：整代表队参赛、不分男女，以「适用大组」为单位；大组 id 直接作为虚拟子组键，
        // 这样后续录分 / 计分 / 奖牌 / 打印都能沿用既有以 subGroupId 为聚合键的全链路。
        var tbCap = Domain.lanesForEvent(meet, ev) || 8;
        var tbPri = Domain.LANE_PRIORITY.filter(function (l) { return l <= tbCap; });
        // §6.83：只生成当前编排条目指定的大组；旧编排无 subGroupId 时才回退全部适用大组。
        // 否则「每个大组一条编排」会被逐条重复生成全部大组，导致组数翻 N 倍。
        var tbUnits = a.subGroupId ? [a.subGroupId] : (Domain.teamBuildGroupIds(meet, ev) || []);
        tbUnits.forEach(function (gid) {
          if (a.subGroupId && (Domain.teamBuildGroupIds(meet, ev) || []).indexOf(gid) < 0) return;
          var teamIds = Domain.teamBuildTeamIds(meet, athletes, gid);
          if (!teamIds.length) return;
          teamIds = shuffle(teamIds);
          var k = Math.max(1, Math.ceil(teamIds.length / tbCap));
          var base = Math.floor(teamIds.length / k), rem = teamIds.length % k;
          var sizes = []; for (var h = 0; h < k; h++) sizes.push(base + (h < rem ? 1 : 0));
          var pos = 0;
          sizes.forEach(function (sz) {
            var chunk = teamIds.slice(pos, pos + sz); pos += sz;
            heats.push({
              id: uid('ht'), eventId: ev.id, subGroupId: gid,
              roundIndex: ri, roundKind: chosenRound.kind, timeUnitId: a.timeUnitId, order: a.order || 0,
              entries: [],
              relayEntries: chunk.map(function (tid, idx) {
                return { id: uid('rt'), teamId: tid, runners: [], lane: tbPri[idx] != null ? tbPri[idx] : (idx + 1) };
              }),
              teamBuild: true,
              status: 'pending'
            });
          });
        });
        return;
      }
      if (ev.category === '接力') {
        // 接力为团体项目：该子组下「有运动员的代表队」均默认整队参赛（报名单中的接力项已被忽略，故不能依赖个人报名）
        var relayCap = Domain.lanesForEvent(meet, ev) || 8; // 每组道次（4~8）
        var relayPri = Domain.LANE_PRIORITY.filter(function (l) { return l <= relayCap; }); // 中道优先顺序
        // 按「适用大组」筛选：ev.groupIds 为空=全部大组（兼容旧数据），非空=仅所选大组的子组
        var relayAllSgIds = Domain.subGroupIdsForEvent(meet, ev);
        // §6.83：只生成当前编排条目指定的子组；旧编排无 subGroupId 时才回退全部适用子组。
        // 否则「每个子组一条编排」会被逐条重复生成全部子组，导致组数翻 N 倍（如 4 组×6 子组=24 组）。
        var relaySgIds = a.subGroupId
          ? (relayAllSgIds.indexOf(a.subGroupId) >= 0 ? [a.subGroupId] : [])
          : relayAllSgIds;
        relaySgIds.forEach(function (sgId) {
          var teamIds = [];
          athletes.forEach(function (at) {
            if (at.subGroupId === sgId && at.teamId && teamIds.indexOf(at.teamId) < 0) teamIds.push(at.teamId);
          });
          if (!teamIds.length) return;
          // 随机抽签：打乱代表队顺序后再分组，使分组归属随机（标准做法）
          teamIds = shuffle(teamIds);
          // 按「最多 relayCap 队一组」均分（如 29 队 / 8 = 4 组）
          var k = Math.max(1, Math.ceil(teamIds.length / relayCap));
          var base = Math.floor(teamIds.length / k), rem = teamIds.length % k;
          var sizes = []; for (var h = 0; h < k; h++) sizes.push(base + (h < rem ? 1 : 0));
          var pos = 0;
          sizes.forEach(function (sz) {
            var chunk = teamIds.slice(pos, pos + sz); pos += sz;
            heats.push({
              id: uid('ht'), eventId: ev.id, subGroupId: sgId,
              roundIndex: ri, roundKind: chosenRound.kind, timeUnitId: a.timeUnitId, order: a.order || 0,
              entries: [],
              relayEntries: chunk.map(function (tid, idx) {
                return { id: uid('rt'), teamId: tid, runners: [], lane: relayPri[idx] != null ? relayPri[idx] : (idx + 1) };
              }),
              status: 'pending'
            });
          });
        });
        return;
      }
      // 按子组分池（不同子组不混合）
      var pools = {};
      athletes.forEach(function (at) {
        if (at.registeredEventIds.indexOf(ev.id) >= 0) { (pools[at.subGroupId] = pools[at.subGroupId] || []).push(at); }
      });
      sgIdsForThis.forEach(function (sgId) {
        var list = pools[sgId];
        if (!list || !list.length) return;
        // 随机抽签：先打乱子组内运动员顺序，再分配道次/顺序——使分组归属与道次均为随机分配（预赛标准做法，避免按报名顺序固定排布）
        list = shuffle(list);
        var cap = heatCap(meet, ev);
        // 径赛道次顺序（按实际道数裁剪为 1~cap 的有效排列；如 cap=6 → 3,4,5,2,6,1）
        // 抢道（不分道）项目不分配道次，仅按 顺序 1..N 排列
        var pri = (ev.type === 'track' && !Domain.isNonLaneEvent(ev)) ? Domain.LANE_PRIORITY.filter(function (l) { return l <= cap; }) : [];
        // 每个分组的规模：
        // - 径赛：超过道次上限(>cap)时尽量「平均分」到最少组数（每组不超过 cap 道），避免「8+1」式不均；
        //   例如 9~15 人 → 2 组均分（5+4 / 5+5 / 8+7），16 人 → 2×8，17 人 → 3 组均分。
        // - 田赛：统一为「一组」（见下方 else 分支 sizes=[list.length]），与 suggestGroupCount 一致。
        var sizes;
        if (ev.type === 'track') {
          var k = Math.max(1, Math.ceil(list.length / cap));
          var base = Math.floor(list.length / k), rem = list.length % k;
          sizes = [];
          for (var h = 0; h < k; h++) sizes.push(base + (h < rem ? 1 : 0));
        } else {
          // 田赛：无论人数多少，统一为「一组」比赛（顺序号 1..N 顺序排列），与 suggestGroupCount 保持一致
          sizes = [list.length];
        }
        var pos = 0;
        sizes.forEach(function (sz) {
          var chunk = list.slice(pos, pos + sz); pos += sz;
          heats.push({
            id: uid('ht'), eventId: ev.id, subGroupId: sgId,
            roundIndex: ri, roundKind: chosenRound.kind, timeUnitId: a.timeUnitId, order: a.order || 0,
            entries: chunk.map(function (at, idx) { return { athleteId: at.id, lane: pri.length ? (pri[idx] != null ? pri[idx] : (idx + 1)) : (idx + 1) }; }),
            status: 'pending'
          });
        });
      });
    });
    // 让生成的分组整体按单元归并（单元1在前、单元2在后），单元内按「类型→比赛顺序」排，
    // 使「竞赛分组结果」与打印的秩序册均以「单元 → 类型 → 比赛顺序」整块呈现。
    // 注：比赛顺序号是「每个单元内、分类型」的（径赛1~N、田赛1~M，彼此会重复），
    // 故排序必须多键 (单元 → 类型 → 比赛顺序 → 项目 → 子组 → 赛次)，单看顺序号会冲突。
    var unitNumById = {};
    (meet.timeUnits || []).forEach(function (u, idx) { unitNumById[u.id] = idx + 1; });
    function evTypeOf(h) { var e = byId(meet.events, h.eventId); return e && e.type === 'field' ? 1 : 0; }
    heats.sort(function (x, y) {
      var ux = unitNumById[x.timeUnitId] || 9999, uy = unitNumById[y.timeUnitId] || 9999;
      if (ux !== uy) return ux - uy;
      var tx = evTypeOf(x), ty = evTypeOf(y);
      if (tx !== ty) return tx - ty; // 同单元内：径赛(track)整体在前、田赛(field)在后
      var ox = x.order > 0 ? x.order : 9999, oy = y.order > 0 ? y.order : 9999;
      if (ox !== oy) return ox - oy;
      var ex = byId(meet.events, x.eventId), ey = byId(meet.events, y.eventId);
      var nx = ex ? ex.name : '', ny = ey ? ey.name : '';
      if (nx !== ny) return nx < ny ? -1 : 1;
      if (x.subGroupId !== y.subGroupId) return (x.subGroupId < y.subGroupId) ? -1 : 1;
      return (x.roundIndex || 0) - (y.roundIndex || 0);
    });
    return heats;
  };

  // 校验编排里「所选赛次」是否仍存在于项目的当前赛次链中；返回已失效的条目
  Domain.validateSessionRounds = function (meet, session) {
    var stale = [];
    (session.assignments || []).forEach(function (a) {
      var ev = byId(meet.events, a.eventId); if (!ev) return;
      var ri = (a.roundIndex != null) ? a.roundIndex : 0;
      // §6.77：按该编排条目所属子组的赛次链判断，不再拿项目默认链一刀切。
      if (ri >= Domain.roundsFor(ev, a.subGroupId).length) stale.push({ eventName: ev.name, had: '第 ' + (ri + 1) + ' 赛次' });
    });
    return stale;
  };

  // 取某 (event, subGroup, roundIndex) 的下一赛次定义
  // §6.77：新增可选 subGroupId，按该子组的赛次链取下一轮；不传时回退项目默认链（兼容旧调用）。
  Domain.nextRoundDef = function (meet, eventId, roundIndex, subGroupId) {
    var ev = byId(meet.events, eventId);
    if (!ev) return null;
    var rounds = Domain.roundsFor(ev, subGroupId);
    if (roundIndex + 1 >= rounds.length) return null; // 已是决赛
    return { def: rounds[roundIndex + 1], roundIndex: roundIndex + 1 };
  };

  /* ============================================================
   * 6. 晋级引擎（通用 N 轮链路）
   * ============================================================ */
  // 决赛道次排布规则：按前一赛次名次（0 基，0=第1名）映射到道次
  // 第1→3 / 第2→4 / 第3→5 / 第4→2 / 第5→6 / 第6→7 / 第7→1 / 第8→8
  // 超出 8 人（非常规）兜底：按序号顺序给道次
  function finalLaneByRank(rankIdx) {
    var order = [3, 4, 5, 2, 6, 7, 1, 8];
    if (rankIdx >= 0 && rankIdx < order.length) return order[rankIdx];
    return rankIdx + 1;
  }
  Domain.finalLaneByRank = finalLaneByRank; // 供 UI（竞赛检录单）复用，确保决赛道次与晋级引擎一致
  // 对某 (event, subGroup, roundIndex) 已录入成绩进行选拔，生成下一赛次分组
  Domain.qualifyNextRound = function (meet, athletes, heats, scores) {
    var results = [];
    var excl = entryStatusMap(heats);
    // 遍历所有 (event, subGroup) 且已有该轮成绩的分组
    var groups = {};
    heats.forEach(function (h) {
      if (h.roundKind === '决赛') return;
      var key = h.eventId + '|' + h.subGroupId + '|' + h.roundIndex;
      (groups[key] = groups[key] || []).push(h);
    });
    Object.keys(groups).forEach(function (key) {
      var parts = key.split('|');
      var eventId = parts[0], subGroupId = parts[1], roundIndex = parseInt(parts[2], 10);
      var ev = byId(meet.events, eventId);
      // §6.77：按该 heat 的子组赛次链取本轮定义与下一轮，女子 / 男子可以有不同的赛次链。
      var roundDef = Domain.roundsFor(ev, subGroupId)[roundIndex];
      if (!roundDef) return;
      var nr = Domain.nextRoundDef(meet, eventId, roundIndex, subGroupId);
      if (!nr) return;
      // 收集该轮所有运动员成绩
      var heatIds = groups[key].map(function (h) { return h.id; });
      var roundScores = scores.filter(function (s) { return heatIds.indexOf(s.heatId) >= 0 && s.value !== '' && s.value != null; })
        .filter(function (s) { return !(excl[s.heatId] && excl[s.heatId][s.athleteId]); });
      if (roundScores.length === 0) return; // 尚未录分
      var lower = betterIsLower(ev.unit);
      roundScores.sort(function (x, y) {
        var a = valueToNumber(x.value, ev.unit), b = valueToNumber(y.value, ev.unit);
        if (a == null) return 1; if (b == null) return -1;
        return lower ? a - b : b - a;
      });
      var n = (roundDef.qualifierBySubGroup && roundDef.qualifierBySubGroup[subGroupId]) || roundDef.qualifierCount || roundScores.length;
      var picked = roundScores.slice(0, n);
      var isRelay = !!(groups[key][0].relayEntries && groups[key][0].relayEntries.length);
      var cap = heatCap(meet, ev);
      var isFinalNext = !!(nr && nr.def && nr.def.kind === '决赛');
      var entriesList;
      if (isRelay) {
        var rtMap = {}; groups[key].forEach(function (h) { (h.relayEntries || []).forEach(function (rt) { rtMap[rt.id] = rt; }); });
        entriesList = picked.map(function (s) { var rt = rtMap[s.relayTeamId]; return { teamId: rt ? rt.teamId : null, runners: rt ? rt.runners : [] }; });
      } else {
        entriesList = picked.map(function (s) { var h = byId(heats, s.heatId); var e = (h && h.entries.filter(function (x) { return x.athleteId === s.athleteId; })[0]) || {}; return { athleteId: s.athleteId, lane: e.lane || null }; });
      }
      // 若下一赛次（如决赛）已在「日程安排」中预先排好，则合并进该分组（保留其时间单元），避免重复生成
      var existingNext = heats.filter(function (h) { return h.eventId === eventId && h.subGroupId === subGroupId && h.roundIndex === nr.roundIndex; });
      if (existingNext.length) {
        var flat = [];
        existingNext.forEach(function (h) {
          if (isRelay) (h.relayEntries || []).forEach(function (e) { flat.push(e); });
          else (h.entries || []).forEach(function (e) { if (e.athleteId) flat.push(e); });
        });
        entriesList.forEach(function (e) {
          var dup = isRelay ? flat.some(function (x) { return x.teamId === e.teamId; }) : flat.some(function (x) { return x.athleteId === e.athleteId; });
          if (!dup) flat.push(e);
        });
        var tuId = existingNext[0].timeUnitId;
        var merged = [];
        for (var bi = 0; bi < flat.length; bi += cap) {
          var mchunk = flat.slice(bi, bi + cap);
          merged.push({
            id: uid('ht'), eventId: eventId, subGroupId: subGroupId,
            roundIndex: nr.roundIndex, roundKind: nr.def.kind, timeUnitId: tuId,
            entries: isRelay ? [] : mchunk.map(function (e, idx) { return { athleteId: e.athleteId, lane: ev.type === 'track' ? (isFinalNext ? finalLaneByRank(idx) : (idx + 1)) : null }; }),
            relayEntries: isRelay ? mchunk.map(function (e) { return { id: (e.id || uid('rt')), teamId: e.teamId, runners: e.runners }; }) : [],
            status: 'pending'
          });
        }
        results.push({ eventId: eventId, subGroupId: subGroupId, fromRound: roundDef.kind, toRound: nr.def.kind, promoted: picked.length, newHeats: merged, removeIds: existingNext.map(function (h) { return h.id; }) });
      } else {
        var newHeats = [];
        for (var i = 0; i < entriesList.length; i += cap) {
          var chunk = entriesList.slice(i, i + cap);
          newHeats.push({
            id: uid('ht'), eventId: eventId, subGroupId: subGroupId,
            roundIndex: nr.roundIndex, roundKind: nr.def.kind, timeUnitId: groups[key][0].timeUnitId,
            entries: isRelay ? [] : chunk.map(function (e, idx) { return { athleteId: e.athleteId, lane: ev.type === 'track' ? (isFinalNext ? finalLaneByRank(i + idx) : (idx + 1)) : null }; }),
            relayEntries: isRelay ? chunk.map(function (e) { return { id: uid('rt'), teamId: e.teamId, runners: e.runners }; }) : [],
            status: 'pending'
          });
        }
        results.push({ eventId: eventId, subGroupId: subGroupId, fromRound: roundDef.kind, toRound: nr.def.kind, promoted: picked.length, newHeats: newHeats });
      }
    });
    return results;
  };

  /* ============================================================
   * 7. 计分（实时 + 终榜）
   * ============================================================ */
  // §6.77：所有赛次链末轮恒为「决赛」，计分 / 公告仍按项目默认链取末轮名即可；
  // 经 roundsFor 取值可避免旧数据缺 rounds 时抛错。
  function finalKindOf(ev) { var rs = Domain.roundsFor(ev); return rs.length ? rs[rs.length - 1].kind : '决赛'; }
  function rankWithin(scores, ev) {
    var lower = betterIsLower(ev.unit);
    var arr = scores.slice().filter(function (s) { return s.value !== '' && s.value != null; });
    arr.sort(function (x, y) {
      var a = valueToNumber(x.value, ev.unit), b = valueToNumber(y.value, ev.unit);
      if (a == null) return 1; if (b == null) return -1;
      return lower ? a - b : b - a;
    });
    return arr;
  }
  // 并列名次 + 并列加分均分（与录入页 recomputeRanksInPlace 口径完全一致）：
  // sorted 已按成绩优劣排好序（最优在前）；getVal(x) 返回可比较数值（不可比较返回 null）；
  // rule 为名次→加分数组（长度=scorePlaces）。返回与 sorted 对齐的 {rank, points} 数组。
  function tieRanksAndPoints(sorted, getVal, rule) {
    var ranked = [];
    for (var i = 0; i < sorted.length; i++) { var v = getVal(sorted[i]); if (v != null) ranked.push({ i: i, num: v }); }
    var rankByIdx = {}, prevNum = null, curRank = 0;
    ranked.forEach(function (o, k) {
      if (k === 0) curRank = 1;
      else if (prevNum != null && o.num === prevNum) { /* 并列：沿用 curRank */ }
      else curRank = k + 1;
      rankByIdx[o.i] = curRank;
      prevNum = o.num;
    });
    // 按显示名次聚组：组大小 k、起始名次 R → 取 rule[R-1 … R-1+k-1] 求和 ÷ k（越界按 0，整组越界留 0）
    var byRank = {};
    ranked.forEach(function (o) { var rk = rankByIdx[o.i]; (byRank[rk] = byRank[rk] || []).push(o.i); });
    var ptsByIdx = {};
    Object.keys(byRank).forEach(function (rkStr) {
      var rk = Number(rkStr), idxs = byRank[rkStr], k = idxs.length;
      var sum = 0, anyScored = false;
      for (var j = 0; j < k; j++) { var ri = rk - 1 + j; var pt = (rule[ri] != null ? rule[ri] : 0); sum += pt; if (rule[ri] != null) anyScored = true; }
      var avg = anyScored ? sum / k : 0;
      idxs.forEach(function (i) { ptsByIdx[i] = avg; });
    });
    return sorted.map(function (x, i) {
      var hasRank = (rankByIdx[i] != null);
      return { rank: hasRank ? rankByIdx[i] : null, points: hasRank ? (ptsByIdx[i] != null ? ptsByIdx[i] : 0) : 0 };
    });
  }

  // 取某 (event, subGroup) 决赛成绩并按子组排名；scope 为空表示全部子组
  function eventSubGroupFinals(state, scope) {
    var meet = state.meet, heats = state.heats, scores = state.scores;
    var excl = entryStatusMap(heats);
    var rule = Domain.scoringRuleFor(meet); // 全局记分规则（由录取人数派生）
    var athMap = {}; (state.athletes || []).forEach(function (a) { athMap[a.id] = a; });
    var out = [];
    meet.events.forEach(function (ev) {
      if (ev.category === '接力') return; // 接力单独处理
      var fk = finalKindOf(ev);
      var fh = heats.filter(function (h) { return h.eventId === ev.id && h.roundKind === fk; });
      var fids = fh.map(function (h) { return h.id; });
      var evScores = scores.filter(function (s) { return s.eventId === ev.id && s.roundKind === fk && fids.indexOf(s.heatId) >= 0; })
        .filter(function (s) { return !(excl[s.heatId] && excl[s.heatId][s.athleteId]); });
      if (evScores.length === 0) return;
      var bySg = {};
      evScores.forEach(function (s) { (bySg[s.subGroupId] = bySg[s.subGroupId] || []).push(s); });
      Object.keys(bySg).forEach(function (sgId) {
        if (scope && !scope[sgId]) return;
        var sorted = rankWithin(bySg[sgId], ev);
        var rp = tieRanksAndPoints(sorted, function (s) { return valueToNumber(s.value, ev.unit); }, rule);
        var ranked = sorted.map(function (s, idx) {
          var a = athMap[s.athleteId];
          return { teamId: a ? a.teamId : null, athleteId: s.athleteId, value: s.value, isRecord: !!s.isRecord, rank: rp[idx].rank, points: (s.manualPoints != null ? s.manualPoints : rp[idx].points) };
        });
        out.push({ event: ev, subGroupId: sgId, ranked: ranked });
      });
    });
    return out;
  }

  // 接力决赛成绩（按接力队计团体分）
  function relayFinals(state) {
    var meet = state.meet, heats = state.heats, scores = state.scores;
    var rule = Domain.scoringRuleFor(meet); // 全局记分规则（由录取人数派生）
    var out = [];
    meet.events.forEach(function (ev) {
      if (ev.category !== '接力') return;
      var fk = finalKindOf(ev);
      var fHeats = heats.filter(function (h) { return h.eventId === ev.id && h.roundKind === fk; });
      var fids = fHeats.map(function (h) { return h.id; });
      var relayScores = scores.filter(function (s) { return s.eventId === ev.id && s.roundKind === fk && fids.indexOf(s.heatId) >= 0 && s.relayTeamId; });
      if (relayScores.length === 0) return;
      // 按子组分别排名（每个决赛 heat 的真实子组）
      var bySg = {};
      relayScores.forEach(function (s) {
        var h = fHeats.filter(function (x) { return x.id === s.heatId; })[0];
        var sgId = h ? h.subGroupId : null;
        var rt = null;
        if (h && h.relayEntries) { var f = h.relayEntries.filter(function (r) { return r.id === s.relayTeamId; }); if (f.length) rt = f[0]; }
        (bySg[sgId] = bySg[sgId] || []).push({ teamId: rt ? rt.teamId : null, value: s.value, subGroupId: sgId, manualPoints: s.manualPoints });
      });
      Object.keys(bySg).forEach(function (sgId) {
        var arr = bySg[sgId];
        var sorted = arr.slice().filter(function (x) { return x.value !== '' && x.value != null; })
          .sort(function (x, y) { var a = valueToNumber(x.value, ev.unit), b = valueToNumber(y.value, ev.unit); if (a == null) return 1; if (b == null) return -1; return betterIsLower(ev.unit) ? a - b : b - a; });
        var rp = tieRanksAndPoints(sorted, function (x) { return valueToNumber(x.value, ev.unit); }, rule);
        var ranked = sorted.map(function (x, idx) { return { teamId: x.teamId, value: x.value, subGroupId: sgId, rank: rp[idx].rank, points: (x.manualPoints != null ? x.manualPoints : rp[idx].points) }; });
        out.push({ event: ev, subGroupId: sgId, teamBuild: Domain.isTeamBuild(ev), ranked: ranked });
      });
    });
    return out;
  }

  // §6.117：同一人（或接力队）在同一项目 + 同一子组，整个运动会只拿一次破纪录加分。
  // 按赛次 → 比赛单元 → 顺序号 → 分组生成次序取最早的那条破纪录成绩；
  // 之后再破纪录只更新纪录表与备注，不再加分。返回 { "who|eventId|subGroupId": scoreId }。
  function bonusWhoOf(s) { return (s.relayTeamId || s.athleteId || '') + '|' + (s.eventId || '') + '|' + (s.subGroupId || ''); }
  function recordBonusEligibleMap(state) {
    var map = {}, meet = state.meet;
    if (!meet || !meet.recordsBonus || !meet.recordsBonus.enabled) return map;
    var unitOrder = {};
    (meet.timeUnits || []).forEach(function (tu, i) { unitOrder[tu.id] = i; });
    var heatOrder = {};
    (state.heats || []).forEach(function (hh, i) {
      var ri = hh.roundIndex == null ? 0 : hh.roundIndex;
      var ui = unitOrder[hh.timeUnitId] == null ? 9999 : unitOrder[hh.timeUnitId];
      heatOrder[hh.id] = ri * 100000000 + ui * 1000000 + (hh.order || 0) * 1000 + i;
    });
    (state.scores || []).filter(function (s) { return s.isRecord; }).slice().sort(function (a, b) {
      var oa = heatOrder[a.heatId] == null ? 999999999 : heatOrder[a.heatId];
      var ob = heatOrder[b.heatId] == null ? 999999999 : heatOrder[b.heatId];
      return oa - ob;
    }).forEach(function (s) {
      var key = bonusWhoOf(s);
      if (key.charAt(0) === '|' || map[key] != null) return; // 无人员标识 / 已拿过一次
      map[key] = s.id;
    });
    return map;
  }
  Domain.recordBonusEligibleMap = recordBonusEligibleMap;

  // 破纪录加分明细：同组多人各加一次，但同一人同项目跨赛次只加首次。
  // 优先用 score.isRecord 标记（detectRecords 写回，逐人精确）；
  // 无标记时回退旧口径（按本届纪录 isCurrent 每人一条），兼容历史数据。
  function recordBonusMap(state) {
    var meet = state.meet;
    var map = {};
    if (!meet || !meet.recordsBonus || !meet.recordsBonus.enabled) return map;
    var pts = meet.recordsBonus.points || 0;
    var athMap = {}; (state.athletes || []).forEach(function (a) { athMap[a.id] = a; });
    var recScores = (state.scores || []).filter(function (s) { return s.isRecord; });
    if (recScores.length) {
      var elig = recordBonusEligibleMap(state);
      recScores.forEach(function (s) {
        if (elig[bonusWhoOf(s)] !== s.id) return; // §6.117：同人同项目只加首次
        if (s.manualPoints != null) return; // 手动改写加分的不再叠加破纪录分
        var bt = s.teamId || (athMap[s.athleteId] ? athMap[s.athleteId].teamId : null);
        if (bt) map[bt] = (map[bt] || 0) + pts;
      });
      return map;
    }
    (state.records || []).forEach(function (rec) {
      if (!recordForMeet(rec, meet.name)) return; // §6.124：只统计本运动会名称的纪录
      if (!rec.isCurrent) return;
      if (rec.scoreId) {
        var rsc = (state.scores || []).filter(function (s) { return s.id === rec.scoreId; })[0];
        if (rsc && rsc.manualPoints != null) return;
      }
      if (rec.teamId) map[rec.teamId] = (map[rec.teamId] || 0) + pts;
    });
    return map;
  }

  // 团体总分（合并榜，含破纪录加分 + 违规扣分）
  Domain.computeScores = function (state, opts) {
    opts = opts || {};
    var meet = state.meet; if (!meet) return [];
    var teams = state.teams;
    var teamMap = {}; teams.forEach(function (t) { teamMap[t.id] = { teamId: t.id, teamName: t.name, points: 0, recordBonus: 0, penalty: 0, detail: [] }; });
    var ach = eventSubGroupFinals(state, null).concat(relayFinals(state));
    ach.forEach(function (grp) {
      var coeff = grp.event.coefficient || 1;
      grp.ranked.forEach(function (r) {
        if (r.teamId && teamMap[r.teamId]) {
          var pts = (r.points || 0) * coeff;
          teamMap[r.teamId].points += pts;
          teamMap[r.teamId].detail.push({ event: grp.event.name, subGroup: r.subGroupId, rank: r.rank, points: pts });
        }
      });
    });
    var rbMap = recordBonusMap(state);
    Object.keys(rbMap).forEach(function (tid) {
      if (teamMap[tid]) { teamMap[tid].points += rbMap[tid]; teamMap[tid].recordBonus += rbMap[tid]; }
    });
    (state.penalties || []).forEach(function (p) {
      if (p.teamId && teamMap[p.teamId]) { var d = Number(p.points || 0); teamMap[p.teamId].points -= d; teamMap[p.teamId].penalty += d; }
    });
    var list = Object.keys(teamMap).map(function (k) { return teamMap[k]; });
    list.sort(function (a, b) { return b.points - a.points; });
    return list;
  };

  /* ============================================================
   * 8. 破纪录闭环（检测 + 更新 + 提示 + 加分）
   * ============================================================ */
  Domain.detectRecords = function (state) {
    var meet = state.meet, athletes = state.athletes, heats = state.heats, scores = state.scores, records = clone(state.records || []);
    var athMap = {}, teamMap = {};
    athletes.forEach(function (a) { athMap[a.id] = a; });
    (state.teams || []).forEach(function (t) { teamMap[t.id] = t; });
    var brokenList = [], scoreUpdates = [], bonuses = [];
    var excl = entryStatusMap(heats);

    // §6.127（云端同步）：纪录保持者按「比赛单位」记——个人项目记运动员姓名，团体项目（接力/团建，
    // 成绩挂在 relayTeamId、无 athleteId）记代表队名；两者 teamId 都指向代表队，供查询页/公众页显示。
    function holderOf(c) {
      var at = c.athleteId ? athMap[c.athleteId] : null;
      if (at) return { holder: at.name || '', teamId: at.teamId || null };
      var tm = c.teamId ? teamMap[c.teamId] : null;
      return { holder: tm ? tm.name : '', teamId: c.teamId || null };
    }

    // 一届纪录里同一 (event,subGroup) 只保留一条 isCurrent：纪录表始终反映"当前最新"。
    // 同组多人破纪录时，每人各自加一次破纪录分（bonuses 逐人 push），但纪录值取该组最优。
    function recordBroken(ev, sgId, c, baseline) {
      var ho = holderOf(c);
      scoreUpdates.push({ scoreId: c.id, isRecord: true });
      var existing = records.filter(function (r) { return r.eventId === ev.id && r.subGroupId === sgId && r.isCurrent && recordForMeet(r, meet.name); })[0];
      var cv = valueToNumber(c.value, ev.unit), ev0 = existing ? valueToNumber(existing.value, ev.unit) : null;
      var better = cv != null && (ev0 == null || (betterIsLower(ev.unit) ? cv < ev0 : cv > ev0));
      if (existing) {
        if (better) { existing.value = c.value; existing.holder = ho.holder; existing.teamId = ho.teamId; existing.meetName = meet.name; existing.year = (meet.startDate || '').slice(0, 4); }
        existing.scoreId = c.id;
      } else {
        records.push({ id: uid('rc'), eventId: ev.id, subGroupId: sgId, value: c.value, holder: ho.holder, teamId: ho.teamId, meetName: meet.name, year: (meet.startDate || '').slice(0, 4), isCurrent: true, scoreId: c.id });
      }
      var bt = ho.teamId;
      if (bt && meet.recordsBonus && meet.recordsBonus.enabled) bonuses.push({ teamId: bt, points: meet.recordsBonus.points || 0 });
      brokenList.push({ eventId: ev.id, subGroupId: sgId, value: c.value, holder: ho.holder, teamId: bt, scoreId: c.id, who: c.athleteId || c.relayTeamId });
    }

    // 手动「破纪录已加分」标记：成绩确实优于基线（或无基线时操作员断言）才算
    function manualCandidates(hs, groupScores, cands, baseline, ev) {
      var statusOf = {}, statusRelayOf = {};
      hs.forEach(function (h) {
        (h.entries || []).forEach(function (en) { if (en.status) statusOf[en.athleteId] = en.status; });
        (h.relayEntries || []).forEach(function (rt) { if (rt.status) statusRelayOf[rt.id] = rt.status; });
      });
      groupScores.forEach(function (s) {
        var st = s.relayTeamId ? statusRelayOf[s.relayTeamId] : statusOf[s.athleteId];
        if (st !== '破纪录' && st !== '破纪录已加分') return; // 兼容旧数据里的旧文案
        if (cands.indexOf(s) >= 0) return;
        var n = valueToNumber(s.value, ev.unit);
        if (n == null) return;
        if (baseline == null || (betterIsLower(ev.unit) ? n < baseline : n > baseline)) cands.push(s);
      });
    }

    meet.events.forEach(function (ev) {
      var isTrack = ev.type === 'track';
      var lower = betterIsLower(ev.unit);
      var unitOrder = {};
      (meet.timeUnits || []).forEach(function (tu, i) { unitOrder[tu.id] = i; });

      if (!isTrack) {
        // —— 田赛（远度/高度等）：保持原口径，仅决赛、整轮所有人共同与往届基线比，取最好为新纪录 ——
        var fk = finalKindOf(ev);
        var fHeats = heats.filter(function (h) { return h.eventId === ev.id && h.roundKind === fk; });
        var fIds = fHeats.map(function (h) { return h.id; });
        var fScores = scores.filter(function (s) {
          return s.eventId === ev.id && s.roundKind === fk && fIds.indexOf(s.heatId) >= 0;
        }).filter(function (s) { return !(excl[s.heatId] && excl[s.heatId][s.athleteId]); });
        if (fScores.length === 0) return;
        var fBySg = {};
        fScores.forEach(function (s) { (fBySg[s.subGroupId] = fBySg[s.subGroupId] || []).push(s); });
        Object.keys(fBySg).forEach(function (sgId) {
          var hist = records.filter(function (r) { return r.eventId === ev.id && r.subGroupId === sgId && !r.isCurrent && recordForMeet(r, meet.name); });
          var baseline = null;
          hist.forEach(function (r) { var n = valueToNumber(r.value, ev.unit); if (n == null) return; if (baseline == null || (lower ? n < baseline : n > baseline)) baseline = n; });
          var all = fBySg[sgId];
          var cands = rankWithin(all, ev).filter(function (s) {
            if (baseline == null) return false;
            var n = valueToNumber(s.value, ev.unit);
            return n != null && (lower ? n < baseline : n > baseline);
          });
          manualCandidates(fHeats.filter(function (h) { return h.subGroupId === sgId; }), all, cands, baseline, ev);
          cands.forEach(function (c) { recordBroken(ev, sgId, c, baseline); });
        });
        return;
      }

      // —— 径赛：预赛 + 决赛都参与，把所有赛次的分组按时间顺序统一排队 ——
      // 基线从往届纪录开始，跨赛次、跨分组一路滚动：同组多人破同一旧纪录都加分，
      // 该组最好成绩定为新纪录，后续分组（含后续赛次）只有破这个新纪录才算破纪录。
      var evHeats = heats.filter(function (h) { return h.eventId === ev.id; });
      var evHeatIds = evHeats.map(function (h) { return h.id; });
      var evScores = scores.filter(function (s) {
        return s.eventId === ev.id && evHeatIds.indexOf(s.heatId) >= 0;
      }).filter(function (s) { return !(excl[s.heatId] && excl[s.heatId][s.athleteId]); });
      if (evScores.length === 0) return;
      var bySg = {};
      evScores.forEach(function (s) { (bySg[s.subGroupId] = bySg[s.subGroupId] || []).push(s); });
      Object.keys(bySg).forEach(function (sgId) {
        // 初始基线 = 往届纪录最优值；本届纪录(isCurrent)是判定过程中的滚动结果，不作独立基线
        var hist = records.filter(function (r) { return r.eventId === ev.id && r.subGroupId === sgId && !r.isCurrent && recordForMeet(r, meet.name); });
        var baseline = null;
        hist.forEach(function (r) { var n = valueToNumber(r.value, ev.unit); if (n == null) return; if (baseline == null || (lower ? n < baseline : n > baseline)) baseline = n; });

        var sgHeats = evHeats.filter(function (h) { return h.subGroupId === sgId; }).slice().sort(function (a, b) {
          var ra = a.roundIndex == null ? 0 : a.roundIndex, rb = b.roundIndex == null ? 0 : b.roundIndex;
          if (ra !== rb) return ra - rb; // 赛次先后：预赛 → 决赛
          var ua = unitOrder[a.timeUnitId] == null ? 9999 : unitOrder[a.timeUnitId];
          var ub = unitOrder[b.timeUnitId] == null ? 9999 : unitOrder[b.timeUnitId];
          if (ua !== ub) return ua - ub;
          var oa = a.order || 0, ob = b.order || 0;
          if (oa !== ob) return oa - ob;
          return heats.indexOf(a) - heats.indexOf(b);
        });
        sgHeats.forEach(function (h) {
          var groupScores = evScores.filter(function (s) { return s.heatId === h.id; });
          if (groupScores.length === 0) return;
          // 同组多人破同一（组开始时的）旧纪录都要加分：固定本组判定用的快照基线
          var groupBaseline = baseline;
          var cands = groupScores.filter(function (s) {
            if (groupBaseline == null) return false;
            var n = valueToNumber(s.value, ev.unit);
            return n != null && (lower ? n < groupBaseline : n > groupBaseline);
          });
          manualCandidates([h], groupScores, cands, groupBaseline, ev);
          if (cands.length === 0) return;
          var groupBest = null, groupBestScore = null;
          cands.forEach(function (c) {
            recordBroken(ev, sgId, c, groupBaseline);
            var n = valueToNumber(c.value, ev.unit);
            if (n != null && (groupBest == null || (lower ? n < groupBest : n > groupBest))) { groupBest = n; groupBestScore = c; }
          });
          // 该组最好成绩定为新纪录并更新基线：下一组及以后（含后续赛次）只有破这个新纪录才算
          if (groupBestScore) {
            var ho = holderOf(groupBestScore);
            var existing = records.filter(function (r) { return r.eventId === ev.id && r.subGroupId === sgId && r.isCurrent && recordForMeet(r, meet.name); })[0];
            if (existing) {
              existing.value = groupBestScore.value; existing.holder = ho.holder;
              existing.teamId = ho.teamId; existing.meetName = meet.name;
              existing.year = (meet.startDate || '').slice(0, 4); existing.scoreId = groupBestScore.id;
            } else {
              records.push({ id: uid('rc'), eventId: ev.id, subGroupId: sgId, value: groupBestScore.value, holder: ho.holder, teamId: ho.teamId, meetName: meet.name, year: (meet.startDate || '').slice(0, 4), isCurrent: true, scoreId: groupBestScore.id });
            }
            baseline = groupBest;
          }
        });
      });
    });
    return { records: records, scoreUpdates: scoreUpdates, bonuses: bonuses, brokenList: brokenList };
  };

  /* ============================================================
   * 9. 纪录查询
   * ============================================================ */
  Domain.queryRecords = function (state, filters) {
    filters = filters || {};
    var meet = state.meet, records = state.records || [];
    // §6.124：纪录按运动会名称隔离——只呈现本名称的纪录，其它运动会的纪录保留但不显示。
    records = records.filter(function (r) { return recordForMeet(r, meet ? meet.name : ''); });
    var evMap = {}; (meet ? meet.events : []).forEach(function (e) { evMap[e.id] = e; });
    var sgMap = {}; (meet ? Domain.allSubGroups(meet) : []).forEach(function (s) { sgMap[s.id] = s; });
    var teamMap = {}; state.teams.forEach(function (t) { teamMap[t.id] = t; });

    // 计算"本届是否已打破该往届纪录"
    function currentBest(eventId, subGroupId) {
      var cur = records.filter(function (r) { return r.isCurrent && r.eventId === eventId && r.subGroupId === subGroupId; });
      if (cur.length === 0) return null;
      var ev = evMap[eventId]; if (!ev) return cur[0];
      var lower = betterIsLower(ev.unit);
      var best = cur[0];
      cur.forEach(function (r) { var n = valueToNumber(r.value, ev.unit), b = valueToNumber(best.value, ev.unit); if (n != null && (b == null || (lower ? n < b : n > b))) best = r; });
      return best;
    }

    var rows = records.map(function (r) {
      var ev = evMap[r.eventId]; var sg = sgMap[r.subGroupId];
      // §6.128（云端同步）：团建纪录的 subGroupId 是大组 id（虚拟子组键），sgMap 里没有；
      // 用 unitNameOf 统一解析——大组 id 显示大组名，子组 id 显示子组名。
      var unitName = (sg && sg.name) || Domain.unitNameOf(meet, r.subGroupId);
      var isBroken = false;
      if (!r.isCurrent) { var cb = currentBest(r.eventId, r.subGroupId); if (cb) { var n = valueToNumber(cb.value, ev.unit), b = valueToNumber(r.value, ev.unit); if (n != null && b != null) { var lower = betterIsLower(ev.unit); isBroken = lower ? n < b : n > b; } } }
      return {
        id: r.id, eventId: r.eventId, eventName: ev ? ev.name : '?', subGroupId: r.subGroupId, subGroupName: unitName || '?',
        type: ev ? ev.type : '', value: r.value, holder: r.holder, teamName: r.teamId && teamMap[r.teamId] ? teamMap[r.teamId].name : '',
        meetName: r.meetName, year: r.year, isCurrent: !!r.isCurrent, isBrokenByCurrent: isBroken
      };
    });

    rows = rows.filter(function (r) {
      if (filters.eventId && r.eventId !== filters.eventId) return false;
      if (filters.subGroupId && r.subGroupId !== filters.subGroupId) return false;
      if (filters.type && r.type !== filters.type) return false;
      if (filters.holder && r.holder.indexOf(filters.holder) < 0) return false;
      if (filters.year && String(r.year).indexOf(String(filters.year)) < 0) return false;
      if (filters.scope === 'historical' && r.isCurrent) return false;
      if (filters.scope === 'current' && !r.isCurrent) return false;
      return true;
    });
    rows.sort(function (a, b) { if (a.eventName !== b.eventName) return a.eventName < b.eventName ? -1 : 1; if (a.subGroupName !== b.subGroupName) return a.subGroupName < b.subGroupName ? -1 : 1; return (b.year || 0) - (a.year || 0); });
    return rows;
  };

  Domain.buildRecordsExportRows = function (state) {
    var meet = state.meet, records = state.records || [];
    // §6.124：导出的「新纪录表」同样只含本运动会名称的纪录，避免把别的运动会纪录带进下届。
    records = records.filter(function (r) { return recordForMeet(r, meet ? meet.name : ''); });
    var evMap = {}; (meet ? meet.events : []).forEach(function (e) { evMap[e.id] = e; });
    var sgMap = {}; (meet ? Domain.allSubGroups(meet) : []).forEach(function (s) { sgMap[s.id] = s; });
    var teamMap = {}; state.teams.forEach(function (t) { teamMap[t.id] = t; });
    // 每个 (event,subGroup) 取最优纪录导出（优先本届）
    var best = {};
    records.forEach(function (r) {
      var k = r.eventId + '|' + r.subGroupId;
      if (!best[k]) { best[k] = r; return; }
      var ev = evMap[r.eventId]; if (!ev) return;
      var lower = betterIsLower(ev.unit);
      var n = valueToNumber(r.value, ev.unit), b = valueToNumber(best[k].value, ev.unit);
      if (n != null && (b == null || (lower ? n < b : n > b) || (!best[k].isCurrent && r.isCurrent))) best[k] = r;
    });
    return Object.keys(best).map(function (k) {
      var r = best[k];
      // §6.128（云端同步）：团建纪录以大组 id 为虚拟子组键，用 unitNameOf 同时兼容大组 / 子组显示名。
      return { '项目': evMap[r.eventId] ? evMap[r.eventId].name : '', '子组': Domain.unitNameOf(meet, r.subGroupId), '成绩': r.value, '保持者': r.holder, '代表队': r.teamId && teamMap[r.teamId] ? teamMap[r.teamId].name : '', '届次': r.meetName, '年份': r.year };
    });
  };

  /* ============================================================
   * 10. 打印数据构造
   * ============================================================ */
  Domain.buildTeamRosterPrint = function (state) {
    var teams = state.teams, athletes = state.athletes, meet = state.meet;
    var sgMap = {}; Domain.allSubGroups(meet).forEach(function (s) { sgMap[s.id] = s; });
    var evMap = {}; meet.events.forEach(function (e) { evMap[e.id] = e; });
    var teamMap = {}; teams.forEach(function (t) { teamMap[t.id] = []; });
    athletes.forEach(function (a) { if (teamMap[a.teamId]) teamMap[a.teamId].push(a); });
    return teams.map(function (t) {
      return {
        team: t.name,
        leader: t.leader || '',
        coach: t.coach || '',
        members: teamMap[t.id].map(function (a) {
          var sg = sgMap[a.subGroupId];
          return {
            number: a.number, name: a.name,
            subGroup: sg ? sg.name : '',
            gender: sg ? (sg.gender || '') : '',
            events: a.registeredEventIds.map(function (eid) { return evMap[eid] ? evMap[eid].name : ''; }).join('、')
          };
        })
      };
    });
  };
  // 时间单元标题：优先用已填的 unit.date，否则由 meet.startDate + 单元序号推算「M月D日 上午/下午」
  // （每半天一个单元：index 偶数=上午、奇数=下午；date 取 startDate + floor(index/2) 天）
  function _parseDate(s) { if (!s) return null; var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s); if (!m) return null; return new Date(+m[1], +m[2] - 1, +m[3]); }
  function _fmtMD(d) { return (d.getMonth() + 1) + '月' + d.getDate() + '日'; }
  Domain.unitDateLabel = function (unit, index, startDate) {
    var name = unit && unit.name ? unit.name : '';
    var period = '';
    if (name.indexOf('上午') >= 0) period = '上午';
    else if (name.indexOf('下午') >= 0) period = '下午';
    else if (typeof index === 'number') period = (index % 2 === 0) ? '上午' : '下午';
    var md = null;
    if (unit && unit.date) { var pd = _parseDate(unit.date); if (pd) md = _fmtMD(pd); }
    if (!md && startDate) {
      var day = (typeof index === 'number') ? (Math.floor(index / 2) + 1) : 1;
      var sd = _parseDate(startDate);
      if (sd) { sd.setDate(sd.getDate() + (day - 1)); md = _fmtMD(sd); }
    }
    if (md) return md + (period ? ' ' + period : '');
    return name || ('第' + ((typeof index === 'number' ? index + 1 : 1)) + '单元');
  };

  Domain.buildSchedulePrint = function (state) {
    var meet = state.meet, session = state.session;
    var athletes = state.athletes || [];
    var heats = state.heats || [];
    var evMap = {}; meet.events.forEach(function (e) { evMap[e.id] = e; });
    var unitMap = {}; meet.timeUnits.forEach(function (t) { unitMap[t.id] = t; });
    var sgMap = {}; Domain.allSubGroups(meet).forEach(function (s) { sgMap[s.id] = s; });
    // 普通项目（非接力）每个 (项目×子组) 的报名人数，用于日程显示「X人 Y组」
    var counts = Domain.countParticipants(athletes, meet);
    // 每个 (项目×子组×赛次) 的实际分组（组）数量
    var heatCountMap = {}; // key: eventId|subGroupId|roundIndex -> 组数
    heats.forEach(function (h) {
      if (h.eventId == null) return;
      var key = h.eventId + '|' + (h.subGroupId || '') + '|' + (typeof h.roundIndex === 'number' ? h.roundIndex : -1);
      heatCountMap[key] = (heatCountMap[key] || 0) + 1;
    });
    // 接力（团体）：预先统计每个 (项目×子组) 的参赛代表队数，用于日程显示「N队 · M组」
    var relayTeams = {}; // eventId -> sgId -> {teamId:true}
    (state.athletes || []).forEach(function (at) {
      if (!at.teamId) return;
      meet.events.forEach(function (e) {
        if (e.category !== '接力') return;
        relayTeams[e.id] = relayTeams[e.id] || {};
        relayTeams[e.id][at.subGroupId] = relayTeams[e.id][at.subGroupId] || {};
        relayTeams[e.id][at.subGroupId][at.teamId] = true;
      });
    });
    return meet.timeUnits.map(function (u, uIdx) {
      var items = session.assignments.filter(function (a) { return a.timeUnitId === u.id; });
      // 同一单元内：先按类型归并（径赛在前、田赛在后），再按比赛顺序号升序；
      // 并分类型重新编号（径赛第1项、第2项…，田赛第1项…），插入「径赛/田赛」表内分组标题。
      var track = [], field = [];
      items.forEach(function (a) {
        var ev = evMap[a.eventId];
        var isRelay = !!(ev && ev.category === '接力');
        var teamCount = (isRelay && relayTeams[a.eventId] && relayTeams[a.eventId][a.subGroupId]) ? Object.keys(relayTeams[a.eventId][a.subGroupId]).length : 0;
        var grp = (isRelay && teamCount > 0) ? Math.ceil(teamCount / (Domain.lanesForEvent(meet, ev) || 8)) : 0;
        // 该场次的具体赛次：仅显示当前这一轮（用编排的 roundIndex 定位），而不是整条赛次链「预赛→决赛」
        // §6.77：按该场次所属子组的赛次链定位赛次名（不再用项目默认链一刀切）。
        var aRounds = Domain.roundsFor(ev, a.subGroupId);
        var roundKind = (typeof a.roundIndex === 'number' && aRounds[a.roundIndex]) ? aRounds[a.roundIndex].kind : (a.roundKind || (aRounds[0] ? aRounds[0].kind : ''));
        // 人数·组数：接力显示「N队 · M组」；普通项目显示「X人 Y组」（Y 优先取实际分组数，未生成分组时按容量估算）
        var participant;
        if (isRelay) {
          participant = teamCount > 0 ? (teamCount + '队 · ' + grp + '组') : '';
        } else {
          var pc = (counts[a.eventId] && counts[a.eventId].bySubGroup[a.subGroupId]) ? counts[a.eventId].bySubGroup[a.subGroupId] : 0;
          if (pc > 0) {
            var gcKey = a.eventId + '|' + (a.subGroupId || '') + '|' + (typeof a.roundIndex === 'number' ? a.roundIndex : -1);
            var gc = heatCountMap[gcKey] || Domain.suggestGroupCount(meet, ev, pc);
            participant = pc + '人 ' + gc + '组';
          } else participant = '';
        }
        (ev && ev.type === 'field' ? field : track).push({
          name: ev ? ev.name : '',
          order: a.order,
          subGroup: (a.subGroupId && sgMap[a.subGroupId]) ? sgMap[a.subGroupId].name : '',
          round: roundKind,
          isRelay: isRelay,
          participant: participant
        });
      });
      [track, field].forEach(function (arr) { arr.sort(function (x, y) { return (x.order || 0) - (y.order || 0); }); });
      var events = [];
      [['track', '径赛', track], ['field', '田赛', field]].forEach(function (g) {
        g[2].forEach(function (e, i) { e.seq = i + 1; e.groupLabel = (i === 0) ? g[1] : null; events.push(e); });
      });
      return { unit: u, unitLabel: Domain.unitDateLabel(u, uIdx, meet.startDate), events: events };
    });
  };
  Domain.buildGroupingPrint = function (state) {
    var meet = state.meet, heats = state.heats, athletes = state.athletes, teams = state.teams;
    var evMap = {}; meet.events.forEach(function (e) { evMap[e.id] = e; });
    var sgMap = {}; Domain.allSubGroups(meet).forEach(function (s) { sgMap[s.id] = s; });
    var athMap = {}; athletes.forEach(function (a) { athMap[a.id] = a; });
    var teamMap = {}; teams.forEach(function (t) { teamMap[t.id] = t; });
    var unitMap = {}; meet.timeUnits.forEach(function (t) { unitMap[t.id] = t; });
    var unitNumById = {}; (meet.timeUnits || []).forEach(function (u, idx) { unitNumById[u.id] = idx + 1; });
    // 与 generateHeats / 日程「按单元排序」完全一致的多键排序：
    // (单元 → 类型 → 比赛顺序 → 项目 → 子组 → 赛次)，保证竞赛分组与日程顺序一一对应。
    // 缺顺序号的项目统一排到本单元末尾（>0 ? order : 9999），与 generateHeats 一致。
    function hTypeOf(h) { var e = evMap[h.eventId]; return (e && e.type === 'field') ? 1 : 0; }
    var sorted = heats.slice().sort(function (x, y) {
      var ux = unitNumById[x.timeUnitId] || 9999, uy = unitNumById[y.timeUnitId] || 9999;
      if (ux !== uy) return ux - uy;
      var tx = hTypeOf(x), ty = hTypeOf(y);
      if (tx !== ty) return tx - ty; // 同单元内：径赛(track)在前、田赛(field)在后（先类型）
      var ox = x.order > 0 ? x.order : 9999, oy = y.order > 0 ? y.order : 9999;
      if (ox !== oy) return ox - oy; // 同单元同类型内按比赛顺序号升序（先顺序）
      var enx = evMap[x.eventId] ? evMap[x.eventId].name : '', eny = evMap[y.eventId] ? evMap[y.eventId].name : '';
      if (enx !== eny) return enx < eny ? -1 : 1;
      var sgx = sgMap[x.subGroupId] ? sgMap[x.subGroupId].name : '', sgy = sgMap[y.subGroupId] ? sgMap[y.subGroupId].name : '';
      if (sgx !== sgy) return sgx < sgy ? -1 : 1;
      return (x.roundKind || '') < (y.roundKind || '') ? -1 : 1;
    });
    // 聚合为 (单元 → 类别 → 项目) 分层
    var byUnit = {};
    sorted.forEach(function (h) {
      var uName = unitMap[h.timeUnitId] ? unitMap[h.timeUnitId].name : '?';
      var ev = evMap[h.eventId];
      var eName = ev ? ev.name : '?';
      var sgName = Domain.unitNameOf(meet, h.subGroupId);
      var type = (ev && ev.type === 'track') ? 'track' : 'field';
      var title = sgName + eName + (h.roundKind || ''); // 组别 + 项目 + 赛次
      var u = byUnit[uName] = byUnit[uName] || { unit: uName, types: {} };
      var t = u.types[type] = u.types[type] || { type: type, label: type === 'track' ? '径赛' : '田赛', events: {} };
      var e = t.events[title] = t.events[title] || { title: title, heats: [] };
      e.heats.push(h);
    });
    // 组装有序结构：单元 → [径赛, 田赛] → 项目（含连续序号在渲染时分配）
    var out = [];
    meet.timeUnits.forEach(function (uObj, uIdx) {
      var uName = uObj.name; var u = byUnit[uName]; if (!u) return;
      var catArr = [];
      ['track', 'field'].forEach(function (type) {
        if (!u.types[type]) return;
        var t = u.types[type];
          var evArr = Object.keys(t.events).map(function (k) {
          var e = t.events[k];
          var orderNo = (e.heats[0] && e.heats[0].order) || 0;
          var firstEv = evMap[e.heats[0] ? e.heats[0].eventId : null];
          var isRelay = !!(firstEv && firstEv.category === '接力');
          var isNonLane = Domain.isNonLaneEvent(firstEv);
          var laneCount = (firstEv && firstEv.type === 'track' && !isNonLane) ? Domain.lanesForEvent(meet, firstEv) : 0;
          var relayPri = isRelay ? Domain.LANE_PRIORITY.filter(function (l) { return l <= laneCount; }) : [];
          var heatsArr = e.heats.map(function (h, i) {
            var entries;
            if (h.relayEntries && h.relayEntries.length) {
              // 接力：只填 道次 + 代表队（无 号码/姓名）
              entries = h.relayEntries.map(function (rt, idx) {
                return { lane: rt.lane != null ? rt.lane : (relayPri[idx] != null ? relayPri[idx] : (idx + 1)), name: '', number: '', team: Domain.teamShort(teamMap[rt.teamId]) };
              });
            } else {
              entries = (h.entries || []).map(function (en) {
                var a = athMap[en.athleteId];
                // §6.80：兼容早期/外部导入的分组数据——条目可能没有 athleteId，
                // 只有 number/name/team 字面量。此时不得解引用 a.teamId（会抛错导致
                // 整本秩序册导不出来），退回条目自带的字段渲染。
                return {
                  lane: en.lane,
                  name: a ? a.name : (en.name || '?'),
                  number: a ? a.number : (en.number || ''),
                  team: a ? Domain.teamShort(teamMap[a.teamId])
                          : (Domain.teamShort(teamMap[en.teamId]) || en.team || '')
                };
              });
            }
            return { no: i + 1, entries: entries };
          });
          var totalAth = 0; heatsArr.forEach(function (hh) { totalAth += hh.entries.length; });
          // 后续赛次（预赛之后的复赛/半决赛/决赛）尚未晋级时，该分组为空壳：
          // 显示上一轮「录取队数 / 人数」、不显示表格（如「8队 1组」而非「0队 1组」）。
          // 接力同样适用：relayEntries 也为空即视为空壳（接力 heat 的 entries 恒为空）。
          var isShell = e.heats.length > 0 && e.heats.every(function (h) { return h.roundIndex > 0 && (h.entries ? h.entries.length : 0) === 0 && (h.relayEntries ? h.relayEntries.length : 0) === 0; });
          var qualifierCount = 0;
          if (isShell) {
            e.heats.forEach(function (h) {
              var ev2 = evMap[h.eventId];
              if (ev2 && h.roundIndex > 0) {
                // §6.77：空壳上一轮的录取人数按该子组自己的赛次链取。
                var prev = Domain.roundsFor(ev2, h.subGroupId)[h.roundIndex - 1];
                if (prev) qualifierCount += (prev.qualifierBySubGroup && prev.qualifierBySubGroup[h.subGroupId]) || prev.qualifierCount || 0;
              }
            });
          }
          var evSubGroupId = e.heats[0] ? e.heats[0].subGroupId : null;
          var evSubGroupName = sgMap[evSubGroupId] ? sgMap[evSubGroupId].name : '';
          return { title: e.title, heats: heatsArr, groupCount: heatsArr.length, athleteCount: totalAth, isRelay: isRelay, unitLabel: isRelay ? '队' : '人', laneCount: laneCount, orderNo: orderNo, noLane: isNonLane, isFinalShell: isShell, qualifierCount: qualifierCount, round: (e.heats[0] ? e.heats[0].roundKind : ''), subGroup: evSubGroupName, eventName: (firstEv ? firstEv.name : ''), eventType: type };
        });
        // 与 buildSchedulePrint 完全一致：同类型内先按「比赛顺序号」升序，再按 title 稳定排序，
        // 保证竞赛分组与日程表的项目顺序一一对应（修复「竞赛分组顺序与日程不一致」的问题）。
        evArr.sort(function (x, y) {
          var ox = x.orderNo || 0, oy = y.orderNo || 0;
          if (ox !== oy) return ox - oy;
          return x.title < y.title ? -1 : (x.title > y.title ? 1 : 0);
        });
        catArr.push({ type: type, label: t.label, events: evArr });
      });
      out.push({ unit: uName, unitLabel: Domain.unitDateLabel(uObj, uIdx, meet.startDate), categories: catArr });
    });
    return out;
  };
  // 竞赛检录单打印模型：按「竞赛分组结果」的既有分组逐组生成检录单块。
  // - 径赛（含道次/抢道）：列=运动员（道次或顺序），行=号码/姓名/单位/成绩/名次/备注。
  // - 田赛：一张表含「预赛3次试跳 + 决赛3次试跳 = 共6次试跳」+ 最好成绩 + 名次，竖向名单每页 20 人。
  // - 有预赛但尚未晋级的决赛：不再生成检录单（2026-11-08 用户要求）。
  // 竞赛检录单打印模型：按「竞赛分组结果」的既有分组逐组生成检录单块。
  // 直接基于原始 heats 排序（与 buildGroupingPrint / 日程 完全一致的多键排序），
  // 逐 heat 生成块，避免依赖分组聚合后丢失的 roundKind/roundIndex 字段。
  // - 径赛（含道次/抢道）：列=运动员（道次或顺序），行=号码/姓名/单位/成绩/名次/备注。
  // - 直接决赛（无预赛轮次）的径赛 / 接力：副标题前加「共X人 / 共X队」，与田赛口径一致。
  // - 田赛：一张表含「预赛3次试跳 + 决赛3次试跳 = 共6次试跳」+ 最好成绩 + 名次，竖向名单每页 20 人。
  Domain.buildCheckinPrint = function (state) {
    var meet = state.meet, heats = state.heats, athletes = state.athletes, teams = state.teams;
    var evMap = {}; meet.events.forEach(function (e) { evMap[e.id] = e; });
    var sgMap = {}; Domain.allSubGroups(meet).forEach(function (s) { sgMap[s.id] = s; });
    var athMap = {}; athletes.forEach(function (a) { athMap[a.id] = a; });
    var teamMap = {}; teams.forEach(function (t) { teamMap[t.id] = t; });
    var unitNumById = {}; (meet.timeUnits || []).forEach(function (u, idx) { unitNumById[u.id] = idx + 1; });
    function hTypeOf(h) { var e = evMap[h.eventId]; return (e && e.type === 'field') ? 1 : 0; }
    // 与 buildGroupingPrint 完全一致的多键排序，保证竞赛检录单顺序与日程/分组一致
    var sorted = heats.slice().sort(function (x, y) {
      var ux = unitNumById[x.timeUnitId] || 9999, uy = unitNumById[y.timeUnitId] || 9999;
      if (ux !== uy) return ux - uy;
      var tx = hTypeOf(x), ty = hTypeOf(y); if (tx !== ty) return tx - ty;
      var ox = x.order > 0 ? x.order : 9999, oy = y.order > 0 ? y.order : 9999; if (ox !== oy) return ox - oy;
      var enx = evMap[x.eventId] ? evMap[x.eventId].name : '', eny = evMap[y.eventId] ? evMap[y.eventId].name : '';
      if (enx !== eny) return enx < eny ? -1 : 1;
      var sgx = sgMap[x.subGroupId] ? sgMap[x.subGroupId].name : '', sgy = sgMap[y.subGroupId] ? sgMap[y.subGroupId].name : '';
      if (sgx !== sgy) return sgx < sgy ? -1 : 1;
      return (x.roundKind || '') < (y.roundKind || '') ? -1 : 1;
    });
    // 计算每个 (项目+子组+赛次) 的分组总数 groupCount、组内序号 no、项目总人数 headMap，
    // 以及「该项目是否安排过预赛」prelimSet（用于识别直接决赛）。
    var groupMap = {}, headMap = {}, prelimSet = {};
    sorted.forEach(function (h) {
      var key = h.eventId + '|' + h.subGroupId + '|' + (h.roundKind || '');
      (groupMap[key] = groupMap[key] || []).push(h);
      headMap[key] = (headMap[key] || 0) + (h.entries ? h.entries.length : 0) + (h.relayEntries ? h.relayEntries.length : 0);
      if (!/决赛/.test(h.roundKind || '')) prelimSet[h.eventId + '|' + h.subGroupId] = true;
    });
    // 田赛每页 20 人（用户 2026-11-08 要求：留足手写空间）。先排满第一页，放不下的才顺延，
    // 避免出现「第一页只有标题、表格全跑到下一页」的空白页。
    // §C.31：跳高高度空白格 22→26，前四列压缩后仍铺满整页宽度。
    var FIELD_PAGE = 20, HJ_HEIGHT_COLS = 26, blocks = [], fieldDone = {};
    // §C.32：田赛检录单版式改按「竞赛类别」通用分类（项目 category 优先，项目名/单位兜底），
    // 不再逐个项目名硬编码——以后新增项目只要类别或名字符合，就自动套用对应版式：
    //   height   高度(跳高/撑杆跳等)          → 高度成绩记录表
    //   count    个数/次数(引体向上/仰卧起坐/俯卧撑/跳绳等) → 只留一列「最终成绩」
    //   distance 远度/投掷(跳远/三级跳远/铅球/标枪/铁饼/链球/实心球等) → 预赛最好成绩 + 最终成绩
    //   其他     → 保持普通田赛版式（预赛/决赛试跳 + 最好成绩 + 名次）
    // 仅影响检录单版式，不影响成绩录入、计分与纪录判定。
    function fieldMeasureKind(ev) {
      if (!ev || ev.type !== 'field') return '';
      var n = ev.name || '', cat = ev.category || '', unit = ev.unit || '';
      if (cat === '高度' || /跳高|撑杆|撑竿|杆跳/.test(n)) return 'height';
      if (cat === '个数' || unit === '次' || /引体|仰卧|俯卧|个数|数量|跳绳|计数/.test(n)) return 'count';
      if (cat === '远度' || /跳远|三级|投|掷|铅球|标枪|铁饼|链球|实心球|远度|沙坑/.test(n)) return 'distance';
      return '';
    }
    function trialWord(ev) { var n = (ev && ev.name) || ''; if (/投|掷|铅球|铁饼|标枪|链球|实心球/.test(n)) return '试投'; return '试跳'; }
    function isHighJump(ev) { return fieldMeasureKind(ev) === 'height'; }
    function isLongJumpLike(ev) { return fieldMeasureKind(ev) === 'distance'; }
    function isSingleScoreField(ev) { return fieldMeasureKind(ev) === 'count'; }
    function maxLane(items) { var m = 0; items.forEach(function (it) { var l = Number(it.lane); if (l > m) m = l; }); return m; }
    // 道次补齐（用户 2026-11-09 要求）：按 1..N 全部占位，没有运动员的道次留空，
    // 同项目各组的列固定对齐，上下对照不会看错。与「竞赛分组结果」的 maxLane 口径一致。
    // 若实际道次号超出配置道数，以较大者为准，绝不丢人。
    function laneColumns(items, laneTotal, make) {
      var byLane = {}, spare = [];
      items.forEach(function (it) {
        var l = Number(it.lane);
        if (l >= 1 && !byLane[l]) byLane[l] = it; else spare.push(it);
      });
      var next = 1;
      spare.forEach(function (it) { while (byLane[next]) next++; byLane[next] = it; });
      var out = [];
      for (var L = 1; L <= laneTotal; L++) out.push(make(byLane[L], L));
      return out;
    }
    sorted.forEach(function (h) {
      var ev = evMap[h.eventId]; if (!ev) return;
      var sgName = Domain.unitNameOf(meet, h.subGroupId);
      var isRelay = ev.category === '接力';
      var isNonLane = Domain.isNonLaneEvent(ev);
      var laneCount = (ev.type === 'track' && !isNonLane) ? Domain.lanesForEvent(meet, ev) : 0;
      var key = h.eventId + '|' + h.subGroupId + '|' + (h.roundKind || '');
      var grp = groupMap[key];
      var no = grp.indexOf(h) + 1;
      var groupCount = grp.length;
      // 后续赛次尚未晋级（有预赛、但决赛还没有晋级运动员）→ 不再输出空壳检录单，
      // 直接整条跳过；等晋级名单生成后才会出现在检录单里（用户 2026-11-08 要求）。
      var entryCount = (h.entries ? h.entries.length : 0) + (h.relayEntries ? h.relayEntries.length : 0);
      if (h.roundIndex > 0 && entryCount === 0) return;
      // 直接决赛（项目没有预赛轮次，第一轮即决赛）的径赛/接力，与田赛一样在副标题最前加人数；
      // 有预赛的径赛仍只显示「共X组 第N组」，不重复堆人数。
      var directFinal = /决赛/.test(h.roundKind || '') && !prelimSet[h.eventId + '|' + h.subGroupId];
      var headPrefix = directFinal ? ('共' + (headMap[key] || 0) + (isRelay ? '队' : '人') + '　') : '';
      var sub = headPrefix + sgName + ev.name + '　' + h.roundKind + '　共' + groupCount + '组　第' + no + '组';
      if (ev.type === 'field') {
        // 田赛：按（项目+子组）聚合成一张合并检录单，预赛试跳 + 决赛试跳 + 最好成绩 + 名次 同表
        var fkey = h.eventId + '|' + h.subGroupId;
        if (fieldDone[fkey]) return;
        fieldDone[fkey] = true;
        var prelimHeat = null;
        sorted.forEach(function (g) { if (g.eventId === h.eventId && g.subGroupId === h.subGroupId && g.roundIndex === 0) prelimHeat = g; });
        if (!prelimHeat) prelimHeat = h;
        var fEntries = (prelimHeat.entries || []).map(function (en) {
          var a = athMap[en.athleteId];
          return { number: a ? a.number : '', name: a ? a.name : '?', team: a ? Domain.teamShort(teamMap[a.teamId]) : '' };
        });
        // 田赛检录单固定为「预赛3次试跳 + 决赛3次试跳 = 共6次试跳」一张表，
        // 不依赖赛程是否显式配置决赛轮次（用户明确要求跳远类固定6次试跳）。
        var hasFinal = true;
        // 跳高专用「高度成绩记录表」：副标题按参考样式「项目名　决　赛　X人」；
        // 其它田赛仍保持既有的「共X人 … 决赛」口径。
        if (isHighJump(ev)) {
          var hjSub = sgName + ev.name + '　决　赛　' + fEntries.length + '人';
          blocks.push({ kind: 'highjump', title: '高度成绩记录表', subtitle: hjSub, people: fEntries.length, entries: fEntries, heightCols: HJ_HEIGHT_COLS, projId: h.eventId + '|' + h.subGroupId });
          return;
        }
        // 田赛副标题：前面加人数，「预决赛」统一改为「决赛」
        var fSub = '共' + fEntries.length + '人　' + sgName + ev.name + '　决赛';
        // §C.30：跳远/三级跳远/立定跳远多一列「预赛最好成绩」、成绩列改称「最终成绩」
        // §C.31：仰卧起坐只留一列「最终成绩」，不排任何试跳格
        blocks.push({ kind: 'field', title: '竞赛检录单', subtitle: fSub, people: fEntries.length, entries: fEntries, hasFinal: hasFinal, trialWord: trialWord(ev), prelimBest: isLongJumpLike(ev), singleScore: isSingleScoreField(ev), projId: h.eventId + '|' + h.subGroupId });
        return;
      } else if (isRelay) {
        var rItems = (h.relayEntries || []).slice();
        var rTotal = laneCount > 0 ? Math.max(laneCount, maxLane(rItems)) : rItems.length;
        var rcols = laneCount > 0
          ? laneColumns(rItems, rTotal, function (rt, L) {
              return { laneLabel: String(L), number: '', name: '', team: rt ? Domain.teamShort(teamMap[rt.teamId]) : '' };
            })
          : rItems.slice().sort(function (a, b) { return (a.lane != null ? a.lane : 999) - (b.lane != null ? b.lane : 999); })
              .map(function (rt, i) { return { laneLabel: String(i + 1), number: '', name: '', team: Domain.teamShort(teamMap[rt.teamId]) }; });
        blocks.push({ kind: 'track', title: '竞赛检录单', subtitle: sub, cornerLabel: laneCount > 0 ? '道次' : '顺序', isRelay: true, cols: rcols, projId: h.eventId + '|' + h.subGroupId });
      } else {
        var rows = (h.entries || []).slice();
        var lTotal = laneCount > 0 ? Math.max(laneCount, maxLane(rows)) : rows.length;
        var cols = laneCount > 0
          ? laneColumns(rows, lTotal, function (en, L) {
              var a = en ? athMap[en.athleteId] : null;
              return {
                laneLabel: String(L),
                number: a ? a.number : '',
                name: a ? a.name : (en ? '?' : ''),
                team: a ? Domain.teamShort(teamMap[a.teamId]) : ''
              };
            })
          : rows.slice().sort(function (a, b) { return (a.lane != null ? a.lane : 999) - (b.lane != null ? b.lane : 999); })
              .map(function (en, i) {
                var a = athMap[en.athleteId];
                return { laneLabel: String(i + 1), number: a ? a.number : '', name: a ? a.name : '?', team: a ? Domain.teamShort(teamMap[a.teamId]) : '' };
              });
        blocks.push({ kind: 'track', title: '竞赛检录单', subtitle: sub, cornerLabel: laneCount > 0 ? '道次' : '顺序', isRelay: false, cols: cols, projId: h.eventId + '|' + h.subGroupId });
      }
    });
    return { meet: meet, blocks: blocks, fieldPage: FIELD_PAGE };
  };
  Domain.buildResultPrint = function (state, heat) {
    var meet = state.meet, scores = state.scores, athletes = state.athletes;
    var ev = byId(meet.events, heat.eventId);
    var athMap = {}; athletes.forEach(function (a) { athMap[a.id] = a; });
    var teamMap = {}; state.teams.forEach(function (t) { teamMap[t.id] = t; });
    var isRelayHeat = !!((heat.relayEntries || []).length);
    var heatScores = scores.filter(function (s) { return s.heatId === heat.id; })
      .filter(function (s) { var en = (heat.entries || []).filter(function (x) { return x.athleteId === s.athleteId; })[0]; return !(en && EXCLUDED_STATUSES.indexOf(en.status) >= 0); });
    var ranked = rankWithin(heatScores, ev);
    var subName = Domain.unitNameOf(meet, heat.subGroupId);
    // 接力 / 团建：成绩挂在 relayTeamId 上、没有个人号码姓名，按代表队渲染（旧实现此分支为空，故打印空白）
    if (isRelayHeat) {
      var rtMap = {};
      (heat.relayEntries || []).forEach(function (rt) { rtMap[rt.id] = rt; });
      var rr = heatScores.filter(function (s) { return s.relayTeamId && rtMap[s.relayTeamId] && s.value !== '' && s.value != null; })
        .sort(function (a, b) { var x = valueToNumber(a.value, ev.unit), y = valueToNumber(b.value, ev.unit); if (x == null) return 1; if (y == null) return -1; return betterIsLower(ev.unit) ? x - y : y - x; });
      return {
        event: ev ? ev.name : '', round: heat.roundKind, subGroup: subName, isRelay: true,
        rows: rr.map(function (s, i) {
          var rt = rtMap[s.relayTeamId], tm = rt && teamMap[rt.teamId];
          return { rank: i + 1, name: tm ? tm.name : (rt ? rt.teamId : ''), number: '', team: tm ? Domain.teamShort(tm) : '', value: s.value, isRecord: !!s.isRecord };
        })
      };
    }
    return {
      event: ev ? ev.name : '', round: heat.roundKind, subGroup: subName,
      rows: ranked.map(function (s, i) { var a = athMap[s.athleteId]; return { rank: i + 1, name: a ? a.name : '?', number: a ? a.number : '', team: Domain.teamShort(teamMap[a.teamId]), value: s.value, isRecord: !!s.isRecord }; })
    };
  };

  /* ============================================================
   * 11. 报名与编排增强：撞场检测 / 号码冲突
   * ============================================================ */
  // 同一运动员在同一时间单元被安排多个项目 → 撞场（无法同时参赛）
  Domain.detectScheduleConflicts = function (state) {
    var meet = state.meet, athletes = state.athletes, teams = state.teams, session = state.session;
    if (!meet || !session || !session.assignments) return [];
    var athMap = {}; athletes.forEach(function (a) { athMap[a.id] = a; });
    var teamMap = {}; teams.forEach(function (t) { teamMap[t.id] = t; });
    var evMap = {}; meet.events.forEach(function (e) { evMap[e.id] = e; });
    var unitMap = {}; meet.timeUnits.forEach(function (t) { unitMap[t.id] = t; });
    // athleteId|unitId -> { athleteId, unitId, eventIds:[] }
    var map = {};
    session.assignments.forEach(function (a) {
      athletes.forEach(function (at) {
        if (at.registeredEventIds.indexOf(a.eventId) >= 0 && (!a.subGroupId || at.subGroupId === a.subGroupId)) {
          var key = at.id + '|' + a.timeUnitId;
          if (!map[key]) map[key] = { athleteId: at.id, unitId: a.timeUnitId, eventIds: [] };
          if (map[key].eventIds.indexOf(a.eventId) < 0) map[key].eventIds.push(a.eventId);
        }
      });
    });
    var conflicts = [];
    Object.keys(map).forEach(function (k) {
      var o = map[k];
      if (o.eventIds.length > 1) {
        var at = athMap[o.athleteId];
        conflicts.push({
          athleteId: o.athleteId,
          athleteName: at ? at.name : '?',
          teamName: at && teamMap[at.teamId] ? teamMap[at.teamId].name : '',
          unitName: unitMap[o.unitId] ? unitMap[o.unitId].name : '?',
          events: o.eventIds.map(function (eid) { return evMap[eid] ? evMap[eid].name : '?'; })
        });
      }
    });
    return conflicts;
  };

  // 号码冲突：找出重复号码（同一号码对应多名运动员）
  Domain.detectNumberConflicts = function (athletes) {
    var count = {}, names = {};
    (athletes || []).forEach(function (a) {
      if (!a.number) return;
      count[a.number] = (count[a.number] || 0) + 1;
      (names[a.number] = names[a.number] || []).push(a.name);
    });
    return Object.keys(count).filter(function (n) { return count[n] > 1; })
      .map(function (n) { return { number: n, names: names[n] }; });
  };

  /* ============================================================
   * 12. 打印增强：团体奖状 / 成绩公告 / 秩序册
   * ============================================================ */
  // 团体奖状：取团体总分榜前 N 名
  Domain.buildCertificates = function (state, opts) {
    opts = opts || {};
    var n = opts.topN || 3;
    var list = Domain.computeScores(state, { onlyFinalized: true });
    var meetName = state.meet ? state.meet.name : '';
    var date = state.meet ? (state.meet.endDate || state.meet.startDate || '') : '';
    return list.slice(0, n).map(function (t, i) {
      return { rank: i + 1, teamName: t.teamName, points: t.points, meetName: meetName, date: date };
    });
  };

  // 成绩公告：按 项目×子组 列出决赛名次（美化用结构化数据）
  Domain.buildResultsBulletin = function (state) {
    var meet = state.meet, heats = state.heats, scores = state.scores, athletes = state.athletes;
    if (!meet) return [];
    var athMap = {}; athletes.forEach(function (a) { athMap[a.id] = a; });
    var teamMap = {}; state.teams.forEach(function (t) { teamMap[t.id] = t; });
    var evMap = {}; meet.events.forEach(function (e) { evMap[e.id] = e; });
    var sgMap = {}; Domain.allSubGroups(meet).forEach(function (s) { sgMap[s.id] = s; });
    var out = [];
    meet.events.forEach(function (ev) {
      var fk = finalKindOf(ev);
      Domain.allSubGroups(meet).forEach(function (sg) { var sgId = sg.id;
        var finalHeats = heats.filter(function (h) { return h.eventId === ev.id && h.subGroupId === sgId && h.roundKind === fk; });
        var fids = finalHeats.map(function (h) { return h.id; });
        var sc = scores.filter(function (s) { return s.eventId === ev.id && s.subGroupId === sgId && s.roundKind === fk && fids.indexOf(s.heatId) >= 0; });
        if (sc.length === 0) return;
        var lower = betterIsLower(ev.unit);
        var ranked = sc.slice().filter(function (s) { return s.value !== '' && s.value != null; }).sort(function (x, y) {
          var a = valueToNumber(x.value, ev.unit), b = valueToNumber(y.value, ev.unit);
          if (a == null) return 1; if (b == null) return -1;
          return lower ? a - b : b - a;
        });
        out.push({
          eventName: ev.name, subGroupName: sgMap[sgId] ? sgMap[sgId].name : '', unit: ev.unit,
          rows: ranked.map(function (s, i) { var a = athMap[s.athleteId]; return { rank: i + 1, name: a ? a.name : '?', number: a ? a.number : '', team: Domain.teamShort(teamMap[a.teamId]), value: s.value, isRecord: !!s.isRecord }; })
        });
      });
    });
    return out;
  };

  // 秩序册：聚合代表队名单 / 日程 / 竞赛分组
  Domain.buildOrderbook = function (state) {
    return {
      meet: state.meet,
      roster: Domain.buildTeamRosterPrint(state),
      schedule: Domain.buildSchedulePrint(state),
      grouping: Domain.buildGroupingPrint(state)
    };
  };

  /* ============================================================
   * 13. 分组自动建议 + 兼项冲突矩阵
   * ============================================================ */
  // 人数 → 建议组数 + 赛次链
  Domain.suggestHeatPlan = function (meet, event, subGroup, count) {
    var cap = heatCap(meet, event);
    // 田赛统一一组比赛
    var groups = (event && event.type === 'field') ? (count > 0 ? 1 : 0) : (count <= 0 ? 0 : Math.ceil(count / cap));
    var rounds = [];
    if (count <= 0) { /* 无报名，不生成 */ }
    else if (count <= cap) rounds = ['决赛'];
    else if (count <= cap * 2) rounds = ['预赛', '决赛'];
    else if (count <= cap * 6) rounds = ['预赛', '复赛', '决赛'];
    else rounds = ['预赛', '复赛', '半决赛', '决赛'];
    return { count: count, cap: cap, groups: groups, rounds: rounds, perGroup: groups ? Math.ceil(count / groups) : 0 };
  };

  // 兼项冲突矩阵：标注同一运动员在同一时间单元被安排多个项目的撞场
  Domain.buildConflictMatrix = function (state) {
    var meet = state.meet, athletes = state.athletes, session = state.session;
    if (!meet || !session || !session.assignments) return { athletes: [], events: [], cells: {}, conflictCount: 0, multiCount: 0 };
    var evMap = {}, unitMap = {}, teamMap = {}, athMap = {};
    meet.events.forEach(function (e) { evMap[e.id] = e; });
    meet.timeUnits.forEach(function (t) { unitMap[t.id] = t; });
    (state.teams || []).forEach(function (t) { teamMap[t.id] = t; });
    athletes.forEach(function (a) { athMap[a.id] = a; });
    // aid -> unitId -> [eventId]
    var au = {};
    session.assignments.forEach(function (a) {
      athletes.forEach(function (at) {
        if (at.registeredEventIds.indexOf(a.eventId) >= 0 && (!a.subGroupId || at.subGroupId === a.subGroupId)) {
          au[at.id] = au[at.id] || {};
          au[at.id][a.timeUnitId] = au[at.id][a.timeUnitId] || [];
          if (au[at.id][a.timeUnitId].indexOf(a.eventId) < 0) au[at.id][a.timeUnitId].push(a.eventId);
        }
      });
    });
    // 撞场：同一运动员同一单元 ≥2 项目
    var conflictUnits = {};
    Object.keys(au).forEach(function (aid) {
      Object.keys(au[aid]).forEach(function (uid) {
        if (au[aid][uid].length > 1) { (conflictUnits[aid] = conflictUnits[aid] || {})[uid] = true; }
      });
    });
    // 兼项（≥2 个不同项目）运动员才进入矩阵
    var multiEvents = {};
    Object.keys(au).forEach(function (aid) {
      var evs = {};
      Object.keys(au[aid]).forEach(function (uid) { au[aid][uid].forEach(function (eid) { evs[eid] = true; }); });
      var cnt = Object.keys(evs).length;
      if (cnt >= 2) multiEvents[aid] = cnt;
    });
    var cells = {};
    Object.keys(au).forEach(function (aid) {
      cells[aid] = {};
      Object.keys(au[aid]).forEach(function (uid) {
        var conflict = !!(conflictUnits[aid] && conflictUnits[aid][uid]);
        au[aid][uid].forEach(function (eid) {
          cells[aid][eid] = cells[aid][eid] || { units: [], conflict: false };
          cells[aid][eid].units.push(unitMap[uid] ? unitMap[uid].name : '?');
          if (conflict) cells[aid][eid].conflict = true;
        });
      });
    });
    var athletesList = Object.keys(multiEvents).map(function (aid) { var a = athMap[aid]; return { id: aid, name: a ? a.name : '?', team: a && teamMap[a.teamId] ? teamMap[a.teamId].name : '' }; });
    var eventsList = meet.events.map(function (e) { return { id: e.id, name: e.name }; });
    return { athletes: athletesList, events: eventsList, cells: cells, conflictCount: Object.keys(conflictUnits).length, multiCount: athletesList.length };
  };

  /* ============================================================
   * 14. 团体总分分类别 + 男女分计 + 奖牌榜
   * ============================================================ */
  function sgById(meet, id) { var r = null; (meet.groups || []).forEach(function (g) { g.children.forEach(function (sg) { if (sg.id === id) r = sg; }); }); return r; }
  function sgSet(arr) { var o = {}; (arr || []).forEach(function (x) { o[x] = true; }); return o; }

  // §6.81：团建成绩以「大组 id」为虚拟子组键。计分类别的 scope 除了自身的真实子组外，
  // 还要把「这些子组所属大组的 id」纳入，否则 relayFinals 里团建的 subGroupId 会被
  // `cat.subGroupIds[r.subGroupId]` 过滤掉，团建有名次却永远进不了团体总分 / 奖牌榜。
  function withTeamBuildScope(meet, scope) {
    var out = sgSet(scope);
    (meet.groups || []).forEach(function (g) {
      var hit = (g.children || []).some(function (sg) { return out[sg.id]; });
      if (hit) out[g.id] = true;
    });
    return out;
  }

  // 由 meet.teamScore 派生有效计分类别（男女分计时按性别拆为两张榜）
  function effectiveCategories(meet) {
    var ts = meet.teamScore || { mode: 'combined', categories: [] };
    var base;
    if (ts.categories && ts.categories.length) {
      base = ts.categories;
    } else {
      // 默认：每个大组各自出一张团体总分榜（大组之间不比较，仅在组内排名）
      var byGroup = (meet.groups || []).filter(function (g) { return g.children && g.children.length; })
        .map(function (g) { return { id: 'gp_' + g.id, name: g.name + '·团体总分', subGroupIds: g.children.map(function (sg) { return sg.id; }) }; });
      base = byGroup.length ? byGroup : [{ id: '__all', name: '团体总分', subGroupIds: Domain.allSubGroups(meet).map(function (s) { return s.id; }) }];
    }
    if (ts.mode === 'split') {
      var eff = [];
      base.forEach(function (cat) {
        var male = (cat.subGroupIds || []).filter(function (sid) { var sg = sgById(meet, sid); return sg && sg.gender === '男'; });
        var female = (cat.subGroupIds || []).filter(function (sid) { var sg = sgById(meet, sid); return sg && sg.gender === '女'; });
        // 团建不分男女：男女分计模式下不参与性别拆分，单独保留一张「大组 · 团建」榜；
        // 男榜 / 女榜显式排除团建成绩，避免同一笔团建分在两张榜里重复计算。
        var tbIds = (cat.groupIds || (function () { var g = (meet.groups || []).filter(function (x) { return 'gp_' + x.id === cat.id; })[0]; return g ? [g.id] : []; })());
        if (tbIds.length) eff.push({ name: cat.name + '·团建', subGroupIds: sgSet(tbIds), isTeamBuildOnly: true });
        if (male.length) eff.push({ name: cat.name + '·男子', subGroupIds: sgSet(male), excludeTeamBuild: true });
        if (female.length) eff.push({ name: cat.name + '·女子', subGroupIds: sgSet(female), excludeTeamBuild: true });
      });
      return eff;
    }
    return base.map(function (cat) { return { name: cat.name, subGroupIds: withTeamBuildScope(meet, cat.subGroupIds || []) }; });
  }

  // 某个团体计分类别（默认＝一个大组）里应该出现哪些代表队。
  // 旧逻辑把所有代表队都塞进每一张榜，于是「高一榜」里混进一堆 0 分的高二班级。
  // 现在以报名单为准：运动员 / 接力队 / 成绩所属子组落在本类别范围内，才计入这张榜。
  // 完全没有运动员的「空队伍」再按队名首段匹配大组名兜底（如「高一、三十班」→ 高一），
  // 让刚建好、尚未导入名单的班级也能出现在自己组的榜里；有运动员但都在别组的队伍不会误入。
  function categoryTeamIds(state, cat) {
    var scope = cat.subGroupIds || {}, ids = {}, hasAthlete = {};
    (state.teams || []).forEach(function (t) { ids[t.id] = false; });
    var allSg = Domain.allSubGroups(state.meet || {});
    // 只有一个类别、或自定义类别涵盖全部子组时，保持「全部代表队」的原行为
    if (allSg.length && allSg.every(function (sg) { return !!scope[sg.id]; })) {
      (state.teams || []).forEach(function (t) { ids[t.id] = true; });
      return ids;
    }
    (state.athletes || []).forEach(function (a) {
      if (!a.teamId) return;
      hasAthlete[a.teamId] = true;
      if (scope[a.subGroupId]) ids[a.teamId] = true;
    });
    (state.heats || []).forEach(function (h) {
      if (!scope[h.subGroupId]) return;
      (h.relayEntries || []).forEach(function (rt) { if (rt.teamId) ids[rt.teamId] = true; });
    });
    (state.scores || []).forEach(function (s) { if (s.teamId && scope[s.subGroupId]) ids[s.teamId] = true; });
    // §6.81：团建成绩 / 分组以大组 id 为虚拟键，队伍进对应大组榜（scope 已含大组 id）
    if (state.scores) (state.scores || []).forEach(function (s) {
      if (s.relayTeamId && s.teamId && scope[s.subGroupId]) ids[s.teamId] = true;
    });
    var gname = String(cat.name || '').split('·')[0];
    (state.teams || []).forEach(function (t) {
      if (ids[t.id] || hasAthlete[t.id]) return;
      if (gname && Domain.teamGroupNames(t).indexOf(gname) >= 0) ids[t.id] = true;
    });
    return ids;
  }

  // §6.81：按计分类别过滤决赛行。普通大组榜的 scope 已含大组 id（见 withTeamBuildScope），
  // 团建成绩（虚拟键=大组 id）自动归位；男女分计时团建单独成榜，男榜 / 女榜显式排除。
  function finalsForCategory(state, cat) {
    var relay = relayFinals(state).filter(function (r) {
      if (cat.isTeamBuildOnly) return !!r.teamBuild && !!cat.subGroupIds[r.subGroupId];
      if (cat.excludeTeamBuild && r.teamBuild) return false;
      return !!cat.subGroupIds[r.subGroupId];
    });
    return eventSubGroupFinals(state, cat.subGroupIds).concat(relay);
  }

  // 团体总分（按类别分榜）
  Domain.computeTeamScores = function (state) {
    var meet = state.meet; if (!meet) return [];
    var teams = state.teams;
    return effectiveCategories(meet).map(function (cat) {
      var teamMap = {}, allowed = categoryTeamIds(state, cat);
      function makeRow(t) { return { teamId: t.id, teamName: t.name, points: 0, recordBonus: 0, penalty: 0, detail: [], eventCounts: {} }; }
      teams.forEach(function (t) { if (allowed[t.id]) teamMap[t.id] = makeRow(t); });
      // 保险：本类别的决赛里确实拿到名次的队伍，即使报名数据不完整也要计入（不丢分、不漏队）
      function ensureTeam(tid) {
        if (!tid || teamMap[tid]) return teamMap[tid];
        var t = teams.filter(function (x) { return x.id === tid; })[0];
        if (!t) return null;
        teamMap[tid] = makeRow(t); return teamMap[tid];
      }
      var rows = finalsForCategory(state, cat);
      rows.forEach(function (grp) {
        var coeff = grp.event.coefficient || 1;
        grp.ranked.forEach(function (r) {
          var row = ensureTeam(r.teamId);
          if (row) {
            var pts = (r.points || 0) * coeff;
            row.points += pts;
            row.detail.push({ event: grp.event.name, rank: r.rank, points: pts });
            row.eventCounts[grp.event.name] = (row.eventCounts[grp.event.name] || 0) + 1;
          }
        });
      });
      var rbMap = recordBonusMap(state);
      Object.keys(rbMap).forEach(function (tid) { if (teamMap[tid]) { teamMap[tid].points += rbMap[tid]; teamMap[tid].recordBonus += rbMap[tid]; } });
      (state.penalties || []).forEach(function (p) { if (p.teamId && teamMap[p.teamId]) { var d = Number(p.points || 0); teamMap[p.teamId].points -= d; teamMap[p.teamId].penalty += d; } });
      var list = Object.keys(teamMap).map(function (k) { return teamMap[k]; });
      list.sort(function (a, b) { return b.points - a.points; });
      // 各项目名次人数矩阵：列 = 本榜已产生名次的项目，按「项目设置」顺序排列，屏幕/打印/Excel 共用
      var has = {};
      list.forEach(function (t) { Object.keys(t.eventCounts || {}).forEach(function (n) { has[n] = 1; }); });
      var eventNames = (meet.events || []).map(function (e) { return e.name; })
        .filter(function (n, i, arr) { return has[n] && arr.indexOf(n) === i; });
      Object.keys(has).forEach(function (n) { if (eventNames.indexOf(n) < 0) eventNames.push(n); });
      return { category: cat.name, rows: list, eventNames: eventNames };
    });
  };

  // 奖牌榜（金/银/铜 + 四~六名；同分并列处理）
  Domain.computeMedals = function (state) {
    var meet = state.meet; if (!meet) return [];
    var teams = state.teams;
    return effectiveCategories(meet).map(function (cat) {
      var teamMap = {}, allowed = categoryTeamIds(state, cat);
      function makeRow(t) { return { teamId: t.id, teamName: t.name, gold: 0, silver: 0, bronze: 0, fourToSix: 0, total: 0 }; }
      teams.forEach(function (t) { if (allowed[t.id]) teamMap[t.id] = makeRow(t); });
      function ensureTeam(tid) {
        if (!tid || teamMap[tid]) return teamMap[tid];
        var t = teams.filter(function (x) { return x.id === tid; })[0];
        if (!t) return null;
        teamMap[tid] = makeRow(t); return teamMap[tid];
      }
      var rows = finalsForCategory(state, cat);
      rows.forEach(function (grp) {
        var ranked = grp.ranked, i = 0, tier = 0;
        while (i < ranked.length) {
          var j = i; while (j < ranked.length && String(ranked[j].value) === String(ranked[i].value)) j++;
          var members = ranked.slice(i, j);
          members.forEach(function (m) {
            var row = ensureTeam(m.teamId);
            if (row) {
              if (tier === 0) row.gold++;
              else if (tier === 1) row.silver++;
              else if (tier === 2) row.bronze++;
              else if (tier >= 3 && tier <= 5) row.fourToSix++;
              if (tier <= 5) row.total++;
            }
          });
          i = j; tier++;
        }
      });
      var list = Object.keys(teamMap).map(function (k) { return teamMap[k]; });
      list.sort(function (a, b) { if (b.gold !== a.gold) return b.gold - a.gold; if (b.silver !== a.silver) return b.silver - a.silver; if (b.bronze !== a.bronze) return b.bronze - a.bronze; return b.fourToSix - a.fourToSix; });
      return { category: cat.name, rows: list };
    });
  };

  // 接力候选：某接力项目 × 子组下，该子组所有代表队（团体项目，每队默认参赛），用于编排棒次表
  Domain.relayCandidates = function (meet, teams, athletes, eventId, subGroupId) {
    var ev = byId(meet.events, eventId); if (!ev) return [];
    var teamName = {}; (teams || []).forEach(function (t) { teamName[t.id] = t.name; });
    var runnersByTeam = {};
    (athletes || []).forEach(function (a) {
      if (a.subGroupId !== subGroupId || !a.teamId) return;
      (runnersByTeam[a.teamId] = runnersByTeam[a.teamId] || []).push({ id: a.id, name: a.name, number: a.number });
    });
    return Object.keys(runnersByTeam).map(function (tid) {
      return { teamId: tid, teamName: teamName[tid] || '?', runners: runnersByTeam[tid] };
    }).filter(function (g) { return g.runners.length > 0; }).sort(function (x, y) { return x.teamName < y.teamName ? -1 : 1; });
  };

  // 读取已保存的接力棒次表
  Domain.relayTeamsOf = function (meet, eventId, subGroupId) {
    var defs = (meet.relays && meet.relays[eventId]) || {};
    return defs[subGroupId] || [];
  };

  // 电计成绩导入：将外部电计系统导出的文本/CSV 解析并映射到分组成绩
  // opts: { text: string, selectedHeatId?: string }
  // 返回 { assignments: [{heatId, athleteId, value}], rows: [{raw, ok, reason, eventName, number, value, athleteName, heatLabel, heatId, athleteId}] }
  Domain.importElectronicResults = function (meet, athletes, heats, scores, opts) {
    opts = opts || {};
    var text = (opts.text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    var lines = text.split('\n').map(function (l) { return l.trim(); }).filter(function (l) { return l.length > 0; });
    if (lines.length === 0) return { assignments: [], rows: [] };

    function splitLine(l) {
      var delim;
      if (l.indexOf('\t') >= 0) delim = '\t';
      else if (l.indexOf('，') >= 0) delim = '，';
      else if (l.indexOf(',') >= 0) delim = ',';
      else if (l.indexOf('；') >= 0) delim = '；';
      else if (l.indexOf(';') >= 0) delim = ';';
      else delim = /\s+/;
      return l.split(delim).map(function (p) { return p.trim(); }).filter(function (p) { return p.length > 0; });
    }

    // 检测表头
    var HEADER_TOKENS = ['项目', 'event', '号码', 'number', 'bib', '成绩', 'result', 'time', 'value', '名次', 'rank', 'place'];
    var headerInfo = null;
    var firstFields = splitLine(lines[0]);
    if (firstFields.some(function (f) { return HEADER_TOKENS.indexOf(f.toLowerCase()) >= 0; })) {
      headerInfo = {};
      firstFields.forEach(function (f, i) {
        var k = f.toLowerCase();
        if (k === '项目' || k === 'event') headerInfo.event = i;
        else if (k === '号码' || k === 'number' || k === 'bib') headerInfo.number = i;
        else if (k === '成绩' || k === 'result' || k === 'time' || k === 'value') headerInfo.value = i;
        else if (k === '名次' || k === 'rank' || k === 'place') headerInfo.rank = i;
      });
      lines = lines.slice(1);
    }

    var athByNumber = {};
    (athletes || []).forEach(function (a) { if (a.number != null && a.number !== '') athByNumber[String(a.number)] = a; });
    var selectedHeat = opts.selectedHeatId ? byId(heats, opts.selectedHeatId) : null;

    function findEvent(name) {
      if (!name) return null;
      var n = String(name).trim();
      var low = n.toLowerCase();
      var hit = null;
      (meet.events || []).forEach(function (e) {
        var en = (e.name || '').toLowerCase();
        if (en === low) hit = e;
        else if (!hit && (en.indexOf(low) >= 0 || low.indexOf(en) >= 0)) hit = e;
      });
      return hit;
    }

    var rows = [];
    lines.forEach(function (l) {
      var f = splitLine(l);
      var rec = { raw: l, ok: false, reason: '', eventName: '', number: '', value: '', athleteName: '', heatLabel: '', heatId: null, athleteId: null };
      var eventName = null, number = null, value = null;
      if (headerInfo) {
        eventName = headerInfo.event != null ? f[headerInfo.event] : null;
        number = headerInfo.number != null ? f[headerInfo.number] : null;
        value = headerInfo.value != null ? f[headerInfo.value] : null;
      } else if (selectedHeat) {
        number = f[0]; value = f[1];
      } else {
        number = f[f.length - 2]; value = f[f.length - 1];
        eventName = f.slice(0, f.length - 2).join(' ');
      }
      rec.eventName = eventName || '';
      rec.number = number || '';
      rec.value = value || '';

      var heat = selectedHeat;
      if (!heat && eventName) {
        var ev = findEvent(eventName);
        if (!ev) { rec.reason = '项目未匹配：' + eventName; rows.push(rec); return; }
        var finals = heats.filter(function (h) { return h.eventId === ev.id && h.roundKind === '决赛'; });
        var cand = null;
        finals.forEach(function (h) {
          if (cand) return;
          (h.entries || []).forEach(function (en) { if (cand) return; var a = athByNumber[String(number)]; if (a && en.athleteId === a.id) cand = h; });
        });
        if (!cand && finals.length === 1) cand = finals[0];
        if (!cand) { rec.reason = '未找到号码 ' + number + ' 所属的决赛分组'; rows.push(rec); return; }
        heat = cand;
      }
      if (!heat) { rec.reason = '未指定分组且未提供项目列'; rows.push(rec); return; }
      if (heat.relayEntries && heat.relayEntries.length) { rec.reason = '接力分组请使用棒次表手动录入'; rows.push(rec); return; }

      var ev2 = byId(meet.events, heat.eventId);
      var at = athByNumber[String(number)];
      var inHeat = at && (heat.entries || []).some(function (en) { return en.athleteId === at.id; });
      if (!at || !inHeat) { rec.reason = '号码 ' + number + ' 未匹配到该组运动员'; rows.push(rec); return; }
      if (value == null || String(value).trim() === '') { rec.reason = '成绩为空'; rows.push(rec); return; }
      if (ev2 && valueToNumber(value, ev2.unit) == null) { rec.reason = '成绩无法解析：' + value; rows.push(rec); return; }

      rec.ok = true;
      rec.athleteName = at.name;
      rec.heatLabel = (ev2 ? ev2.name : '') + '·' + heat.roundKind;
      rec.heatId = heat.id;
      rec.athleteId = at.id;
      rows.push(rec);
    });

    var assignments = rows.filter(function (r) { return r.ok; }).map(function (r) { return { heatId: r.heatId, athleteId: r.athleteId, value: r.value }; });
    return { assignments: assignments, rows: rows };
  };

  global.Domain = Domain;
})(window);
