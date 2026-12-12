/* ============================================================
 * judge.js — 裁判现场成绩录入（阶段 2）
 * 数据：从 sm_meets.data 读本届底稿（meet/teams/athletes/heats/...）
 * 成绩：按行写 sm_scores，row_key=heatId|athleteId，并发安全
 * 兜底：录入先写本机 localStorage 队列，联网后自动补传
 * 计分/破纪录：复用本地版 domain.js 纯函数
 * ============================================================ */
(function () {
  'use strict';

  var cloud = WorkBuddyCloud.createWorkBuddyCloud({
    endpoint: 'https://yz-sports-meet.app.workbuddy.host',
    oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
    publishableKey: (window.WorkbuddyCloudConfig && window.WorkbuddyCloudConfig.publishableKey) || ''
  });
  var D = window.Domain;
  var ME = null, MEET = null, DATA = null, DEPT = null, lastHeatsSig = null;
  var pendingOtp = null;
  var CUR_EV = null, CUR_HEAT = null, CUR_SUB = null, CUR_ROUND = null, EV_Q = '';
  var SCORES = [];          // 云端成绩行（含本地暂存覆盖）
  var QKEY = 'smm_cloud_score_queue'; // 本机待上传队列

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function unwrap(r) { if (r && r.error) throw r.error; return r ? r.data : null; }
  function err(m) { $('jdErr').textContent = m || ''; }
  function toast(m) { var t = $('toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t._tm); t._tm = setTimeout(function () { t.classList.remove('show'); }, 2600); }

  // ===== 本机暂存队列（热点兜底） =====
  function loadQueue() { try { return JSON.parse(localStorage.getItem(QKEY) || '[]'); } catch (e) { return []; } }
  function saveQueue(q) { localStorage.setItem(QKEY, JSON.stringify(q)); updateQueueInfo(); }
  function queuePut(row) {
    var q = loadQueue();
    var old = q.filter(function (x) { return x.row_key === row.row_key; })[0];
    if (old) { old.payload = row.payload; old.deleted = !!row.deleted; }
    else q.push(row);
    saveQueue(q);
  }
  function queueRemove(rowKey) { saveQueue(loadQueue().filter(function (x) { return x.row_key !== rowKey; })); }
  function updateQueueInfo() {
    var n = loadQueue().length;
    var el = $('queueInfo'); if (el) el.textContent = n ? ('待上传 ' + n + ' 条') : '';
    var b = $('netBadge'); if (b && n && !b.classList.contains('off')) { b.className = 'net-badge pending'; b.textContent = '待同步 ' + n; }
  }

  // ===== 认证 =====
  async function getSession() { try { var r = await cloud.auth.getSession(); return r && r.data ? r.data : null; } catch (e) { return null; } }
  async function ensureProfile(session, inviteCode) {
    var user = session && session.user; if (!user) return null;
    var rows = unwrap(await cloud.database.from('sm_profiles').select('*')) || [];
    var mine = rows.filter(function (p) { return p.owner_id === user.id; })[0];
    if (!mine) {
      if (!inviteCode) throw new Error('首次登录请填写裁判邀请码');
      try {
        var ins = unwrap(await cloud.database.from('sm_profiles').insert({ display_name: user.name || user.phone, phone: user.phone || '', role: 'judge' }).select('*'));
        mine = ins && ins[0];
      } catch (e) {
        rows = unwrap(await cloud.database.from('sm_profiles').select('*')) || [];
        mine = rows.filter(function (p) { return p.owner_id === user.id; })[0];
      }
    }
    if (inviteCode) {
      var key = mine.meet_key || (await pickActiveMeetKey());
      var ir = unwrap(await cloud.database.rpc('sm_register_judge', { p_code: inviteCode, p_meet_key: key }));
      if (ir !== 'ok') throw new Error(ir || '邀请码无效');
      rows = unwrap(await cloud.database.from('sm_profiles').select('*')) || [];
      mine = rows.filter(function (p) { return p.owner_id === user.id; })[0] || mine;
    }
    return { id: user.id, name: mine.display_name || user.phone, role: mine.role, meetKey: mine.meet_key || '', deptId: mine.dept_id || '' };
  }
  async function pickActiveMeetKey() {
    var rows = unwrap(await cloud.database.from('sm_meets').select('meet_key').eq('status', 'active')) || [];
    return rows.length ? rows[0].meet_key : '';
  }

  $('jdSend').onclick = async function () {
    var phone = $('jdPhone').value.trim();
    if (!/^1\d{10}$/.test(phone)) { err('请输入正确的 11 位手机号'); return; }
    err(''); var btn = this; btn.disabled = true; btn.textContent = '发送中…';
    try {
      var sent = await cloud.auth.sendOtp({ phone: phone });
      if (sent && sent.error) throw new Error(sent.error.message);
      pendingOtp = { phone: phone, verificationId: sent.data.verificationId, isExistingUser: sent.data.isExistingUser };
      err('验证码已发送'); var n = 60; btn.textContent = n + 's';
      var tm = setInterval(function () { n--; if (n <= 0) { clearInterval(tm); btn.disabled = false; btn.textContent = '重新获取'; } else btn.textContent = n + 's'; }, 1000);
    } catch (e) { err('发送失败：' + e.message); btn.disabled = false; btn.textContent = '获取验证码'; }
  };
  $('jdSubmit').onclick = async function () {
    var btn = this; btn.disabled = true; err('');
    try {
      if (!pendingOtp) throw new Error('请先获取验证码');
      var code = $('jdCode').value.trim(); if (!code) throw new Error('请输入验证码');
      var res = await cloud.auth.verifyOtp({ phone: pendingOtp.phone, verificationId: pendingOtp.verificationId, isExistingUser: pendingOtp.isExistingUser, token: code });
      if (res && res.error) throw new Error(res.error.message);
      ME = await ensureProfile(res.data, $('jdInvite').value.trim());
      if (ME.role !== 'judge') throw new Error('该账号不是裁判员');
      pendingOtp = null; await enterApp();
    } catch (e) { err(e.message || '登录失败'); btn.disabled = false; }
  };
  $('jdCode').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('jdSubmit').click(); });
  $('btnLogout').onclick = async function () { await cloud.auth.signOut(); location.reload(); };
  if ($('evSearch')) $('evSearch').addEventListener('input', function () { EV_Q = this.value.trim(); renderEventList(); });

  // ===== 进入 =====
  async function enterApp() {
    $('loginMask').classList.add('hide'); $('app').classList.remove('hide');
    var meets = unwrap(await cloud.database.from('sm_meets').select('*')) || [];
    MEET = meets.filter(function (m) { return m.meet_key === ME.meetKey; })[0] || meets.filter(function (m) { return m.status === 'active'; })[0];
    if (!MEET) { $('evList').innerHTML = '<div class="empty">云端还没有导入运动会数据，请联系管理员。</div>'; return; }
    DATA = MEET.data || {};
    lastHeatsSig = JSON.stringify(DATA.heats || []);
    var depts = unwrap(await cloud.database.from('sm_departments').select('*')) || [];
    DEPT = depts.filter(function (d) { return d.meet_key === MEET.meet_key && d.dept_key === ME.deptId; })[0] || { name: ME.deptId || '未分配', event_ids: [] };
    $('deptBadge').textContent = DEPT.name;
    // 载入成绩：云端 + 本机队列覆盖
    var remote = unwrap(await cloud.database.from('sm_scores').select('*').eq('meet_key', MEET.meet_key)) || [];
    SCORES = remote.map(function (r) { return r.payload || {}; });
    loadQueue().forEach(function (q) {
      if (q.deleted) SCORES = SCORES.filter(function (s) { return rowKeyOf(s) !== q.row_key; });
      else { var i = SCORES.findIndex(function (s) { return rowKeyOf(s) === q.row_key; }); if (i >= 0) SCORES[i] = q.payload; else SCORES.push(q.payload); }
    });
    renderEventList();
    updateSteps();
    await syncQueue();
    netListen();
  }

  function rowKeyOf(s) { return (s.heatId || '') + '|' + (s.athleteId || s.relayTeamId || ''); }
  function myEventIds() {
    var evs = (DATA.meet && DATA.meet.events) || [];
    var ids = DEPT.event_ids || [];
    var base = ids.length ? ids.slice() : evs.map(function (e) { return e.id; });
    // 部门名兜底：径赛部只留 track、田赛部只留 field（防止导入后 event_ids 的 id 变化失效）
    var dn = DEPT.name || '';
    var wantType = /径赛/.test(dn) ? 'track' : (/田赛/.test(dn) ? 'field' : null);
    if (wantType) base = base.filter(function (id) { var e = evs.filter(function (x) { return x.id === id; })[0]; return e && e.type === wantType; });
    return base;
  }
  function eventById(id) { return ((DATA.meet && DATA.meet.events) || []).filter(function (e) { return e.id === id; })[0]; }
  // 竞赛分组（子组）：把 meet.groups[].children 摊平，保留大组名与顺序
  function subGroups() {
    var out = [];
    ((DATA.meet && DATA.meet.groups) || []).forEach(function (g) {
      (g.children || []).forEach(function (sg) {
        out.push({ id: sg.id, name: sg.name, parent: g.name, gender: sg.gender || '' });
      });
    });
    return out;
  }
  function subGroupName(sgId) {
    var s = subGroups().filter(function (x) { return x.id === sgId; })[0];
    return s ? s.name : '';
  }

  // 按赛程编排的日程顺序返回项目 id（口径同本地版 liveScheduleOrder：时间单元→径赛/田赛→顺序号）
  function scheduleEventOrder() {
    var meet = DATA.meet || {};
    var unitNum = {}; (meet.timeUnits || []).forEach(function (u, i) { unitNum[u.id] = i + 1; });
    var evMap = {}; (meet.events || []).forEach(function (e) { evMap[e.id] = e; });
    var assigns = (DATA.session && DATA.session.assignments) || [];
    var heats = DATA.heats || [];
    function assignOf(h) {
      var hit = null, hitOrd = 9999;
      assigns.forEach(function (a) {
        if (a.eventId !== h.eventId) return;
        if (a.subGroupId != null && (a.subGroupId || '') !== (h.subGroupId || '')) return;
        if (a.roundIndex != null && a.roundIndex !== (h.roundIndex || 0)) return;
        var o = a.order > 0 ? a.order : 9999;
        if (!hit || o < hitOrd) { hit = a; hitOrd = o; }
      });
      return hit;
    }
    var rows = heats.map(function (h, i) {
      var a = assignOf(h);
      var tu = a ? (a.timeUnitId || '') : (h.timeUnitId || '');
      var o = a ? (a.order > 0 ? a.order : 0) : (h.order > 0 ? h.order : 0);
      var ev = evMap[h.eventId];
      return { eid: h.eventId, un: unitNum[tu] || 9999, type: (ev && ev.type === 'field') ? 1 : 0,
               order: o, name: ev ? ev.name : '', i: i };
    });
    rows.sort(function (x, y) {
      if (x.un !== y.un) return x.un - y.un;
      if (x.type !== y.type) return x.type - y.type;
      var ox = x.order > 0 ? x.order : 9999, oy = y.order > 0 ? y.order : 9999;
      if (ox !== oy) return ox - oy;
      if (x.name !== y.name) return x.name < y.name ? -1 : 1;
      return x.i - y.i;
    });
    var seen = {}, out = [];
    rows.forEach(function (r) { if (!seen[r.eid]) { seen[r.eid] = 1; out.push(r.eid); } });
    return out;
  }

  // 项目在某子组下的全部赛次（预赛/复赛/决赛）；决赛即使还没生成分组也列出
  function roundDefs(eid, sgId) {
    var ev = eventById(eid);
    var rs = (D && D.roundsFor && ev) ? (D.roundsFor(ev, sgId) || []) : ((ev && ev.rounds) || []);
    return rs.length ? rs : [{ kind: '决赛' }];
  }
  function roundHasEntries(hs) {
    return hs.some(function (h) { return (h.entries && h.entries.length) || (h.relayEntries && h.relayEntries.length); });
  }
  // 某赛次行在赛程编排里的位置：时间单元顺序 + 单元内比赛顺序号（与本地版「按比赛顺序排序」同口径）
  function schedPos(eid, sgId, ri) {
    var assigns = (DATA.session && DATA.session.assignments) || [];
    var units = (DATA.meet && DATA.meet.timeUnits) || [];
    var best = null, bestOrd = 9999;
    assigns.forEach(function (a) {
      if (a.eventId !== eid) return;
      if (a.subGroupId && sgId && a.subGroupId !== sgId) return;
      if ((a.roundIndex == null ? 0 : a.roundIndex) !== ri) return;
      var o = a.order > 0 ? a.order : 9999;
      if (!best || o < bestOrd) { best = a; bestOrd = o; }
    });
    if (!best) {
      // 编排缺失时回退到分组自带的单元/顺序
      best = (DATA.heats || []).filter(function (h) {
        return h.eventId === eid && h.subGroupId === sgId && (h.roundIndex == null ? 0 : h.roundIndex) === ri;
      })[0] || {};
      bestOrd = best.order > 0 ? best.order : 9999;
    }
    var un = 9999;
    if (best.timeUnitId) units.forEach(function (u, i) { if (u.id === best.timeUnitId) un = i; });
    return { un: un, order: bestOrd };
  }
  // 某「项目 × 子组 × 赛次」行的时间单元归属与单元内顺序，口径同本地版 liveScheduleOrder：
  // 优先取 session.assignments 的最新值，缺失时回退 heat 生成时的快照字段。
  function rowSched(eid, sgId, ri, hs) {
    var assigns = (DATA.session && DATA.session.assignments) || [];
    var units = (DATA.meet && DATA.meet.timeUnits) || [];
    var best = null, bestOrd = 9999;
    assigns.forEach(function (a) {
      if (a.eventId !== eid) return;
      if (a.subGroupId && sgId && a.subGroupId !== sgId) return;
      if ((a.roundIndex == null ? 0 : a.roundIndex) !== ri) return;
      var o = a.order > 0 ? a.order : 9999;
      if (!best || o < bestOrd) { best = a; bestOrd = o; }
    });
    var src = best || ((hs && hs[0]) || {});
    var tuId = src.timeUnitId || '';
    var un = 9999;
    units.forEach(function (u, i) { if (u.id === tuId) un = i; });
    return { tuId: tuId, un: un, order: (src.order > 0 ? src.order : 9999) };
  }
  // 左侧「负责项目」：与本地版现场录分侧栏同构——按时间单元分区（11月5日 上午），
  // 单元内再分径赛/田赛，每行「子组名 项目名」+「预赛 · N组」，顺序完全跟随赛程编排。
  function renderEventList() {
    var heats = DATA.heats || [];
    var mineSet = {}; myEventIds().forEach(function (eid) { mineSet[eid] = 1; });
    var meet = DATA.meet || {};
    var evMap = {}, sgMap = {}, unitMap = {};
    (meet.events || []).forEach(function (e) { evMap[e.id] = e; });
    subGroups().forEach(function (s) { sgMap[s.id] = s; });
    (meet.groups || []).forEach(function (g) { if (!sgMap[g.id]) sgMap[g.id] = { id: g.id, name: g.name }; });
    (meet.timeUnits || []).forEach(function (u, i) { unitMap[u.id] = { unit: u, index: i }; });

    // 合并为「项目 × 子组 × 赛次」行；单元归属/顺序由该行首组的编排决定。
    var seen = {}, items = [];
    heats.forEach(function (h) {
      if (!mineSet[h.eventId]) return;
      var ri = h.roundIndex == null ? 0 : h.roundIndex;
      var k = h.eventId + '|' + h.subGroupId + '|' + ri;
      if (!seen[k]) {
        var ev = evMap[h.eventId] || {};
        var sc = rowSched(h.eventId, h.subGroupId, ri, [h]);
        var rds = roundDefs(h.eventId, h.subGroupId);
        seen[k] = { key: k, eid: h.eventId, sgId: h.subGroupId, ri: ri,
          roundKind: h.roundKind || (rds[ri] && rds[ri].kind) || '决赛',
          type: ev.type === 'field' ? 'field' : 'track', name: ev.name || '',
          heats: [], tuId: sc.tuId, un: sc.un, order: sc.order, seq: items.length };
        items.push(seen[k]);
      }
      seen[k].heats.push(h);
    });

    var q = EV_Q.trim();
    if (q) items = items.filter(function (it) {
      var hay = it.name + ' ' + (sgMap[it.sgId] ? sgMap[it.sgId].name : '') + ' ' + it.roundKind;
      return hay.indexOf(q) >= 0;
    });

    // 按时间单元分组；单元内按 类型(径赛→田赛) → 比赛顺序号 → 项目名 → 子组 → 赛次。
    var byUnit = {};
    items.forEach(function (it) { var uk = it.tuId || ''; (byUnit[uk] = byUnit[uk] || []).push(it); });
    var unitIds = Object.keys(byUnit).sort(function (a, b) {
      if (a === '') return 1; if (b === '') return -1;
      return (unitMap[a] ? unitMap[a].index : 9999) - (unitMap[b] ? unitMap[b].index : 9999);
    });
    var html = '';
    unitIds.forEach(function (uk) {
      var list = byUnit[uk].sort(function (a, b) {
        if (a.type !== b.type) return a.type === 'track' ? -1 : 1;
        if (a.order !== b.order) return a.order - b.order;
        if (a.name !== b.name) return a.name < b.name ? -1 : 1;
        var sa = sgMap[a.sgId] ? sgMap[a.sgId].name : '', sb = sgMap[b.sgId] ? sgMap[b.sgId].name : '';
        if (sa !== sb) return sa < sb ? -1 : 1;
        return (a.ri - b.ri) || (a.seq - b.seq);
      });
      var u = unitMap[uk];
      var label = u ? D.unitDateLabel(u.unit, u.index, meet.startDate) : '未排单元';
      var gDone = 0, gTotal = 0;
      list.forEach(function (it) { gTotal += it.heats.length; gDone += it.heats.filter(heatDone).length; });
      html += '<div class="sg-group"><div class="sg-head"><span class="sg-name">' + esc(label) +
        '</span><span class="sg-prog">' + gDone + '/' + gTotal + '</span></div>';
      [['track', '径赛'], ['field', '田赛']].forEach(function (seg) {
        var segItems = list.filter(function (it) { return it.type === seg[0]; });
        if (!segItems.length) return;
        html += '<div class="live-type-h live-type-' + seg[0] + '"><i class="live-type-dot"></i>' + seg[1] + '</div>';
        segItems.forEach(function (it) {
          var done = it.heats.filter(heatDone).length;
          var waiting = !roundHasEntries(it.heats);
          var on = CUR_EV === it.eid && CUR_SUB === it.sgId && CUR_ROUND === it.ri;
          var cls = 'ev-item' + (on ? ' on' : '') + (it.heats.length && done === it.heats.length ? ' done' : '') + (waiting ? ' wait' : '');
          var meta = esc(it.roundKind) + ' · ' + (waiting ? '待录取' : (it.heats.length + '组' + (done === it.heats.length && it.heats.length ? ' ✓' : '')));
          var nm = ((sgMap[it.sgId] ? sgMap[it.sgId].name : '') + ' ' + it.name).trim();
          var pct = it.heats.length ? Math.round(done / it.heats.length * 100) : 0;
          html += '<button class="' + cls + '" data-ev="' + esc(it.eid) + '" data-sub="' + esc(it.sgId) + '" data-ri="' + it.ri + '">' +
            '<span class="ev-line"><span class="ev-name">' + esc(nm) + '</span></span>' +
            '<span class="ev-meta2">' + meta + '</span>' +
            '<span class="ev-bar"><i style="width:' + pct + '%"></i></span></button>';
        });
      });
      html += '</div>';
    });
    $('evList').innerHTML = html || '<div class="empty">' + (q ? '无匹配项目' : '本部门暂无项目数据') + '</div>';
  }

  function heatDone(h) {
    var entries = (h.relayEntries && h.relayEntries.length) ? h.relayEntries : (h.entries || []);
    return entries.length > 0 && entries.every(function (en) {
      var k = (h.id || '') + '|' + (en.id || en.athleteId || '');
      var s = SCORES.filter(function (x) { return rowKeyOf(x) === k && x.value !== '' && x.value != null; })[0];
      return !!s;
    });
  }

  function updateSteps() {
    var s1 = $('step1'), s2 = $('step2'), s3 = $('step3');
    if (!s1 || !s2 || !s3) return;
    // 第一步：选中项目即完成
    s1.className = 'step' + (CUR_EV ? ' done' : ' on');
    // 第二步：进入某个分组即完成
    s2.className = 'step' + (CUR_HEAT ? ' done' : (CUR_EV ? ' on' : ''));
    // 第三步：当前分组有录入即进行中
    var hasScore = false;
    if (CUR_HEAT) hasScore = SCORES.some(function (s) { return s.heatId === CUR_HEAT.id && s.value !== '' && s.value != null; });
    s3.className = 'step' + (hasScore ? ' on' : (CUR_HEAT ? '' : ''));
  }

  $('evList').onclick = function (e) {
    var b = e.target.closest('button[data-ev]'); if (!b) return;
    CUR_EV = b.getAttribute('data-ev');
    CUR_SUB = b.getAttribute('data-sub') || null;
    var rv = b.getAttribute('data-ri');
    CUR_ROUND = (rv == null || rv === '') ? null : parseInt(rv, 10);
    CUR_HEAT = null; renderEventList(); renderHeatTabs(); updateSteps();
  };

  function heatLabel(h, idx) {
    var ev = eventById(h.eventId);
    return '第' + (idx + 1) + '组' + (h.roundKind && h.roundKind !== '决赛' ? '·' + h.roundKind : '');
  }
  function heatsOfEvent() {
    var hs = (DATA.heats || []).filter(function (h) {
      if (h.eventId !== CUR_EV) return false;
      if (CUR_SUB && h.subGroupId !== CUR_SUB) return false;
      if (CUR_ROUND != null && (h.roundIndex == null ? 0 : h.roundIndex) !== CUR_ROUND) return false;
      return true;
    });
    hs.sort(function (a, b) { return (a.roundIndex || 0) - (b.roundIndex || 0) || (a.order || 0) - (b.order || 0); });
    return hs;
  }
  function renderHeatTabs() {
    if (!CUR_EV) { $('heatArea').innerHTML = '<div class="empty">从左侧选择项目开始录入</div>'; $('heatTitle').textContent = '请选择项目'; return; }
    var ev = eventById(CUR_EV);
    var sgName = CUR_SUB ? subGroupName(CUR_SUB) : '';
    var rounds = roundDefs(CUR_EV, CUR_SUB);
    var rdName = (CUR_ROUND != null && rounds[CUR_ROUND]) ? rounds[CUR_ROUND].kind : '';
    $('heatTitle').textContent = (sgName ? sgName + ' · ' : '') + (ev ? ev.name : '成绩录入') + (rdName ? ' · ' + rdName : '');
    var hs = heatsOfEvent();
    if (!hs.length || !roundHasEntries(hs)) {
      $('heatArea').innerHTML = '<div class="empty">' +
        (rdName ? '「' + esc(rdName) + '」名单尚未录取，暂时为空；待上一赛次录取后自动生成分组。' : '该项目暂无分组') + '</div>';
      return;
    }
    if (!CUR_HEAT || hs.filter(function (h) { return h.id === CUR_HEAT.id; }).length === 0) CUR_HEAT = hs[0];
    var tabs = hs.map(function (h, i) { return '<button class="heat-tab' + (h.id === CUR_HEAT.id ? ' on' : (heatDone(h) ? ' done' : '')) + '" data-hid="' + esc(h.id) + '">' + heatLabel(h, i) + '</button>'; }).join('');
    $('heatArea').innerHTML = '<div class="heat-tabs">' + tabs + '</div><div id="scoreTable"></div>';
    renderScoreTable();
  }
  $('heatArea').addEventListener('click', function (e) {
    var b = e.target.closest('.heat-tab'); if (!b) return;
    var h = heatsOfEvent().filter(function (x) { return x.id === b.getAttribute('data-hid'); })[0];
    if (h) { CUR_HEAT = h; renderHeatTabs(); updateSteps(); }
  });

  // ===== 成绩表 =====
  function renderScoreTable() {
    var h = CUR_HEAT; if (!h) return;
    var ev = eventById(h.eventId) || {};
    var relay = !!(h.relayEntries && h.relayEntries.length);
    var athletes = DATA.athletes || [], teams = DATA.teams || [];
    var athMap = {}, teamMap = {};
    athletes.forEach(function (a) { athMap[a.id] = a; }); teams.forEach(function (t) { teamMap[t.id] = t; });
    var rowsHtml = '';
    // 按道次从小到大（1→8）显示；无道次的（田赛/未排道）保持原顺序排在后面
    var entries = (relay ? h.relayEntries : (h.entries || [])).slice();
    entries.sort(function (a, b) {
      var la = Number(a.lane), lb = Number(b.lane);
      var oa = isFinite(la) && la > 0, ob = isFinite(lb) && lb > 0;
      if (oa && ob) return la - lb;
      if (oa) return -1;
      if (ob) return 1;
      return 0;
    });
    entries.forEach(function (en, idx) {
      var key = relay ? en.id : en.athleteId;
      var rowKey = (h.id || '') + '|' + (key || '');
      var sc = SCORES.filter(function (x) { return rowKeyOf(x) === rowKey; })[0] || {};
      var name = relay ? (teamMap[en.teamId] ? teamMap[en.teamId].name : '接力队') : (athMap[en.athleteId] ? athMap[en.athleteId].name : en.athleteId);
      var no = relay ? '' : (athMap[en.athleteId] ? athMap[en.athleteId].number : '');
      var lane = en.lane ? '道次 ' + en.lane : ('序 ' + (idx + 1));
      rowsHtml += '<tr><td class="muted">' + esc(lane) + '</td><td>' + esc(name) + '</td><td class="muted">' + esc(no) + '</td>' +
        '<td><input class="score-in" data-rk="' + esc(rowKey) + '" value="' + esc(sc.value || '') + '" placeholder="' + (ev.unit === 's' ? '如 12.34' : ev.unit === 'm' ? '如 5.60' : '成绩') + '" inputmode="decimal"></td>' +
        '<td><span class="rk' + (sc.isRecord ? ' rec' : '') + '">' + (sc.rank || '—') + '</span></td></tr>';
    });
    var html = '<div class="actbar"><button class="btn primary" id="btnConfirm">录入确认</button><span class="muted small" id="rowMsg">填完成绩后点确认，数据即上传云端</span></div>' +
      '<table><thead><tr><th>道次</th><th>姓名/队</th><th>号码</th><th>成绩</th><th>名次</th></tr></thead><tbody>' + rowsHtml + '</tbody></table>';
    $('scoreTable').innerHTML = html;
    $('btnConfirm').onclick = confirmHeat;
  }

  // 输入即时暂存 + 名次预览
  $('heatArea').addEventListener('input', function (e) {
    var t = e.target; if (!t.dataset || t.dataset.rk === undefined) return;
    setState('● 成绩已暂存，待录入确认');
    queuePut({ row_key: t.dataset.rk, payload: buildRow(t.dataset.rk, t.value.trim()), deleted: false });
    updateSteps();
  });
  // 连续快速录入：回车 / ↓ 跳到下一个成绩框并全选（可直接输入覆盖），↑ 回到上一个；
  // 最后一行按回车则聚焦「录入确认」，左右方向键保留浏览器原生光标移动。
  $('heatArea').addEventListener('keydown', function (e) {
    var t = e.target;
    if (!t.classList || !t.classList.contains('score-in')) return;
    var key = e.key;
    if (key !== 'Enter' && key !== 'ArrowDown' && key !== 'ArrowUp') return;
    var inputs = Array.prototype.slice.call($('heatArea').querySelectorAll('input.score-in'));
    var i = inputs.indexOf(t); if (i < 0) return;
    e.preventDefault();
    var next;
    if (key === 'ArrowUp') next = inputs[i - 1] || t;
    else next = inputs[i + 1] || (key === 'Enter' ? $('btnConfirm') : t);
    if (next && next.focus) { next.focus(); if (next.select) next.select(); }
  });
  function buildRow(rowKey, value) {
    var parts = rowKey.split('|'), heatId = parts[0], who = parts[1] || '';
    var h = (DATA.heats || []).filter(function (x) { return String(x.id) === heatId; })[0] || {};
    var isRelay = !!(h.relayEntries && h.relayEntries.length);
    var en = (isRelay ? (h.relayEntries || []) : (h.entries || [])).filter(function (x) { return String(x.id || x.athleteId) === who; })[0] || {};
    var athlete = isRelay ? null : who;
    var relayTeam = isRelay ? who : null;
    var at = (DATA.athletes || []).filter(function (a) { return a.id === athlete; })[0] || {};
    return {
      id: rowKey, heatId: heatId, eventId: h.eventId, subGroupId: h.subGroupId, roundKind: h.roundKind,
      athleteId: athlete, relayTeamId: relayTeam, teamId: isRelay ? en.teamId : (at.teamId || null),
      value: value, rank: null, isRecord: false
    };
  }
  function setState(s) { var el = $('saveState'); if (el) el.textContent = s; }

  // 录入确认：本地合并 → 立即尝试上传，失败留队列；调用 domain 计算名次/破纪录
  async function confirmHeat() {
    var h = CUR_HEAT; if (!h) return;
    var inputs = $('heatArea').querySelectorAll('input[data-rk]');
    inputs.forEach(function (inp) {
      var rk = inp.dataset.rk, v = inp.value.trim();
      if (v === '') queuePut({ row_key: rk, payload: buildRow(rk, ''), deleted: true });
      else { var row = buildRow(rk, v); upsertLocal(row); queuePut({ row_key: rk, payload: row, deleted: false }); }
    });
    // 用 domain.js 重算名次/破纪录（纯本地计算，不写纪录表，纪录表由公众页按 det 实时算）
    recomputeRanks(h);
    renderScoreTable(); renderEventList(); updateSteps();
    setState('已确认');
    var okUp = await syncQueue();
    toast(okUp ? '成绩已上传云端' : '网络不可用，已暂存本机，联网自动补传');
  }
  function upsertLocal(row) {
    var i = SCORES.findIndex(function (s) { return rowKeyOf(s) === row.row_key || rowKeyOf(s) === rowKeyOf(row); });
    if (i >= 0) SCORES[i] = row; else SCORES.push(row);
  }

  function recomputeRanks(h) {
    var ev = eventById(h.eventId) || {};
    var lower = /^(s|sec|秒|时间)$/.test(ev.unit || '') || ev.type === 'track';
    var list = SCORES.filter(function (s) { return s.heatId === h.id && s.value !== '' && s.value != null; });
    list.sort(function (a, b) { var x = parseFloat(a.value), y = parseFloat(b.value); if (isNaN(x)) return 1; if (isNaN(y)) return -1; return lower ? x - y : y - x; });
    var rank = 0, prev = null;
    list.forEach(function (s, i) {
      var v = parseFloat(s.value);
      if (v !== prev) { rank = i + 1; prev = v; }
      s.rank = rank; s.isRecord = false;
    });
  }

  // ===== 补传队列 =====
  async function syncQueue() {
    var q = loadQueue(); if (!q.length) { setNet(true); updateQueueInfo(); return true; }
    setNet('syncing');
    var fail = false;
    for (var i = 0; i < q.length; i++) {
      var item = q[i];
      try {
        if (item.deleted) {
          unwrap(await cloud.database.from('sm_scores').delete().eq('meet_key', MEET.meet_key).eq('row_key', item.row_key));
        } else {
          var row = item.payload;
          var exist = unwrap(await cloud.database.from('sm_scores').select('id').eq('meet_key', MEET.meet_key).eq('row_key', item.row_key)) || [];
          var rec = {
            meet_key: MEET.meet_key, row_key: item.row_key,
            dept_key: ME.deptId || null, event_id: row.eventId, sub_group_id: row.subGroupId,
            payload: row, updated_at: new Date().toISOString()
          };
          if (exist.length) unwrap(await cloud.database.from('sm_scores').update(rec).eq('id', exist[0].id));
          else unwrap(await cloud.database.from('sm_scores').insert(rec).select('*'));
        }
      } catch (e) { fail = true; break; }
    }
    if (!fail) { saveQueue([]); setNet(true); }
    else setNet(false);
    updateQueueInfo();
    return !fail;
  }
  function setNet(state) {
    var b = $('netBadge'); if (!b) return;
    if (state === true) { b.className = 'net-badge on'; b.textContent = '已联网'; }
    else if (state === false) { b.className = 'net-badge off'; b.textContent = '离线·暂存中'; }
    else { b.className = 'net-badge pending'; b.textContent = '同步中…'; }
  }
  $('btnSync').onclick = async function () {
    toast(await syncQueue() ? '同步完成' : '仍未联网，继续暂存');
  };

  // 编排端「成绩确认」后会把录取名单写回 sm_meets.data.heats；这里轮询感知，
  // 让裁判端无需手动刷新就能看到决赛分组从「待录取」变成有名单。
  async function refreshHeats(manual) {
    if (!MEET || !MEET.meet_key || !DATA) return;
    try {
      var rows = unwrap(await cloud.database.from('sm_meets').select('data').eq('meet_key', MEET.meet_key)) || [];
      var d = rows[0] && rows[0].data;
      if (!d || !Array.isArray(d.heats)) { if (manual) toast('云端暂无分组数据'); return; }
      var sig = JSON.stringify(d.heats);
      if (sig === lastHeatsSig) { if (manual) toast('名单已是最新'); return; }
      var first = lastHeatsSig === null;
      DATA.heats = d.heats;
      if (d.meet && d.meet.events) DATA.meet = d.meet;
      if (d.session) DATA.session = d.session;
      if (d.athletes && d.athletes.length) DATA.athletes = d.athletes;
      lastHeatsSig = sig;
      if (!first) {
        renderEventList(); renderHeatTabs(); updateSteps();
        if (manual) toast('决赛名单已从编排端更新');
      }
    } catch (e) {
      if (manual) toast('刷新名单失败：' + (e && e.message ? e.message : e));
    }
  }
  $('btnRefreshHeats').onclick = function () { refreshHeats(true); };
  function netListen() {
    window.addEventListener('online', function () { syncQueue(); refreshHeats(false); });
    window.addEventListener('offline', function () { setNet(false); });
    setInterval(function () {
      if (navigator.onLine && loadQueue().length) syncQueue();
      if (navigator.onLine && document.visibilityState !== 'hidden') refreshHeats(false);
    }, 15000);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') refreshHeats(false);
    });
    setNet(navigator.onLine !== false);
  }

  // ===== 启动 =====
  (async function () {
    var s = await getSession();
    if (s) {
      try { ME = await ensureProfile(s); if (ME.role === 'judge' && ME.deptId) { await enterApp(); return; } }
      catch (e) { /* 落登录页 */ }
    }
    $('loginMask').classList.remove('hide');
  })();
})();
