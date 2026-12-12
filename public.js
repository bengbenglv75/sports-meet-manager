/* ============================================================
 * public.js — 公众只读成绩公告（阶段 3）
 * 匿名身份只读云端：sm_meets（active 届次底稿）+ sm_scores（实时成绩）
 * 破纪录闭环在内存里复刻本地版 applyRecordClosure（只读，绝不写库）
 * 成绩公告 / 积分榜 / 纪录榜复用 domain.js 纯函数
 * ============================================================ */
(function () {
  'use strict';

  var cloud = WorkBuddyCloud.createWorkBuddyCloud({
    endpoint: 'https://yz-sports-meet.app.workbuddy.host',
    oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
    publishableKey: (window.WorkbuddyCloudConfig && window.WorkbuddyCloudConfig.publishableKey) || ''
  });
  var D = window.Domain;
  var MEETS = [], MEET = null, DATA = null, SCORES = [];
  var TAB = 'results';         // 团体总分页内子标签：points / records
  var VIEW = 'query';          // 顶栏：query（比赛成绩查询）/ total（团体总分）
  var SEL = null;              // 当前左侧选中的 { eid, sgId, ri }
  var EV_Q = '';               // 左侧项目搜索
  var GROUP = '';              // 团体总分大组筛选：''=全部，否则为 meet.groups 的大组名
  var REFRESH_MS = 30000;

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function unwrap(r) { if (r && r.error) throw r.error; return r ? r.data : null; }
  function toast(m) { var t = $('toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t._tm); t._tm = setTimeout(function () { t.classList.remove('show'); }, 2200); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  // ===== 数据读取（全部只读） =====
  async function loadMeets() {
    var rows = unwrap(await cloud.database.from('sm_meets').select('*')) || [];
    return rows;
  }
  async function loadScores(meetKey) {
    return unwrap(await cloud.database.from('sm_scores').select('*').eq('meet_key', meetKey)) || [];
  }

  // ===== 公布口径：只有编排端「成绩确认」盖章过的成绩才对公众可见 =====
  function publishedKeys() {
    var set = {};
    ((DATA && DATA.meet && DATA.meet.publishedScoreKeys) || []).forEach(function (k) { set[k] = true; });
    return set;
  }
  function visibleScores() {
    var set = publishedKeys();
    return SCORES.filter(function (r) {
      var p = r.payload || {};
      return set[p.id || r.row_key] || set[r.row_key];
    });
  }
  function publishInfo() {
    var m = (DATA && DATA.meet) || {};
    return m.publishedAt ? { at: m.publishedAt, by: m.publishedBy || '' } : null;
  }

  // ===== 径赛分组成绩（复刻现场录分单的横向道次版式，只读） =====
  function entryKeyOf(en) { return en && (en.relayTeamId || en.athleteId || en.id || ''); }
  function scoreKeyOf(s) { return (s && s.heatId || '') + '|' + (s && (s.athleteId || s.relayTeamId || '') || ''); }
  function lowerBetterOf(ev) {
    var u = String((ev && ev.unit) || '').toLowerCase();
    return u === 's' || u === 'time' || u.indexOf('秒') >= 0;
  }
  function roundIndexOf(h) { return h && typeof h.roundIndex === 'number' ? h.roundIndex : 0; }

  function scoreMapOf(scores) {
    var map = {};
    (scores || []).forEach(function (s) {
      if (s.value === '' || s.value == null) return;
      map[scoreKeyOf(s)] = s;
    });
    return map;
  }

  // 每组成绩名次：并列同名次，下一不同成绩跳过并列位（与现场录分一致）
  function rankMapOf(cols, ev, smap, heatId) {
    var lower = lowerBetterOf(ev), items = [];
    cols.forEach(function (c) {
      if (c.empty) return;
      var key = entryKeyOf(c.entry);
      var sc = smap[String(heatId) + '|' + key];
      if (!sc || c.entry.status === '弃权' || c.entry.status === '取消') return;
      var n = D && D.valueToNumber ? D.valueToNumber(sc.value, ev && ev.unit) : parseFloat(sc.value);
      if (n == null || isNaN(n)) return;
      items.push({ key: key, n: n });
    });
    items.sort(function (a, b) { return lower ? a.n - b.n : b.n - a.n; });
    var map = {}, prev = null, rank = 0;
    items.forEach(function (it, i) {
      if (i === 0 || prev == null || it.n !== prev) rank = i + 1;
      map[it.key] = rank; prev = it.n;
    });
    return map;
  }

  // 预赛录取：已确认的下一赛次名单即录取名单；尚未确认则只显示待确认
  function qualificationFor(st, eventId, subGroupId, roundIndex) {
    var meet = st.meet || {}, ev = (meet.events || []).filter(function (e) { return e.id === eventId; })[0];
    var rounds = D && D.roundsFor ? D.roundsFor(ev, subGroupId) : [];
    var ri = roundIndex || 0, def = rounds[ri] || {};
    var nextHeats = (st.heats || []).filter(function (h) {
      return h.eventId === eventId && h.subGroupId === subGroupId && roundIndexOf(h) === ri + 1;
    });
    var keys = {};
    nextHeats.forEach(function (h) {
      var list = (h.relayEntries && h.relayEntries.length) ? h.relayEntries : (h.entries || []);
      list.forEach(function (en) { var k = entryKeyOf(en); if (k) keys[k] = true; });
    });
    var target = (def.qualifierBySubGroup && def.qualifierBySubGroup[subGroupId]) || def.qualifierCount || 0;
    return {
      keys: keys, target: target, hasNext: ri + 1 < rounds.length,
      confirmed: Object.keys(keys).length > 0
    };
  }

  function renderTrackHeat(st, heat, groupNo, smap, qual) {
    var meet = st.meet || {};
    var ev = (meet.events || []).filter(function (e) { return e.id === heat.eventId; })[0] || {};
    var athMap = {}, teamMap = {};
    (st.athletes || []).forEach(function (a) { athMap[a.id] = a; });
    (st.teams || []).forEach(function (t) { teamMap[t.id] = t; });
    var isRelay = !!(heat.relayEntries && heat.relayEntries.length);
    var raw = ((isRelay ? heat.relayEntries : heat.entries) || []).slice();
    raw.sort(function (a, b) {
      var la = parseInt(a.lane, 10), lb = parseInt(b.lane, 10);
      if (!isFinite(la)) la = 9999; if (!isFinite(lb)) lb = 9999;
      return la - lb;
    });
    var noLane = !!(D && D.isNonLaneEvent && D.isNonLaneEvent(ev));
    var cap = noLane ? 0 : (D && D.lanesForEvent ? D.lanesForEvent(meet, ev) || 8 : 8);
    var cols = [];
    if (cap > 0) {
      var byLane = {}, maxLane = cap;
      raw.forEach(function (c) { var l = parseInt(c.lane, 10); if (isFinite(l) && l >= 1) { byLane[l] = c; if (l > maxLane) maxLane = l; } });
      for (var ln = 1; ln <= maxLane; ln++) cols.push(byLane[ln] ? { lane: ln, entry: byLane[ln] } : { lane: ln, empty: true });
      raw.forEach(function (c) { var l = parseInt(c.lane, 10); if (!isFinite(l) || l < 1) cols.push({ lane: cols.length + 1, entry: c }); });
    } else {
      raw.forEach(function (c, i) { cols.push({ lane: i + 1, entry: c }); });
    }
    var ranks = rankMapOf(cols, ev, smap, heat.id);
    var info = cols.map(function (c) {
      if (c.empty) return { empty: true, lane: c.lane };
      var en = c.entry, key = entryKeyOf(en), a = isRelay ? null : athMap[en.athleteId];
      var tm = teamMap[isRelay ? en.teamId : (a ? a.teamId : null)];
      var sc = smap[String(heat.id) + '|' + key];
      return {
        lane: c.lane, empty: false, key: key,
        number: isRelay ? '' : (a ? a.number : (en.number || '')),
        name: isRelay ? (tm ? D.teamShort(tm) : (en.name || '?')) : (a ? a.name : (en.name || '?')),
        team: tm ? esc(D.teamShort(tm)) : (en.team || ''),
        teamFull: tm ? tm.name : '',
        value: sc ? sc.value : '', rank: ranks[key] || '',
        record: sc && sc.isRecord ? '破纪录' : '',
        status: en.status || (sc && sc.status) || '',
        qualified: !!(qual && qual.keys && qual.keys[key])
      };
    });
    function rowOf(label, cellFn, cls) {
      return '<tr><th class="rh">' + label + '</th>' + info.map(function (x) {
        if (x.empty) return '<td class="blank">—</td>';
        return '<td' + (cls ? ' class="' + cls + '"' : '') + '>' + cellFn(x) + '</td>';
      }).join('') + '</tr>';
    }
    var heads = info.map(function (x) { return '<th>' + (noLane ? '第' + x.lane + '位' : '第' + x.lane + '道') + '</th>'; }).join('');
    var html = '<div class="heat-card"><div class="heat-hd"><b>第' + groupNo + '组</b><span class="muted small">' +
      info.filter(function (x) { return !x.empty; }).length + (isRelay ? '队' : '人') + '</span></div>' +
      '<div class="track-scroll"><table class="track-grid" style="min-width:' + (76 + info.length * 94) + 'px">' +
      '<thead><tr><th class="rh"></th>' + heads + '</tr></thead><tbody>' +
      rowOf('号码', function (x) { return esc(x.number) || '&nbsp;'; }) +
      rowOf('姓名', function (x) { return '<b>' + esc(x.name) + '</b>'; }) +
      rowOf('单位', function (x) { return '<span title="' + esc(x.teamFull) + '">' + esc(x.team) + '</span>' || '&nbsp;'; }) +
      rowOf('成绩', function (x) { return x.value === '' ? '<span class="muted">—</span>' : '<span class="score-val">' + esc(x.value) + '</span>'; }) +
      rowOf('名次', function (x) { return x.rank ? '<span class="track-rank">' + x.rank + '</span>' : '<span class="muted">—</span>'; }) +
      rowOf('纪录', function (x) { return x.record ? '<span class="rec-badge">' + x.record + '</span>' : '<span class="muted">—</span>'; }) +
      rowOf('备注', function (x) {
        if (x.qualified) return '<span class="qual-badge">录取</span>';
        if (x.status) return esc(x.status);
        return '<span class="muted">—</span>';
      }) +
      '</tbody></table></div></div>';
    return html;
  }

  function renderTrackGroups(st) {
    var meet = st.meet || {}, heats = st.heats || [];
    var evMap = {}, unitMap = {}, unitOrder = {}, counts = {};
    (meet.events || []).forEach(function (e) { evMap[e.id] = e; });
    (meet.timeUnits || []).forEach(function (u, i) { unitMap[u.id] = u; unitOrder[u.id] = i; });
    var smap = scoreMapOf(st.scores);
    var scoredHeats = heats.filter(function (h) { return smap && Object.keys(smap).some(function (k) { return k.indexOf(String(h.id) + '|') === 0; }); });
    var trackHeats = scoredHeats.filter(function (h) { var ev = evMap[h.eventId]; return ev && ev.type === 'track'; });
    if (!trackHeats.length) {
      return '<div class="empty">' + (st.scores.length
        ? '已公布的成绩中没有径赛分组成绩。<br>径赛分组成绩会在编排端「成绩确认」后显示。'
        : '还没有已公布的径赛成绩。<br>裁判录入并由编排端确认公布后，这里会按比赛单元逐组显示。') + '</div>';
    }
    var heatOrder = {};
    heats.forEach(function (h, i) { heatOrder[h.id] = i; });
    trackHeats.sort(function (a, b) {
      var ua = unitOrder[a.timeUnitId] == null ? 9999 : unitOrder[a.timeUnitId];
      var ub = unitOrder[b.timeUnitId] == null ? 9999 : unitOrder[b.timeUnitId];
      if (ua !== ub) return ua - ub;
      var oa = Number(a.order || 0), ob = Number(b.order || 0);
      if (oa !== ob) return oa - ob;
      var ra = roundIndexOf(a), rb = roundIndexOf(b);
      if (ra !== rb) return ra - rb;
      return (heatOrder[a.id] || 0) - (heatOrder[b.id] || 0);
    });
    if (D && D.countParticipants) counts = D.countParticipants(st.athletes, meet) || {};
    var blocks = [], cur = null;
    trackHeats.forEach(function (h) {
      var ri = roundIndexOf(h), key = h.eventId + '|' + h.subGroupId + '|' + ri;
      if (!cur || cur.key !== key) {
        cur = { key: key, eventId: h.eventId, subGroupId: h.subGroupId, roundIndex: ri, unitId: h.timeUnitId, heats: [] };
        blocks.push(cur);
      }
      cur.heats.push(h);
    });
    var html = '', lastUnit = null;
    blocks.forEach(function (b) {
      var idx = unitOrder[b.unitId] == null ? 0 : unitOrder[b.unitId];
      var u = unitMap[b.unitId] || {};
      var unitLabel = D && D.unitDateLabel ? D.unitDateLabel(u, idx, meet.startDate) : (u.name || '比赛单元');
      if (unitLabel !== lastUnit) {
        html += '<div class="unit-title"><span>' + esc(unitLabel) + '</span></div>';
        lastUnit = unitLabel;
      }
      var ev = evMap[b.eventId] || {};
      var rounds = D && D.roundsFor ? D.roundsFor(ev, b.subGroupId) : [];
      var rdef = rounds[b.roundIndex] || {};
      var roundKind = rdef.kind || (b.heats[0] && b.heats[0].roundKind) || '';
      var subName = D && D.unitNameOf ? D.unitNameOf(meet, b.subGroupId) : '';
      var people = (counts[b.eventId] && counts[b.eventId].bySubGroup && counts[b.eventId].bySubGroup[b.subGroupId]) || 0;
      if (!people) b.heats.forEach(function (h) { people += ((h.relayEntries && h.relayEntries.length) ? h.relayEntries : (h.entries || [])).length; });
      var lower = lowerBetterOf(ev);
      var hint = '（单位：' + esc(ev.unit || '—') + '，' + (lower ? '越小越好' : '越大越好') + '）';
      var q = qualificationFor(st, b.eventId, b.subGroupId, b.roundIndex);
      var qText = '';
      if (q.hasNext) qText = q.confirmed ? ('录取 ' + Object.keys(q.keys).length + (q.target ? ' / ' + q.target : '') + ' 人') : '决赛名单待确认';
      html += '<article class="track-block"><div class="track-hd"><div class="track-title"><b>' +
        esc(subName ? subName + ' ' : '') + esc(ev.name || '') + '</b> <span>' + esc(roundKind) + '</span>' +
        '<span class="muted small">' + people + (ev.category === '接力' ? '队' : '人') + ' ' + b.heats.length + '组 ' + hint + '</span></div>' +
        (qText ? '<span class="qual-summary">' + qText + '</span>' : '') + '</div>';
      b.heats.forEach(function (h, i) { html += renderTrackHeat(st, h, i + 1, smap, q); });
      html += '</article>';
    });
    return html;
  }

  // ===== 左侧「比赛成绩查询」项目列表：按时间单元 → 径赛/田赛 → 赛程顺序 =====
  // 口径与裁判页 renderEventList 一致；done 表示该项目该赛次的全部组都已公布成绩。
  function subGroupsOf(meet) {
    var out = [];
    (meet && meet.groups || []).forEach(function (g) {
      (g.children || []).forEach(function (s) { out.push(s); });
    });
    return out;
  }
  function buildQueryItems(st) {
    var meet = st.meet || {}, heats = st.heats || [];
    var evMap = {}, unitMap = {}, sgMap = {};
    (meet.events || []).forEach(function (e) { evMap[e.id] = e; });
    (meet.timeUnits || []).forEach(function (u, i) { unitMap[u.id] = { unit: u, index: i }; });
    subGroupsOf(meet).forEach(function (s) { sgMap[s.id] = s; });
    var smap = scoreMapOf(st.scores);
    var seen = {}, items = [];
    heats.forEach(function (h, i) {
      var ri = h.roundIndex == null ? 0 : h.roundIndex;
      var k = h.eventId + '|' + h.subGroupId + '|' + ri;
      if (!seen[k]) {
        var ev = evMap[h.eventId] || {};
        var rounds = D && D.roundsFor ? D.roundsFor(ev, h.subGroupId) : [];
        var rdef = rounds[ri] || {};
        var hs = (DATA.session && DATA.session.assignments || []).filter(function (a) {
          return a.eventId === h.eventId && a.subGroupId === h.subGroupId && (a.roundIndex == null ? 0 : a.roundIndex) === ri;
        });
        var src = hs[0] || h;
        var un = src.timeUnitId ? (unitMap[src.timeUnitId] ? unitMap[src.timeUnitId].index : 9999) : 9999;
        seen[k] = { eid: h.eventId, sgId: h.subGroupId, ri: ri, seq: items.length,
          type: ev.type === 'field' ? 'field' : 'track', name: ev.name || '',
          sgName: sgMap[h.subGroupId] ? sgMap[h.subGroupId].name : '',
          kind: rdef.kind || h.roundKind || '决赛', tuId: src.timeUnitId || '', un: un,
          order: src.order > 0 ? src.order : 9999, heats: [] };
        items.push(seen[k]);
      }
      seen[k].heats.push(h);
    });
    // 是否已有公布成绩：按该组任一参赛者键匹配
    items.forEach(function (it) {
      var done = 0;
      it.heats.forEach(function (h) {
        var list = (h.relayEntries && h.relayEntries.length) ? h.relayEntries : (h.entries || []);
        var hit = list.some(function (en) { var key = entryKeyOf(en); return key && smap[String(h.id) + '|' + key]; });
        if (hit) done++;
      });
      it.done = done; it.total = it.heats.length;
    });
    var q = EV_Q.trim();
    if (q) items = items.filter(function (it) { return (it.name + ' ' + it.sgName + ' ' + it.kind).indexOf(q) >= 0; });
    return items;
  }
  function renderQueryList(st) {
    var items = buildQueryItems(st);
    var byUnit = {};
    items.forEach(function (it) { var uk = it.tuId || ''; (byUnit[uk] = byUnit[uk] || []).push(it); });
    var unitIds = Object.keys(byUnit).sort(function (a, b) {
      if (!a) return 1; if (!b) return -1;
      var ua = DATA.meet && DATA.meet.timeUnits ? DATA.meet.timeUnits.filter(function (u) { return u.id === a; })[0] : null;
      var ub = DATA.meet && DATA.meet.timeUnits ? DATA.meet.timeUnits.filter(function (u) { return u.id === b; })[0] : null;
      var ia = ua ? DATA.meet.timeUnits.indexOf(ua) : 9999, ib = ub ? DATA.meet.timeUnits.indexOf(ub) : 9999;
      return ia - ib;
    });
    var meet = st.meet || {};
    var html = '<input class="live-search" id="evSearch" placeholder="搜索项目 / 子组" value="' + esc(EV_Q) + '">';
    if (!items.length) return html + '<div class="empty">' + (EV_Q ? '无匹配项目' : '暂无可查询的项目') + '</div>';
    unitIds.forEach(function (uk) {
      var list = byUnit[uk].sort(function (a, b) {
        if (a.type !== b.type) return a.type === 'track' ? -1 : 1;
        if (a.order !== b.order) return a.order - b.order;
        if (a.name !== b.name) return a.name < b.name ? -1 : 1;
        if (a.sgName !== b.sgName) return a.sgName < b.sgName ? -1 : 1;
        return (a.ri - b.ri) || (a.seq - b.seq);
      });
      var u = meet.timeUnits ? meet.timeUnits.filter(function (x) { return x.id === uk; })[0] : null;
      var ui = u ? meet.timeUnits.indexOf(u) : 0;
      var label = u && D && D.unitDateLabel ? D.unitDateLabel(u, ui, meet.startDate) : (u ? u.name : '未排单元');
      var gd = 0, gt = 0;
      list.forEach(function (it) { gt += it.total; gd += it.done; });
      html += '<div class="sg-group"><div class="sg-head"><span>' + esc(label) + '</span><span class="sg-prog">' + gd + '/' + gt + '</span></div>';
      [['track', '径赛'], ['field', '田赛']].forEach(function (seg) {
        var segs = list.filter(function (it) { return it.type === seg[0]; });
        if (!segs.length) return;
        html += '<div class="live-type-h live-type-' + seg[0] + '"><i class="live-type-dot"></i>' + seg[1] + '</div>';
        segs.forEach(function (it) {
          var on = SEL && SEL.eid === it.eid && SEL.sgId === it.sgId && SEL.ri === it.ri;
          var flag = it.done === it.total && it.total ? '<span class="ev-flag done">✓ 已公布</span>'
            : it.done ? '<span class="ev-flag part">' + it.done + '/' + it.total + '</span>'
              : '<span class="ev-flag wait">待公布</span>';
          html += '<button class="ev-item' + (on ? ' on' : '') + '" data-pick="' + esc(it.eid) + '|' + esc(it.sgId) + '|' + it.ri + '">' +
            '<span class="ev-line"><span class="ev-name">' + esc((it.sgName ? it.sgName + ' ' : '') + it.name) + '</span>' + flag + '</span>' +
            '<span class="ev-meta2">' + esc(it.kind) + ' · ' + it.total + '组</span></button>';
        });
      });
      html += '</div>';
    });
    return html;
  }

  // ===== 录取进入下一赛次的名单：横向道次表（与分组成绩表同版式） =====
  function renderQualifiedList(st, item) {
    var meet = st.meet || {};
    var ev = (meet.events || []).filter(function (e) { return e.id === item.eid; })[0] || {};
    var nextHeats = (st.heats || []).filter(function (h) {
      return h.eventId === item.eid && h.subGroupId === item.sgId && roundIndexOf(h) === item.ri + 1;
    });
    if (!nextHeats.length) return '<div class="empty small">下一赛次名单待编排端确认后公布</div>';
    var athMap = {}, teamMap = {};
    (st.athletes || []).forEach(function (a) { athMap[a.id] = a; });
    (st.teams || []).forEach(function (t) { teamMap[t.id] = t; });
    // 上一赛次成绩与名次：按预赛分组各自排名
    var prevHeats = (st.heats || []).filter(function (h) {
      return h.eventId === item.eid && h.subGroupId === item.sgId && roundIndexOf(h) === item.ri;
    });
    var prevIds = prevHeats.map(function (h) { return h.id; });
    var prevScores = (st.scores || []).filter(function (s) { return prevIds.indexOf(s.heatId) >= 0 && s.value !== '' && s.value != null; });
    var pmap = scoreMapOf(prevScores), prevInfo = {};
    prevHeats.forEach(function (h) {
      var list = (h.relayEntries && h.relayEntries.length) ? h.relayEntries : (h.entries || []);
      list.forEach(function (en) {
        var k = entryKeyOf(en);
        if (!k || prevInfo[k]) return;
        var sc = pmap[String(h.id) + '|' + k];
        prevInfo[k] = { value: sc ? sc.value : '', record: sc && sc.isRecord ? '破纪录' : '' };
      });
    });
    var noLane = !!(D && D.isNonLaneEvent && D.isNonLaneEvent(ev));
    var html = '';
    nextHeats.slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); }).forEach(function (h, gi) {
      var isRelay = !!(h.relayEntries && h.relayEntries.length);
      var list = (isRelay ? h.relayEntries : h.entries || []).slice();
      list.sort(function (a, b) {
        var la = parseInt(a.lane, 10), lb = parseInt(b.lane, 10);
        if (!isFinite(la)) la = 9999; if (!isFinite(lb)) lb = 9999;
        return la - lb;
      });
      var info = list.map(function (en, i) {
        var a = isRelay ? null : athMap[en.athleteId];
        var tm = teamMap[isRelay ? en.teamId : (a ? a.teamId : null)];
        var key = isRelay ? en.teamId : en.athleteId;
        var p = prevInfo[key] || {};
        var lane = parseInt(en.lane, 10);
        return {
          lane: isFinite(lane) ? lane : (i + 1),
          number: isRelay ? (tm ? D.teamShort(tm) : (en.name || '')) : (a ? a.number : (en.number || '')),
          name: isRelay ? (tm ? tm.name : (en.name || '?')) : (a ? a.name : (en.name || '?')),
          team: tm ? D.teamShort(tm) : (en.team || ''),
          teamFull: tm ? tm.name : '',
          value: p.value || '', record: p.record || ''
        };
      });
      function rowOf(label, cellFn) {
        return '<tr><th class="rh">' + label + '</th>' + info.map(function (x) {
          return '<td>' + cellFn(x) + '</td>';
        }).join('') + '</tr>';
      }
      var heads = info.map(function (x) { return '<th>' + (noLane ? '第' + x.lane + '位' : '第' + x.lane + '道') + '</th>'; }).join('');
      html += '<div class="heat-card"><div class="heat-hd"><b>' + (nextHeats.length > 1 ? '第' + (gi + 1) + '组 · ' : '') + '决赛录取名单</b>' +
        '<span class="muted small">' + list.length + (isRelay ? '队' : '人') + ' · 成绩为上一赛次</span></div>' +
        '<div class="track-scroll"><table class="track-grid" style="min-width:' + (76 + info.length * 94) + 'px">' +
        '<thead><tr><th class="rh"></th>' + heads + '</tr></thead><tbody>' +
        rowOf('号码', function (x) { return esc(x.number) || '&nbsp;'; }) +
        rowOf('姓名', function (x) { return '<b>' + esc(x.name) + '</b>'; }) +
        rowOf('单位', function (x) { return '<span title="' + esc(x.teamFull) + '">' + esc(x.team) + '</span>' || '&nbsp;'; }) +
        rowOf('上轮成绩', function (x) { return x.value === '' ? '<span class="muted">—</span>' : '<span class="score-val">' + esc(x.value) + '</span>'; }) +
        rowOf('纪录', function (x) { return x.record ? '<span class="rec-badge">' + x.record + '</span>' : '<span class="muted">—</span>'; }) +
        '</tbody></table></div></div>';
    });
    return html;
  }

  // ===== 决赛成绩报告单（单项目，名次表） =====
  function renderFinalReport(st, item) {
    var meet = st.meet || {};
    var ev = (meet.events || []).filter(function (e) { return e.id === item.eid; })[0] || {};
    var sgMap = {}; subGroupsOf(meet).forEach(function (s) { sgMap[s.id] = s; });
    var rounds = D && D.roundsFor ? D.roundsFor(ev, item.sgId) : [];
    var fk = rounds.length ? rounds[rounds.length - 1].kind : '决赛';
    var finals = (st.heats || []).filter(function (h) {
      return h.eventId === item.eid && h.subGroupId === item.sgId && (h.roundKind === fk || roundIndexOf(h) === rounds.length - 1);
    });
    var fids = finals.map(function (h) { return h.id; });
    var sc = (st.scores || []).filter(function (s) {
      return ((s.heatId && fids.indexOf(s.heatId) >= 0) || (s.eventId === item.eid && s.subGroupId === item.sgId)) && s.value !== '' && s.value != null;
    });
    if (!sc.length) return '<div class="empty">该项目决赛成绩尚未公布。<br>裁判录入并由编排端确认后显示。</div>';
    var lower = lowerBetterOf(ev);
    sc.sort(function (a, b) {
      var na = D && D.valueToNumber ? D.valueToNumber(a.value, ev.unit) : parseFloat(a.value);
      var nb = D && D.valueToNumber ? D.valueToNumber(b.value, ev.unit) : parseFloat(b.value);
      if (na == null) return 1; if (nb == null) return -1;
      return lower ? na - nb : nb - na;
    });
    var athMap = {}, teamMap = {};
    (st.athletes || []).forEach(function (a) { athMap[a.id] = a; });
    (st.teams || []).forEach(function (t) { teamMap[t.id] = t; });
    // 名次与加分口径与本地版 tieRanksAndPoints 完全一致：
    // 竞争排名（并列同名次、下一不同成绩跳位）+ 并列名次所占分值之和 ÷ 并列人数。
    var rule = D && D.scoringRuleFor ? D.scoringRuleFor(meet) : [];
    var showPts = rule.length > 0; // 未配置录取计分名次时不显示加分列
    var rankOf = {}, prevNum = null, curRank = 0;
    sc.forEach(function (s, i) {
      var num = D && D.valueToNumber ? D.valueToNumber(s.value, ev.unit) : parseFloat(s.value);
      if (i === 0 || prevNum == null || num !== prevNum) curRank = i + 1;
      rankOf[i] = curRank; prevNum = num;
    });
    var ptsOf = {};
    Object.keys(rankOf).forEach(function (k) {
      var rk = rankOf[k];
      if (ptsOf[rk] != null) return;
      var k2 = 0, sum = 0, anyScored = false;
      Object.keys(rankOf).forEach(function (k3) {
        if (rankOf[k3] !== rk) return;
        k2++;
        var ri = rk - 1 + (k2 - 1), pt = rule[ri] != null ? rule[ri] : 0;
        sum += pt; if (rule[ri] != null) anyScored = true;
      });
      var avg = anyScored ? sum / k2 : 0;
      Object.keys(rankOf).forEach(function (k4) { if (rankOf[k4] === rk) ptsOf[rk] = avg; });
    });
    var rows = sc.map(function (s, i) {
      var a = athMap[s.athleteId], tm = a ? teamMap[a.teamId] : null;
      var rk = rankOf[i];
      var rkCls = rk === 1 ? ' r1' : rk === 2 ? ' r2' : rk === 3 ? ' r3' : '';
      var pts = ptsOf[rk];
      var ptsTxt = pts == null ? '' : (Math.round(pts * 100) / 100);
      return '<tr><td><span class="rk' + rkCls + '">' + rk + '</span></td>' +
        '<td>' + esc(a ? a.name : (s.name || '?')) + (s.isRecord ? '<span class="rec-badge">破纪录</span>' : '') + '</td>' +
        '<td>' + esc(tm ? D.teamShort(tm) : (s.team || '')) + '</td>' +
        '<td class="muted">' + esc(a ? a.number : (s.number || '')) + '</td>' +
        '<td class="num"><b>' + esc(s.value) + '</b>' + (ev.unit ? ' ' + esc(ev.unit) : '') + '</td>' +
        (showPts ? '<td class="num">' + ptsTxt + '</td>' : '') + '</tr>';
    }).join('');
    var cg = showPts
      ? '<colgroup><col style="width:11%"><col style="width:26%"><col style="width:20%"><col style="width:14%"><col style="width:17%"><col style="width:12%"></colgroup>'
      : '<colgroup><col style="width:13%"><col style="width:30%"><col style="width:22%"><col style="width:16%"><col style="width:19%"></colgroup>';
    var th = showPts
      ? '<thead><tr><th>名次</th><th>姓名</th><th>代表队</th><th>号码</th><th class="num">成绩</th><th class="num">加分</th></tr></thead>'
      : '<thead><tr><th>名次</th><th>姓名</th><th>代表队</th><th>号码</th><th class="num">成绩</th></tr></thead>';
    return '<div class="card"><div class="tbl-wrap"><table>' + cg + th + '<tbody>' + rows + '</tbody></table></div></div>';
  }

  // ===== 右侧详情：预赛=录取名单+各组预赛成绩；决赛=成绩报告单 =====
  function renderDetail(st) {
    if (!SEL) return '<div class="detail-card"><div class="empty">请从左侧选择一个项目查看成绩</div></div>';
    var meet = st.meet || {};
    var ev = (meet.events || []).filter(function (e) { return e.id === SEL.eid; })[0] || {};
    var sgMap = {}; subGroupsOf(meet).forEach(function (s) { sgMap[s.id] = s; });
    var rounds = D && D.roundsFor ? D.roundsFor(ev, SEL.sgId) : [];
    var isFinal = SEL.ri >= rounds.length - 1;
    var subName = sgMap[SEL.sgId] ? sgMap[SEL.sgId].name : '';
    var groupCount = (st.heats || []).filter(function (h) {
      return h.eventId === SEL.eid && h.subGroupId === SEL.sgId && roundIndexOf(h) === SEL.ri;
    }).length;
    var html = '<div class="detail-card"><h2>' + esc(subName + ' ' + ev.name) + '</h2>' +
      '<p class="sub">' + esc(isFinal ? '决赛' : (rounds[SEL.ri] && rounds[SEL.ri].kind || '预赛')) + ' · 共 ' + groupCount + ' 组 · ' + esc(ev.unit || '') + '</p>';
    if (!isFinal) {
      html += '<div class="detail-sec"><h3>录取进入决赛名单（按决赛道次）</h3>' + renderQualifiedList(st, SEL) + '</div>';
      html += '<div class="detail-sec"><h3>各组预赛成绩</h3>' + renderSelectedHeats(st, SEL) + '</div>';
    } else {
      html += '<div class="detail-sec"><h3>决赛成绩报告单</h3>' + renderFinalReport(st, SEL) + '</div>';
    }
    return html + '</div>';
  }

  // 仅渲染选中项目的分组成绩（复用横向道次表）
  function renderSelectedHeats(st, item) {
    var meet = st.meet || {};
    var hs = (st.heats || []).filter(function (h) {
      return h.eventId === item.eid && h.subGroupId === item.sgId && roundIndexOf(h) === item.ri;
    });
    var smap = scoreMapOf(st.scores);
    var q = qualificationFor(st, item.eid, item.sgId, item.ri);
    if (!hs.length) return '<div class="empty">暂无分组数据</div>';
    var html = '';
    hs.slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); }).forEach(function (h, i) {
      html += renderTrackHeat(st, h, i + 1, smap, q);
    });
    return html;
  }

  // ===== 内存里复刻破纪录闭环：清本届纪录 → detectRecords → 应用 scoreUpdates =====
  // 与本地版 ui.js applyRecordClosure 同口径，但不落库（只读）
  function buildComputedState() {
    var st = {
      meet: DATA.meet || {},
      teams: DATA.teams || [],
      athletes: DATA.athletes || [],
      heats: DATA.heats || [],
      session: DATA.session || {},
      penalties: DATA.penalties || [],
      records: clone(DATA.records || []),
      scores: visibleScores().map(function (r) { var p = clone(r.payload || {}); p.id = p.id || r.row_key; return p; })
    };
    var meet = st.meet;
    // 先清本届纪录与 isRecord 快照，让引擎只把往届纪录当基线重新跑一遍
    st.records = st.records.filter(function (r) { return !r.isCurrent || !D.recordForMeet(r, meet.name); });
    st.scores = st.scores.map(function (s0) { var c = clone(s0); c.isRecord = false; return c; });
    var det = D.detectRecords(st) || {};
    var upMap = {};
    (det.scoreUpdates || []).forEach(function (u) { upMap[u.scoreId] = true; });
    st.scores = st.scores.map(function (s0) { var c = clone(s0); c.isRecord = !!upMap[c.id]; return c; });
    st.records = det.records || st.records;
    return st;
  }

  // ===== 渲染：成绩公告 =====
  function renderResults(st) {
    var list = D.buildResultsBulletin(st) || [];
    if (!list.length) {
      return '<div class="empty">' +
        (SCORES.length ? '裁判已录入 ' + SCORES.length + ' 条成绩，尚未确认公布。<br>编排端点击「成绩确认」后，决赛成绩会在这里公开。'
          : '还没有已录入的成绩。<br>裁判录入并由编排端确认公布后，决赛成绩会出现在这里。') + '</div>';
    }
    var html = '';
    list.forEach(function (g) {
      var title = esc(g.eventName) + (g.subGroupName ? ' · ' + esc(g.subGroupName) : '');
      var rows = (g.rows || []).map(function (r) {
        var rkCls = r.rank === 1 ? ' r1' : r.rank === 2 ? ' r2' : r.rank === 3 ? ' r3' : '';
        return '<tr><td><span class="rk' + rkCls + '">' + r.rank + '</span></td>' +
          '<td>' + esc(r.name) + (r.isRecord ? '<span class="rec-badge">破纪录</span>' : '') + '</td>' +
          '<td>' + esc(r.team) + '</td><td class="muted">' + esc(r.number) + '</td>' +
          '<td class="num"><b>' + esc(r.value) + '</b>' + (g.unit ? ' ' + esc(g.unit) : '') + '</td></tr>';
      }).join('');
      html += '<div class="card"><h3>' + title + '</h3><div class="tbl-wrap"><table><colgroup><col style="width:13%"><col style="width:30%"><col style="width:22%"><col style="width:16%"><col style="width:19%"></colgroup><thead><tr><th>名次</th><th>姓名</th><th>代表队</th><th>号码</th><th class="num">成绩</th></tr></thead><tbody>' + rows + '</tbody></table></div></div>';
    });
    return html;
  }

  // ===== 渲染：积分榜（分类别） =====
  // 大组名列表（从 meet.groups 取，去重）
  function groupNames(st) {
    var groups = ((st.meet && st.meet.groups) || []).filter(function (g) { return g && g.name; });
    var names = [];
    groups.forEach(function (g) { if (names.indexOf(g.name) < 0) names.push(g.name); });
    return names;
  }
  // 当前大组：未选或已失效时回退到第一个大组（不再有「全部」选项）
  function normGroup(st) {
    var names = groupNames(st);
    if (!GROUP || names.indexOf(GROUP) < 0) GROUP = names[0] || '';
    return GROUP;
  }
  // 大组筛选条：从 meet.groups 取大组名（高一/高二/高三…），点击只看该大组的团体总分榜
  function renderGroupBar(st) {
    var names = groupNames(st);
    if (!names.length) return '';
    var cur = normGroup(st);
    var html = '<div class="group-bar"><span class="group-bar-label">大组查询</span>';
    names.forEach(function (n) {
      html += '<button data-group="' + esc(n) + '"' + (cur === n ? ' class="on"' : '') + '>' + esc(n) + '</button>';
    });
    return html + '</div>';
  }

  function renderPoints(st) {
    var cats = D.computeTeamScores(st) || [];
    if (!cats.length || !cats.some(function (c) { return (c.rows || []).length; })) return '<div class="empty">积分榜暂无数据。<br>成绩录入确认后自动计算。</div>';
    // 大组筛选：类别名如「高一·团体总分」/「高一·团体总分·男子」，按大组名前缀匹配
    var grp = normGroup(st);
    if (grp) cats = cats.filter(function (c) {
      var n = String(c.category || '');
      return n === grp || n.indexOf(grp + '·') === 0 || n.indexOf(grp) === 0;
    });
    if (!cats.length) return '<div class="empty">' + esc(grp || '') + ' 暂无团体总分数据。<br>成绩录入确认后自动计算。</div>';
    var html = '';
    cats.forEach(function (c) {
      var rows = (c.rows || []).map(function (t, i) {
        var rkCls = (i + 1) === 1 ? ' r1' : (i + 1) === 2 ? ' r2' : (i + 1) === 3 ? ' r3' : '';
        var extra = [];
        if (t.recordBonus) extra.push('破纪录 +' + t.recordBonus);
        if (t.penalty) extra.push('扣分 -' + t.penalty);
        return '<tr><td><span class="rk' + rkCls + '">' + (i + 1) + '</span></td><td>' + esc(t.teamName) + '</td>' +
          '<td class="num"><b>' + (Math.round(t.points * 100) / 100) + '</b></td>' +
          '<td class="muted small">' + (extra.length ? esc(extra.join('，')) : '—') + '</td></tr>';
      }).join('');
      html += '<div class="cat-title">' + esc(c.category) + '</div><div class="card"><div class="tbl-wrap"><table><thead><tr><th>名次</th><th>代表队</th><th class="num">总分</th><th>说明</th></tr></thead><tbody>' + rows + '</tbody></table></div></div>';
    });
    return html;
  }

  // ===== 渲染：纪录榜 =====
  function renderRecords(st) {
    var rows = D.queryRecords(st, {}) || [];
    if (!rows.length) return '<div class="empty">暂无纪录数据。<br>可在「初始设置 → 往届纪录录入」添加，或录入成绩后自动生成。</div>';
    // 当前纪录优先，往届按项目名/年份排序
    rows = rows.slice().sort(function (a, b) { if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1; return 0; });
    var html = '<div class="card"><div class="tbl-wrap"><table><thead><tr><th>项目</th><th>成绩</th><th>保持者</th><th>代表队</th><th>届次</th><th>状态</th></tr></thead><tbody>';
    rows.forEach(function (r) {
      var status = r.isCurrent ? '<span class="cur-badge">本届纪录</span>' : (r.isBrokenByCurrent ? '<span class="brk-badge">已被打破</span>' : '<span class="muted small">往届</span>');
      html += '<tr><td>' + esc(r.eventName) + (r.subGroupName ? ' · ' + esc(r.subGroupName) : '') + '</td>' +
        '<td class="num"><b>' + esc(r.value) + '</b></td><td>' + esc(r.holder) + '</td>' +
        '<td>' + esc(r.teamName) + '</td><td class="muted small">' + esc(r.meetName || r.year) + '</td><td>' + status + '</td></tr>';
    });
    html += '</tbody></table></div></div>';
    return html;
  }

  function render() {
    if (!DATA) return;
    try {
      var st = buildComputedState();
      var info = publishInfo();
      var banner = info
        ? '<div class="publish-banner ok">已公布 · ' + esc(new Date(info.at).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })) + (info.by ? ' · ' + esc(info.by) : '') + '</div>'
        : '<div class="publish-banner wait">成绩尚未公布：编排端确认后才会在此公开</div>';
      var body;
      if (VIEW === 'total') {
        var subTabs = '<div class="subtabs">' +
          '<button data-tab="points"' + (TAB === 'points' ? ' class="on"' : '') + '>团体总分</button>' +
          '<button data-tab="records"' + (TAB === 'records' ? ' class="on"' : '') + '>纪录榜</button></div>';
        body = '<div class="card">' + subTabs +
          (TAB === 'records' ? renderRecords(st) : renderGroupBar(st) + renderPoints(st)) + '</div>';
      } else {
        if (!SEL) {
          var first = buildQueryItems(st)[0];
          if (first) SEL = { eid: first.eid, sgId: first.sgId, ri: first.ri };
        }
        body = '<div class="query-layout"><aside class="side-list">' + renderQueryList(st) + '</aside>' +
          '<div class="detail-pane" id="detailPane">' + renderDetail(st) + '</div></div>';
      }
      $('content').innerHTML = banner + body;
    } catch (e) {
      $('content').innerHTML = '<div class="empty">成绩计算出错：' + esc(e.message || e) + '<br>请联系管理员。</div>';
    }
  }
  // 只刷新右侧详情（点击左侧项目时避免丢失搜索框焦点/滚动位置）
  function renderDetailOnly() {
    if (!DATA) return;
    try {
      var st = buildComputedState();
      var pane = $('detailPane');
      if (pane) pane.innerHTML = renderDetail(st);
      Array.prototype.forEach.call(document.querySelectorAll('.ev-item'), function (b) {
        var p = (b.getAttribute('data-pick') || '').split('|');
        b.classList.toggle('on', !!SEL && p[0] === SEL.eid && p[1] === SEL.sgId && Number(p[2]) === SEL.ri);
      });
    } catch (e) { toast('详情刷新失败：' + (e.message || e)); }
  }

  // ===== 载入某届 =====
  async function loadMeet(meetKey) {
    $('content').innerHTML = '<div class="loading">正在读取云端成绩…</div>';
    try {
      var rows = await loadScores(meetKey);
      SCORES = rows;
      MEET = MEETS.filter(function (m) { return m.meet_key === meetKey; })[0] || MEET;
      DATA = MEET && MEET.data ? MEET.data : {};
      $('meetName').textContent = (MEET && MEET.name ? MEET.name : '成绩公告') + (MEET && MEET.year ? ' · ' + MEET.year : '');
      render();
      $('refreshTip').textContent = '更新于 ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch (e) {
      $('content').innerHTML = '<div class="empty">读取云端数据失败：' + esc(e.message || e) + '<br>请检查网络后点「刷新」。</div>';
    }
  }

  async function refresh(silent) {
    if (!silent) toast('正在刷新…');
    try {
      await loadMeets();
      var key = (MEET && MEET.meet_key) || (MEETS[0] && MEETS[0].meet_key);
      if (key) await loadMeet(key);
    } catch (e) {
      if (!silent) $('content').innerHTML = '<div class="empty">刷新失败：' + esc(e.message || e) + '<br>请检查网络后重试。</div>';
    }
  }

  // ===== 初始化 =====
  document.addEventListener('click', function (e) {
    var v = e.target.closest('button[data-view]');
    if (v) {
      VIEW = v.getAttribute('data-view');
      Array.prototype.forEach.call($('quickNav').querySelectorAll('button'), function (x) { x.classList.toggle('on', x === v); });
      render();
      return;
    }
    var grp = e.target.closest('button[data-group]');
    if (grp) {
      GROUP = grp.getAttribute('data-group') || '';
      render();
      return;
    }
    var pick = e.target.closest('button[data-pick]');
    if (pick) {
      var p = (pick.getAttribute('data-pick') || '').split('|');
      if (p.length === 3) { SEL = { eid: p[0], sgId: p[1], ri: Number(p[2]) }; renderDetailOnly(); }
      return;
    }
    var b = e.target.closest('button[data-tab]');
    if (!b) return;
    TAB = b.getAttribute('data-tab');
    render();
  });
  // 项目搜索：输入即时过滤左侧列表，保持详情不变
  document.addEventListener('input', function (e) {
    if (!e.target || e.target.id !== 'evSearch') return;
    EV_Q = e.target.value || '';
    var st = DATA ? buildComputedState() : null;
    if (!st) return;
    var box = document.querySelector('.side-list');
    if (!box) return;
    var scroll = box.scrollTop;
    box.innerHTML = renderQueryList(st);
    var inp = $('evSearch'); if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    box.scrollTop = scroll;
  });
  $('btnRefresh').onclick = function () { refresh(false); };
  $('meetSel').addEventListener('change', function () { SEL = null; loadMeet(this.value); });

  (async function init() {
    try {
      MEETS = await loadMeets();
      if (!MEETS.length) {
        $('meetName').textContent = '成绩公告';
        $('content').innerHTML = '<div class="empty">云端还没有运动会数据。<br>请管理员先在云端建届并导入本地数据。</div>';
        return;
      }
      var active = MEETS.filter(function (m) { return m.status === 'active'; });
      var pool = active.length ? active : MEETS;
      if (pool.length > 1) {
        $('meetPick').classList.remove('hide');
        $('meetSel').innerHTML = pool.map(function (m) { return '<option value="' + esc(m.meet_key) + '">' + esc(m.name) + (m.year ? ' · ' + esc(m.year) : '') + '</option>'; }).join('');
      }
      await loadMeet(pool[0].meet_key);
      setInterval(function () { if (document.visibilityState !== 'hidden') refresh(true); }, REFRESH_MS);
      window.addEventListener('online', function () { refresh(true); });
    } catch (e) {
      $('content').innerHTML = '<div class="empty">初始化失败：' + esc(e.message || e) + '</div>';
    }
  })();

  // 供专项测试注入/检查
    window.__public = {
      buildComputedState: function () { return DATA ? buildComputedState() : null; },
      renderResults: renderResults, renderPoints: renderPoints, renderRecords: renderRecords,
      renderTrackGroups: renderTrackGroups, renderTrackHeat: renderTrackHeat,
      buildQueryItems: buildQueryItems, renderQueryList: renderQueryList,
      renderQualifiedList: renderQualifiedList, renderFinalReport: renderFinalReport,
      renderGroupBar: renderGroupBar, setGroup: function (g) { GROUP = g || ''; },
      setData: function (meets, data, scores) { MEETS = meets; MEET = meets[0]; DATA = data; SCORES = scores; },
      setSel: function (eid, sgId, ri) { SEL = { eid: eid, sgId: sgId, ri: ri }; },
      setView: function (v) { VIEW = v; },
      render: render
    };
})();
