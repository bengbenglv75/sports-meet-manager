/* ============================================================
 * domain.test.js — 领域逻辑自检（零依赖，浏览器双击 tests.html 即跑）
 * 仅覆盖纯函数正确性；不依赖 UI / 存储。
 * ============================================================ */
(function () {
  'use strict';
  var D = window.Domain;
  var results = [];
  function ok(name, cond, detail) { results.push({ name: name, pass: !!cond, detail: detail || '' }); }
  function approx(a, b, eps) { return Math.abs(a - b) <= (eps == null ? 1e-6 : eps); }

  /* ---------- 样本数据 ---------- */
  function sampleMeet(extraEvents) {
    var events = [{
      id: 'e1', name: '100米', type: 'track', unit: 's', coefficient: 2, category: '',
      applicableSubGroupIds: ['sg1'], subGroupLimits: {},
      rounds: [{ kind: '预赛', qualifierCount: 2 }, { kind: '决赛' }], scoringRule: [9, 7, 6, 5]
    }];
    (extraEvents || []).forEach(function (e) { events.push(e); });
    return {
      name: '测试', location: 'X', startDate: '2026-01-01', endDate: '2026-01-01',
      groups: [{ id: 'g1', name: '男组', children: [{ id: 'sg1', name: '男子甲组', gender: '男', maxEventsPerAthlete: 2 }] }],
      events: events,
      venues: [], timeUnits: [{ id: 'u1', name: '第1天上午', date: '2026-01-01', startTime: '08:00', endTime: '12:00' }, { id: 'u2', name: '第1天下午', date: '2026-01-01', startTime: '14:00', endTime: '18:00' }],
      recordsBonus: { enabled: false, points: 5 },
      scorePlaces: 8, entryLimitPerEvent: 0, straightLanes: 8, curveLanes: 8
    };
  }
  function baseTeams() { return [{ id: 'tA', name: 'A队' }, { id: 'tB', name: 'B队' }]; }
  function baseAthletes() {
    return [
      { id: 'a1', teamId: 'tA', name: '张三', number: '101', subGroupId: 'sg1', registeredEventIds: ['e1'], notes: '' },
      { id: 'a2', teamId: 'tA', name: '李四', number: '102', subGroupId: 'sg1', registeredEventIds: ['e1'], notes: '' },
      { id: 'a3', teamId: 'tB', name: '王五', number: '201', subGroupId: 'sg1', registeredEventIds: ['e1'], notes: '' }
    ];
  }

  /* ---------- 1. valueToNumber ---------- */
  (function () {
    ok('valueToNumber 距离', approx(D.valueToNumber('12.34', 'm'), 12.34), D.valueToNumber('12.34', 'm'));
    ok('valueToNumber 时间(1:05.32→65.32s)', approx(D.valueToNumber('1:05.32', 's'), 65.32), D.valueToNumber('1:05.32', 's'));
    ok('valueToNumber 空→null', D.valueToNumber('', 'm') === null, '空');
    ok('valueToNumber 破折号→null', D.valueToNumber('-', 'm') === null, '-');
  })();

  /* ---------- 2. autoAssignNumbers ---------- */
  (function () {
    var a = baseAthletes();
    var g = D.autoAssignNumbers(a, baseTeams(), { scheme: 'globalSequence' });
    var nums = g.map(function (x) { return x.number; });
    ok('globalSequence 唯一', new Set(nums).size === nums.length && nums.length === 3, nums.join(','));

    var p = D.autoAssignNumbers(baseAthletes(), baseTeams(), { scheme: 'perTeamPrefix' });
    var map = {}; p.forEach(function (x) { map[x.id] = x.number; });
    ok('perTeamPrefix A队101/102', map.a1 === '101' && map.a2 === '102', map.a1 + ',' + map.a2);
    ok('perTeamPrefix B队201', map.a3 === '201', map.a3);

    // perTeamContinuous：按单位顺序，单位内连续且单位间连续（A队1~2，B队3）；覆盖旧号
    var c = D.autoAssignNumbers(baseAthletes(), baseTeams(), { scheme: 'perTeamContinuous', overwrite: true });
    var cmap = {}; c.forEach(function (x) { cmap[x.id] = x.number; });
    ok('perTeamContinuous A队1/2', cmap.a1 === '1' && cmap.a2 === '2', cmap.a1 + ',' + cmap.a2);
    ok('perTeamContinuous B队3（接在A队后连续）', cmap.a3 === '3', cmap.a3);
    // 不覆盖模式：保留报名表里已有的手动号码
    var c2 = D.autoAssignNumbers(baseAthletes(), baseTeams(), { scheme: 'perTeamContinuous', overwrite: false });
    var cmap2 = {}; c2.forEach(function (x) { cmap2[x.id] = x.number; });
    ok('perTeamContinuous 不覆盖时保留 101/102/201', cmap2.a1 === '101' && cmap2.a2 === '102' && cmap2.a3 === '201', cmap2.a1 + ',' + cmap2.a2 + ',' + cmap2.a3);
  })();

  /* ---------- 3. validateRegistrationLimits ---------- */
  (function () {
    var meet = sampleMeet();
    // 每人限报项: sg1 maxEventsPerAthlete=2，a1 报 3 项 → 报错
    var over = JSON.parse(JSON.stringify(baseAthletes()));
    over[0].registeredEventIds = ['e1', 'e1', 'e1']; // 同项目重复模拟多报
    var r1 = D.validateRegistrationLimits(meet, over);
    ok('每人限报项 触发', !r1.ok && r1.errors.length > 0, r1.errors.join(';'));

    // 每队每项目限报人数（§6.52 起的新口径）：e1 限 2 人时 tA 报 2、tB 报 1，
    // 不同代表队各自累计、互不相加，故均不超额（旧口径按子组统计 3 人则会报错）。
    var meet2 = sampleMeet();
    meet2.entryLimitPerEvent = 2;
    var r2 = D.validateRegistrationLimits(meet2, baseAthletes());
    ok('每队每项目限报 分队统计互不累计', r2.ok, r2.errors.join(';'));

    // 限额改为 1 时，tA 的 2 人超额 → 报错，且错误里带代表队名与项目名
    var meet3 = sampleMeet();
    meet3.entryLimitPerEvent = 1;
    var r2b = D.validateRegistrationLimits(meet3, baseAthletes(), [{ id: 'tA', name: '甲队' }, { id: 'tB', name: '乙队' }]);
    ok('每队每项目限报 超额触发', !r2b.ok && r2b.errors.some(function (e) { return e.indexOf('甲队') >= 0 && e.indexOf('100米') >= 0 && e.indexOf('限报') >= 0; }), r2b.errors.join(';'));

    // 正常不报
    var r3 = D.validateRegistrationLimits(meet, baseAthletes());
    ok('限报 正常通过', r3.ok, 'ok');
  })();

  /* ---------- 4. suggestHeatPlan ---------- */
  (function () {
    var meet = sampleMeet();
    var p = D.suggestHeatPlan(meet, meet.events[0], meet.groups[0].children[0], 25);
    ok('suggestHeatPlan 组数=ceil(25/8)=4', p.groups === 4, 'groups=' + p.groups);
    ok('suggestHeatPlan 赛次链长度=3', p.rounds.length === 3, p.rounds.join('→'));
    var small = D.suggestHeatPlan(meet, meet.events[0], meet.groups[0].children[0], 5);
    ok('suggestHeatPlan 小人数仅决赛', small.rounds.length === 1 && small.groups === 1, small.rounds.join(','));
  })();

  /* ---------- 4b. 直道/弯道数量 → 组数估算 ---------- */
  (function () {
    var meet = sampleMeet([
      { id: 'e2', name: '200米', type: 'track', unit: 's', coefficient: 1, category: '', applicableSubGroupIds: ['sg1'], subGroupLimits: {}, rounds: [{ kind: '决赛' }], scoringRule: [9, 7, 6, 5] },
      { id: 'e3', name: '跳远', type: 'field', unit: 'm', coefficient: 1, category: '', applicableSubGroupIds: ['sg1'], subGroupLimits: {}, rounds: [{ kind: '决赛' }], scoringRule: [9, 7, 6, 5] }
    ]);
    meet.straightLanes = 6; meet.curveLanes = 4; // 直道6道、弯道4道
    ok('lanesForEvent 100米用直道数量=6', D.lanesForEvent(meet, meet.events[0]) === 6, 'lanes=' + D.lanesForEvent(meet, meet.events[0]));
    ok('lanesForEvent 200米用弯道数量=4', D.lanesForEvent(meet, meet.events[1]) === 4, 'lanes=' + D.lanesForEvent(meet, meet.events[1]));
    ok('lanesForEvent 田赛无道次=null', D.lanesForEvent(meet, meet.events[2]) === null, 'lanes=' + D.lanesForEvent(meet, meet.events[2]));
    ok('suggestGroupCount 100米 25人÷6=5组', D.suggestGroupCount(meet, meet.events[0], 25) === 5, 'grp=' + D.suggestGroupCount(meet, meet.events[0], 25));
    ok('suggestGroupCount 200米 25人÷4=7组', D.suggestGroupCount(meet, meet.events[1], 25) === 7, 'grp=' + D.suggestGroupCount(meet, meet.events[1], 25));
    ok('suggestGroupCount 跳远 田赛统一1组', D.suggestGroupCount(meet, meet.events[2], 25) === 1, 'grp=' + D.suggestGroupCount(meet, meet.events[2], 25));
    var p100 = D.suggestHeatPlan(meet, meet.events[0], meet.groups[0].children[0], 25);
    ok('suggestHeatPlan 100米25人 组数=5', p100.groups === 5, 'groups=' + p100.groups);
    // 缺省道次
    var meet2 = sampleMeet();
    ok('lanesForEvent 缺省直道=8', D.lanesForEvent(meet2, meet2.events[0]) === 8, 'lanes=' + D.lanesForEvent(meet2, meet2.events[0]));
  })();

  /* ---------- 5. computeScores 系数 ---------- */
  (function () {
    var st = {
      meet: sampleMeet(), teams: baseTeams(), athletes: baseAthletes(), records: [], timing: { type: 'none' },
      heats: [{ id: 'h1', eventId: 'e1', subGroupId: 'sg1', roundIndex: 1, roundKind: '决赛', timeUnitId: 'u1', entries: [{ athleteId: 'a1', lane: 1, status: '未检录' }, { athleteId: 'a2', lane: 2, status: '未检录' }, { athleteId: 'a3', lane: 3, status: '未检录' }], status: 'pending' }],
      scores: [
        { id: 's1', athleteId: 'a1', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '12.00', rank: null, isRecord: false },
        { id: 's2', athleteId: 'a2', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '12.50', rank: null, isRecord: false },
        { id: 's3', athleteId: 'a3', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '13.00', rank: null, isRecord: false }
      ]
    };
    var list = D.computeScores(st, {});
    var a = list.filter(function (t) { return t.teamName === 'A队'; })[0];
    var b = list.filter(function (t) { return t.teamName === 'B队'; })[0];
    ok('computeScores 系数: A队=32 (9*2+7*2)', a && a.points === 32, a ? a.points : 'null');
    ok('computeScores 系数: B队=12 (6*2)', b && b.points === 12, b ? b.points : 'null');
  })();

  /* ---------- 6. computeScores 排除弃权/取消 ---------- */
  (function () {
    var st = {
      meet: sampleMeet(), teams: baseTeams(), athletes: baseAthletes(), records: [], timing: { type: 'none' },
      heats: [{ id: 'h1', eventId: 'e1', subGroupId: 'sg1', roundIndex: 1, roundKind: '决赛', timeUnitId: 'u1', entries: [{ athleteId: 'a1', lane: 1, status: '弃权' }, { athleteId: 'a2', lane: 2, status: '未检录' }, { athleteId: 'a3', lane: 3, status: '未检录' }], status: 'pending' }],
      scores: [
        { id: 's1', athleteId: 'a1', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '11.00', rank: null, isRecord: false },
        { id: 's2', athleteId: 'a2', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '12.50', rank: null, isRecord: false },
        { id: 's3', athleteId: 'a3', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '13.00', rank: null, isRecord: false }
      ]
    };
    var list = D.computeScores(st, {});
    var a = list.filter(function (t) { return t.teamName === 'A队'; })[0];
    // 张三弃权(11.00 最好成绩)应被排除 → A队只李四 12.50 名次1 = 9*2=18
    ok('弃权运动员成绩被排除: A队=18', a && a.points === 18, a ? a.points : 'null');
  })();

  /* ---------- 7. qualifyNextRound 录取覆盖 ---------- */
  (function () {
    var meet = sampleMeet();
    var heatsP = [{ id: 'hp', eventId: 'e1', subGroupId: 'sg1', roundIndex: 0, roundKind: '预赛', timeUnitId: 'u1', entries: [{ athleteId: 'a1', lane: 1, status: '未检录' }, { athleteId: 'a2', lane: 2, status: '未检录' }, { athleteId: 'a3', lane: 3, status: '未检录' }], status: 'pending' }];
    var scoresP = [
      { id: 'sp1', athleteId: 'a1', eventId: 'e1', subGroupId: 'sg1', roundKind: '预赛', heatId: 'hp', value: '12.00', rank: null, isRecord: false },
      { id: 'sp2', athleteId: 'a2', eventId: 'e1', subGroupId: 'sg1', roundKind: '预赛', heatId: 'hp', value: '12.50', rank: null, isRecord: false },
      { id: 'sp3', athleteId: 'a3', eventId: 'e1', subGroupId: 'sg1', roundKind: '预赛', heatId: 'hp', value: '13.00', rank: null, isRecord: false }
    ];
    var res = D.qualifyNextRound(meet, baseAthletes(), heatsP, scoresP);
    ok('qualifyNextRound 生成1个晋级分组', res.length === 1, 'res=' + res.length);
    ok('qualifyNextRound 录取2人(晋级组1组内2人)', res.length === 1 && res[0].promoted === 2 && res[0].newHeats.length === 1, res.length ? ('promoted=' + res[0].promoted + ',heats=' + res[0].newHeats.length) : '0');
  })();

  /* ---------- 8. detectRecords 破纪录闭环 ---------- */
  (function () {
    var st = {
      meet: sampleMeet(), teams: baseTeams(), athletes: baseAthletes(), timing: { type: 'none' },
      heats: [{ id: 'h1', eventId: 'e1', subGroupId: 'sg1', roundIndex: 1, roundKind: '决赛', timeUnitId: 'u1', entries: [{ athleteId: 'a1', lane: 1, status: '未检录' }, { athleteId: 'a2', lane: 2, status: '未检录' }, { athleteId: 'a3', lane: 3, status: '未检录' }], status: 'pending' }],
      scores: [
        { id: 's1', athleteId: 'a1', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '12.00', rank: null, isRecord: false },
        { id: 's2', athleteId: 'a2', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '12.50', rank: null, isRecord: false },
        { id: 's3', athleteId: 'a3', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '13.00', rank: null, isRecord: false }
      ],
      // §6.124：往届纪录的届次须与当前运动会名称一致才参与判定（不同名称各自独立）
      records: [{ id: 'rc0', eventId: 'e1', subGroupId: 'sg1', value: '12.80', holder: '旧人', teamId: null, meetName: '测试', year: '2020', isCurrent: false }]
    };
    var det = D.detectRecords(st);
    ok('detectRecords 检测到破纪录(凡破导入纪录者均计)', det.brokenList.length === 2, 'broken=' + det.brokenList.length);
    ok('detectRecords 更新本届纪录', det.records.some(function (r) { return r.isCurrent && r.value === '12.00'; }), 'updated');
  })();

  /* ---------- 8b. §6.124 纪录按运动会名称各自独立 ---------- */
  (function () {
    ok('recordForMeet 同名归属', D.recordForMeet({ meetName: '校运会' }, '校运会') === true, '');
    ok('recordForMeet 异名排除', D.recordForMeet({ meetName: '趣味运动会' }, '校运会') === false, '');
    ok('recordForMeet 旧数据无名称兜底归当前', D.recordForMeet({ value: '12.8' }, '校运会') === true, '');

    var mA = sampleMeet(); mA.name = '校运会';
    var h = { id: 'h1', eventId: 'e1', subGroupId: 'sg1', roundIndex: 1, roundKind: '决赛', timeUnitId: 'u1', entries: [{ athleteId: 'a1', lane: 1, status: '未检录' }], status: 'pending' };
    var sc = [{ id: 's1', athleteId: 'a1', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '12.60', rank: null, isRecord: false }];
    var recs = [
      { id: 'rA', eventId: 'e1', subGroupId: 'sg1', value: '12.80', holder: '旧A', meetName: '校运会', year: '2025', isCurrent: false },
      { id: 'rB', eventId: 'e1', subGroupId: 'sg1', value: '11.50', holder: '旧B', meetName: '趣味运动会', year: '2025', isCurrent: false }
    ];
    var st = { meet: mA, teams: baseTeams(), athletes: baseAthletes(), timing: { type: 'none' }, heats: [h], scores: sc, records: recs };
    var det = D.detectRecords(st);
    ok('detectRecords 只按本名称往届纪录判定', det.brokenList.length === 1, 'broken=' + det.brokenList.length);
    var cur = det.records.filter(function (r) { return r.isCurrent && r.eventId === 'e1'; });
    ok('detectRecords 新纪录标注本名称', cur.length === 1 && cur[0].meetName === '校运会', JSON.stringify(cur));
    ok('detectRecords 保留其它名称纪录', det.records.some(function (r) { return r.id === 'rB' && r.value === '11.50'; }), '');

    var mB = sampleMeet(); mB.name = '趣味运动会';
    var scB = JSON.parse(JSON.stringify(sc)); scB[0].value = '12.00';
    var stB = { meet: mB, teams: baseTeams(), athletes: baseAthletes(), timing: { type: 'none' }, heats: [h], scores: scB, records: JSON.parse(JSON.stringify(recs)) };
    var detB = D.detectRecords(stB);
    ok('detectRecords 异名称基线独立(12.00 未破 11.50)', detB.brokenList.length === 0, 'broken=' + detB.brokenList.length);
    var scB2 = JSON.parse(JSON.stringify(sc)); scB2[0].value = '11.40';
    var stB2 = { meet: mB, teams: baseTeams(), athletes: baseAthletes(), timing: { type: 'none' }, heats: [h], scores: scB2, records: JSON.parse(JSON.stringify(recs)) };
    var detB2 = D.detectRecords(stB2);
    var curB = detB2.records.filter(function (r) { return r.isCurrent && r.eventId === 'e1'; });
    ok('detectRecords 异名称破纪录后新纪录标趣味运动会', detB2.brokenList.length === 1 && curB.length === 1 && curB[0].meetName === '趣味运动会', JSON.stringify(curB));

    var q = D.queryRecords(st);
    ok('queryRecords 仅本名称纪录', q.length === 1 && q[0].meetName === '校运会', JSON.stringify(q.map(function (x) { return x.meetName; })));
    var ex = D.buildRecordsExportRows(st);
    ok('buildRecordsExportRows 仅本名称', ex.length === 1 && ex[0]['届次'] === '校运会', JSON.stringify(ex));

    var mC = sampleMeet(); mC.name = '校运会'; mC.recordsBonus = { enabled: true, points: 7 };
    var stBonus = { meet: mC, teams: baseTeams(), athletes: baseAthletes(), heats: [], scores: [], records: [
      { id: 'cA', eventId: 'e1', subGroupId: 'sg1', value: '12.00', holder: '本A', teamId: 'tA', meetName: '校运会', year: '2026', isCurrent: true },
      { id: 'cB', eventId: 'e1', subGroupId: 'sg1', value: '11.00', holder: '本B', teamId: 'tB', meetName: '趣味运动会', year: '2026', isCurrent: true }
    ] };
    var scs = D.computeScores(stBonus);
    var ptsA = scs.filter(function (x) { return x.teamId === 'tA'; })[0];
    var ptsB = scs.filter(function (x) { return x.teamId === 'tB'; })[0];
    ok('computeScores 破纪录加分只算本名称', ptsA && ptsA.recordBonus === 7 && ptsB && ptsB.recordBonus === 0, JSON.stringify(scs.map(function (x) { return [x.teamId, x.recordBonus]; })));
  })();

  /* ---------- 8d. §6.127 团体项目(接力/团建)破纪录保持者以代表队为单位（云端同步） ---------- */
  (function () {
    function teamState(ev, relayScores, histVal) {
      var m = sampleMeet(); m.name = '校运会'; m.events.push(ev); m.recordsBonus = { enabled: true, points: 5 };
      var relEntries = [{ id: 'rt1', teamId: 'tA', runners: [] }, { id: 'rt2', teamId: 'tB', runners: [] }];
      var h = { id: 'rh', eventId: ev.id, subGroupId: 'sg1', roundIndex: 1, roundKind: '决赛', timeUnitId: 'u1', order: 1, entries: [], relayEntries: relEntries, status: 'pending' };
      var recs = [{ id: 'r0', eventId: ev.id, subGroupId: 'sg1', value: histVal, holder: '高一2班', teamId: null, meetName: '校运会', year: '2025', isCurrent: false }];
      return { meet: m, teams: [{ id: 'tA', name: '高一1班' }, { id: 'tB', name: '高一2班' }], athletes: [], timing: { type: 'none' }, heats: [h], scores: relayScores, records: recs };
    }
    var relayEv = { id: 'e3', name: '4x100接力', type: 'track', unit: 's', category: '接力', applicableSubGroupIds: ['sg1'], rounds: [{ kind: '决赛' }] };
    var relayScores = [
      { id: 'rs1', relayTeamId: 'rt1', teamId: 'tA', eventId: 'e3', subGroupId: 'sg1', roundKind: '决赛', heatId: 'rh', value: '50.00', isRecord: false },
      { id: 'rs2', relayTeamId: 'rt2', teamId: 'tB', eventId: 'e3', subGroupId: 'sg1', roundKind: '决赛', heatId: 'rh', value: '55.00', isRecord: false }
    ];
    var d1 = D.detectRecords(teamState(relayEv, relayScores, '52.00'));
    var cur1 = d1.records.filter(function (r) { return r.isCurrent && r.eventId === 'e3'; })[0];
    ok('接力破纪录检测触发', d1.brokenList.length === 1, 'broken=' + d1.brokenList.length);
    ok('接力新纪录保持者=代表队名', cur1 && cur1.holder === '高一1班', cur1 ? cur1.holder : 'null');
    ok('接力新纪录teamId=代表队', cur1 && cur1.teamId === 'tA', cur1 ? cur1.teamId : 'null');
    ok('接力破纪录提示保持者=代表队名', d1.brokenList[0] && d1.brokenList[0].holder === '高一1班', d1.brokenList[0] ? d1.brokenList[0].holder : 'null');
    ok('接力破纪录加分仍归该队', d1.bonuses.length === 1 && d1.bonuses[0].teamId === 'tA' && d1.bonuses[0].points === 5, JSON.stringify(d1.bonuses));

    var tbEv = { id: 'e5', name: '集体跳绳', type: 'field', unit: '次', teamKind: 'team', groupIds: ['g1'], applicableSubGroupIds: ['sg1'], rounds: [{ kind: '决赛' }] };
    var tbScores = [
      { id: 'ts1', relayTeamId: 'rt1', teamId: 'tA', eventId: 'e5', subGroupId: 'sg1', roundKind: '决赛', heatId: 'rh', value: '120', isRecord: false },
      { id: 'ts2', relayTeamId: 'rt2', teamId: 'tB', eventId: 'e5', subGroupId: 'sg1', roundKind: '决赛', heatId: 'rh', value: '100', isRecord: false }
    ];
    var d2 = D.detectRecords(teamState(tbEv, tbScores, '110'));
    var cur2 = d2.records.filter(function (r) { return r.isCurrent && r.eventId === 'e5'; })[0];
    ok('团建(field)破纪录检测触发', d2.brokenList.length === 1, 'broken=' + d2.brokenList.length);
    ok('团建新纪录保持者=代表队名', cur2 && cur2.holder === '高一1班', cur2 ? cur2.holder : 'null');
    ok('团建新纪录teamId=代表队', cur2 && cur2.teamId === 'tA', cur2 ? cur2.teamId : 'null');

    // 个人项目回归：保持者仍记运动员姓名
    var pm = sampleMeet(); pm.name = '校运会';
    var ph = { id: 'h1', eventId: 'e1', subGroupId: 'sg1', roundIndex: 1, roundKind: '决赛', timeUnitId: 'u1', entries: [{ athleteId: 'a1', lane: 1 }], status: 'pending' };
    var pst = { meet: pm, teams: baseTeams(), athletes: baseAthletes(), timing: { type: 'none' }, heats: [ph],
      scores: [{ id: 'ps1', athleteId: 'a1', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '12.00', isRecord: false }],
      records: [{ id: 'r0', eventId: 'e1', subGroupId: 'sg1', value: '13.00', holder: '旧人', teamId: null, meetName: '校运会', year: '2025', isCurrent: false }] };
    var d3 = D.detectRecords(pst);
    var cur3 = d3.records.filter(function (r) { return r.isCurrent && r.eventId === 'e1'; })[0];
    ok('个人项目保持者仍=运动员姓名(回归)', cur3 && cur3.holder === '张三', cur3 ? cur3.holder : 'null');
  })();

  /* ---------- 8e. §6.128 团建往届纪录以大组为单位（虚拟子组键=大组 id，云端同步） ---------- */
  (function () {
    function tbState(histSgId) {
      var m = sampleMeet(); m.name = '校运会';
      var tbEv = { id: 'etb', name: '拔河', type: 'field', unit: '次', teamKind: 'team', groupIds: ['g1'], category: '接力', rounds: [{ kind: '决赛' }] };
      m.groups = [{ id: 'g1', name: '高一', children: [{ id: 'sg_m', name: '高一男子' }, { id: 'sg_f', name: '高一女子' }] }];
      m.events = [tbEv]; m.recordsBonus = { enabled: true, points: 5 };
      var h = { id: 'htb', eventId: 'etb', subGroupId: 'g1', roundIndex: 1, roundKind: '决赛', timeUnitId: 'u1', order: 1, entries: [], relayEntries: [{ id: 'rt1', teamId: 'tA' }, { id: 'rt2', teamId: 'tB' }], status: 'pending' };
      var scores = [
        { id: 's1', relayTeamId: 'rt1', teamId: 'tA', eventId: 'etb', subGroupId: 'g1', roundKind: '决赛', heatId: 'htb', value: '10' },
        { id: 's2', relayTeamId: 'rt2', teamId: 'tB', eventId: 'etb', subGroupId: 'g1', roundKind: '决赛', heatId: 'htb', value: '8' }
      ];
      var recs = [{ id: 'r0', eventId: 'etb', subGroupId: histSgId, value: '9', holder: '高一2班', teamId: null, meetName: '校运会', year: '2025', isCurrent: false }];
      return { meet: m, teams: [{ id: 'tA', name: '高一1班' }, { id: 'tB', name: '高一2班' }], athletes: [], timing: { type: 'none' }, heats: [h], scores: scores, records: recs };
    }
    // 反面：往届纪录存子组 id（旧录入端的错误口径）→ 与团建成绩的大组键匹配不上
    var bad = tbState('sg_m');
    ok('团建往届纪录用子组id时匹配不上(缺陷证据)', D.detectRecords(bad).brokenList.length === 0, '');
    // 正面：往届纪录存大组 id（本次口径）→ 破纪录正常触发
    var good = tbState('g1');
    ok('团建往届纪录用大组id可破纪录', D.detectRecords(good).brokenList.length === 1, '');
    ok('团建大组纪录查询显示大组名', D.queryRecords(good, {})[0].subGroupName === '高一', D.queryRecords(good, {})[0].subGroupName);
    ok('团建大组纪录导出显示大组名', D.buildRecordsExportRows(good)[0]['子组'] === '高一', D.buildRecordsExportRows(good)[0]['子组']);
    ok('团建大组纪录可按大组筛选', D.queryRecords(good, { subGroupId: 'g1' }).length === 1, '');
    ok('团建大组纪录不被子组筛选命中', D.queryRecords(good, { subGroupId: 'sg_m' }).length === 0, '');
    ok('rows 带 subGroupId 字段供筛选', D.queryRecords(good, {})[0].subGroupId === 'g1', '');
    ok('unitNameOf 大组id解析为大组名', D.unitNameOf(good.meet, 'g1') === '高一', '');
    ok('unitNameOf 子组id仍解析为子组名', D.unitNameOf(good.meet, 'sg_m') === '高一男子', '');
  })();

  /* ---------- 9. buildConflictMatrix 兼项撞场 ---------- */
  (function () {
    var e2 = { id: 'e2', name: '200米', type: 'track', unit: 's', coefficient: 1, applicableSubGroupIds: ['sg1'], subGroupLimits: {}, rounds: [{ kind: '决赛' }], scoringRule: [9, 7, 6, 5] };
    var meet = sampleMeet([e2]);
    var athletes = baseAthletes();
    athletes[0].registeredEventIds = ['e1', 'e2']; // 张三兼两项，均排同一单元
    var session = { assignments: [{ eventId: 'e1', timeUnitId: 'u1', order: 0 }, { eventId: 'e2', timeUnitId: 'u1', order: 1 }] };
    var st = { meet: meet, teams: baseTeams(), athletes: athletes, session: session, heats: [], scores: [], records: [], timing: { type: 'none' } };
    var mtx = D.buildConflictMatrix(st);
    ok('buildConflictMatrix 张三为兼项', mtx.multiCount >= 1, 'multi=' + mtx.multiCount);
    ok('buildConflictMatrix 检测到撞场', mtx.conflictCount === 1, 'conflict=' + mtx.conflictCount);
    var za = mtx.athletes.filter(function (x) { return x.name === '张三'; })[0];
    ok('buildConflictMatrix 张三单元含两项', za && mtx.cells[za.id] && mtx.cells[za.id].e1 && mtx.cells[za.id].e1.conflict, 'cell conflict');
  })();

  /* ---------- 10. computeTeamScores 分类别 / 男女分计 ---------- */
  (function () {
    var meet = sampleMeet();
    meet.groups[0].children.push({ id: 'sg2', name: '女子甲组', gender: '女', maxEventsPerAthlete: 2 });
    meet.events[0].applicableSubGroupIds = ['sg1', 'sg2'];
    var teams = [{ id: 'tA', name: 'A队' }, { id: 'tB', name: 'B队' }];
    var athletes = [
      { id: 'a1', teamId: 'tA', name: '张三', number: '101', subGroupId: 'sg1', registeredEventIds: ['e1'], notes: '' },
      { id: 'a2', teamId: 'tA', name: '李四', number: '102', subGroupId: 'sg1', registeredEventIds: ['e1'], notes: '' },
      { id: 'a3', teamId: 'tB', name: '王五', number: '201', subGroupId: 'sg1', registeredEventIds: ['e1'], notes: '' },
      { id: 'a4', teamId: 'tA', name: '小红', number: '103', subGroupId: 'sg2', registeredEventIds: ['e1'], notes: '' },
      { id: 'a5', teamId: 'tB', name: '小兰', number: '202', subGroupId: 'sg2', registeredEventIds: ['e1'], notes: '' }
    ];
    var heats = [
      { id: 'h1', eventId: 'e1', subGroupId: 'sg1', roundIndex: 1, roundKind: '决赛', timeUnitId: 'u1', entries: [{ athleteId: 'a1', lane: 1 }, { athleteId: 'a2', lane: 2 }, { athleteId: 'a3', lane: 3 }], status: 'pending' },
      { id: 'h2', eventId: 'e1', subGroupId: 'sg2', roundIndex: 1, roundKind: '决赛', timeUnitId: 'u1', entries: [{ athleteId: 'a4', lane: 1 }, { athleteId: 'a5', lane: 2 }], status: 'pending' }
    ];
    var scores = [
      { id: 's1', athleteId: 'a1', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '12.00', isRecord: false },
      { id: 's2', athleteId: 'a2', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '12.50', isRecord: false },
      { id: 's3', athleteId: 'a3', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '13.00', isRecord: false },
      { id: 's4', athleteId: 'a4', eventId: 'e1', subGroupId: 'sg2', roundKind: '决赛', heatId: 'h2', value: '12.00', isRecord: false },
      { id: 's5', athleteId: 'a5', eventId: 'e1', subGroupId: 'sg2', roundKind: '决赛', heatId: 'h2', value: '13.00', isRecord: false }
    ];
    // 合并榜（一个类别）
    var m1 = JSON.parse(JSON.stringify(meet)); m1.teamScore = { enabled: true, mode: 'combined', categories: [{ id: 'c1', name: '甲组团体', subGroupIds: ['sg1', 'sg2'] }] };
    var st1 = { meet: m1, teams: teams, athletes: athletes, heats: heats, scores: scores, records: [], penalties: [] };
    var boards1 = D.computeTeamScores(st1);
    ok('computeTeamScores 合并: 1个类别榜', boards1.length === 1, 'len=' + boards1.length);
    var a1 = boards1[0].rows.filter(function (t) { return t.teamName === 'A队'; })[0];
    // A队: sg1 (9+7)*2=32 + sg2 9*2=18 = 50
    ok('computeTeamScores 合并: A队=50', a1 && a1.points === 50, a1 ? a1.points : 'null');

    // 男女分计（拆为两张榜）
    var m2 = JSON.parse(JSON.stringify(meet)); m2.teamScore = { enabled: true, mode: 'split', categories: [{ id: 'c1', name: '甲组团体', subGroupIds: ['sg1', 'sg2'] }] };
    var st2 = { meet: m2, teams: teams, athletes: athletes, heats: heats, scores: scores, records: [], penalties: [] };
    var boards2 = D.computeTeamScores(st2);
    ok('computeTeamScores 分计: 2张榜(男/女)', boards2.length === 2, 'len=' + boards2.length);
    var male = boards2.filter(function (b) { return b.category.indexOf('男子') >= 0; })[0];
    var female = boards2.filter(function (b) { return b.category.indexOf('女子') >= 0; })[0];
    var mA = male.rows.filter(function (t) { return t.teamName === 'A队'; })[0];
    var fB = female.rows.filter(function (t) { return t.teamName === 'B队'; })[0];
    ok('computeTeamScores 分计: 男子A队=32', mA && mA.points === 32, mA ? mA.points : 'null');
    ok('computeTeamScores 分计: 女子B队=14', fB && fB.points === 14, fB ? fB.points : 'null');
  })();

  /* ---------- 11. computeMedals 奖牌榜 ---------- */
  (function () {
    var meet = sampleMeet();
    meet.groups[0].children.push({ id: 'sg2', name: '女子甲组', gender: '女', maxEventsPerAthlete: 2 });
    meet.events[0].applicableSubGroupIds = ['sg1', 'sg2'];
    var teams = [{ id: 'tA', name: 'A队' }, { id: 'tB', name: 'B队' }];
    var athletes = [
      { id: 'a1', teamId: 'tA', name: '张三', number: '101', subGroupId: 'sg1', registeredEventIds: ['e1'], notes: '' },
      { id: 'a2', teamId: 'tA', name: '李四', number: '102', subGroupId: 'sg1', registeredEventIds: ['e1'], notes: '' },
      { id: 'a3', teamId: 'tB', name: '王五', number: '201', subGroupId: 'sg1', registeredEventIds: ['e1'], notes: '' },
      { id: 'a4', teamId: 'tA', name: '小红', number: '103', subGroupId: 'sg2', registeredEventIds: ['e1'], notes: '' },
      { id: 'a5', teamId: 'tB', name: '小兰', number: '202', subGroupId: 'sg2', registeredEventIds: ['e1'], notes: '' }
    ];
    var heats = [
      { id: 'h1', eventId: 'e1', subGroupId: 'sg1', roundIndex: 1, roundKind: '决赛', timeUnitId: 'u1', entries: [{ athleteId: 'a1', lane: 1 }, { athleteId: 'a2', lane: 2 }, { athleteId: 'a3', lane: 3 }], status: 'pending' },
      { id: 'h2', eventId: 'e1', subGroupId: 'sg2', roundIndex: 1, roundKind: '决赛', timeUnitId: 'u1', entries: [{ athleteId: 'a4', lane: 1 }, { athleteId: 'a5', lane: 2 }], status: 'pending' }
    ];
    var scores = [
      { id: 's1', athleteId: 'a1', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '12.00', isRecord: false },
      { id: 's2', athleteId: 'a2', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '12.50', isRecord: false },
      { id: 's3', athleteId: 'a3', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '13.00', isRecord: false },
      { id: 's4', athleteId: 'a4', eventId: 'e1', subGroupId: 'sg2', roundKind: '决赛', heatId: 'h2', value: '12.00', isRecord: false },
      { id: 's5', athleteId: 'a5', eventId: 'e1', subGroupId: 'sg2', roundKind: '决赛', heatId: 'h2', value: '13.00', isRecord: false }
    ];
    meet.teamScore = { enabled: true, mode: 'combined', categories: [{ id: 'c1', name: '甲组团体', subGroupIds: ['sg1', 'sg2'] }] };
    var st = { meet: meet, teams: teams, athletes: athletes, heats: heats, scores: scores, records: [], penalties: [] };
    var medals = D.computeMedals(st);
    ok('computeMedals 1个类别', medals.length === 1, 'len=' + medals.length);
    var a = medals[0].rows.filter(function (t) { return t.teamName === 'A队'; })[0];
    // A队: 张三金牌(sg1) + 李四银牌(sg1) + 小红金牌(sg2) = 金2 银1
    ok('computeMedals A队金牌=2', a && a.gold === 2, a ? a.gold : 'null');
    ok('computeMedals A队银牌=1', a && a.silver === 1, a ? a.silver : 'null');
  })();

  /* ---------- 12. 违规扣分接入 computeScores ---------- */
  (function () {
    var st = {
      meet: sampleMeet(), teams: baseTeams(), athletes: baseAthletes(), records: [], timing: { type: 'none' }, penalties: [],
      heats: [{ id: 'h1', eventId: 'e1', subGroupId: 'sg1', roundIndex: 1, roundKind: '决赛', timeUnitId: 'u1', entries: [{ athleteId: 'a1', lane: 1 }, { athleteId: 'a2', lane: 2 }, { athleteId: 'a3', lane: 3 }], status: 'pending' }],
      scores: [
        { id: 's1', athleteId: 'a1', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '12.00', isRecord: false },
        { id: 's2', athleteId: 'a2', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '12.50', isRecord: false },
        { id: 's3', athleteId: 'a3', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', heatId: 'h1', value: '13.00', isRecord: false }
      ]
    };
    var before = D.computeScores(st, {}).filter(function (t) { return t.teamName === 'A队'; })[0].points; // 32
    st.penalties = [{ id: 'p1', teamId: 'tA', points: 10, reason: '抢跑' }];
    var after = D.computeScores(st, {}).filter(function (t) { return t.teamName === 'A队'; })[0];
    ok('违规扣分前 A队=32', before === 32, 'before=' + before);
    ok('违规扣分后 A队=22', after.points === 22, 'after=' + after.points);
    ok('违规扣分记录 penalty 字段', after.penalty === 10, 'penalty=' + after.penalty);
  })();

  /* ---------- 13. 接力：分组/计分/晋级 ---------- */
  (function () {
    var relayMeet = sampleMeet();
    relayMeet.events.push({ id: 'e3', name: '4x100接力', type: 'track', unit: 's', coefficient: 1, category: '接力', applicableSubGroupIds: ['sg1'], subGroupLimits: {}, rounds: [{ kind: '预赛', qualifierCount: 2 }, { kind: '决赛' }], scoringRule: [9, 7, 6, 5] });
    relayMeet.relays = { e3: { sg1: [{ id: 'rt1', teamId: 'tA', runners: ['a1', 'a2', 'a3', 'a4'] }, { id: 'rt2', teamId: 'tB', runners: ['a5', 'a6', 'a7', 'a8'] }] } };
    var teams = [{ id: 'tA', name: 'A队' }, { id: 'tB', name: 'B队' }];
    var relayHeats = [{ id: 'rh', eventId: 'e3', subGroupId: 'sg1', roundIndex: 1, roundKind: '决赛', timeUnitId: 'u1', entries: [], relayEntries: [{ id: 'rt1', teamId: 'tA', runners: ['a1', 'a2', 'a3', 'a4'] }, { id: 'rt2', teamId: 'tB', runners: ['a5', 'a6', 'a7', 'a8'] }], status: 'pending' }];
    var relayScores = [
      { id: 'rs1', relayTeamId: 'rt1', teamId: 'tA', eventId: 'e3', subGroupId: 'sg1', roundKind: '决赛', heatId: 'rh', value: '50.00', isRecord: false },
      { id: 'rs2', relayTeamId: 'rt2', teamId: 'tB', eventId: 'e3', subGroupId: 'sg1', roundKind: '决赛', heatId: 'rh', value: '52.00', isRecord: false }
    ];
    var st = { meet: relayMeet, teams: teams, athletes: [], records: [], timing: {}, heats: relayHeats, scores: relayScores, penalties: [] };
    var list = D.computeScores(st, {});
    var a = list.filter(function (t) { return t.teamName === 'A队'; })[0];
    var b = list.filter(function (t) { return t.teamName === 'B队'; })[0];
    ok('接力计分 A队=9', a && a.points === 9, a ? a.points : 'null');
    ok('接力计分 B队=7', b && b.points === 7, b ? b.points : 'null');

    // 接力晋级：预赛取前2名接力队
    var relayHeatsP = [{ id: 'rhp', eventId: 'e3', subGroupId: 'sg1', roundIndex: 0, roundKind: '预赛', timeUnitId: 'u1', entries: [], relayEntries: [{ id: 'rt1', teamId: 'tA', runners: ['a1', 'a2', 'a3', 'a4'] }, { id: 'rt2', teamId: 'tB', runners: ['a5', 'a6', 'a7', 'a8'] }, { id: 'rt3', teamId: 'tC', runners: ['c1', 'c2', 'c3', 'c4'] }], status: 'pending' }];
    var relayScoresP = [
      { id: 'rsp1', relayTeamId: 'rt1', teamId: 'tA', eventId: 'e3', subGroupId: 'sg1', roundKind: '预赛', heatId: 'rhp', value: '50.00', isRecord: false },
      { id: 'rsp2', relayTeamId: 'rt2', teamId: 'tB', eventId: 'e3', subGroupId: 'sg1', roundKind: '预赛', heatId: 'rhp', value: '52.00', isRecord: false },
      { id: 'rsp3', relayTeamId: 'rt3', teamId: 'tC', eventId: 'e3', subGroupId: 'sg1', roundKind: '预赛', heatId: 'rhp', value: '55.00', isRecord: false }
    ];
    var res = D.qualifyNextRound(relayMeet, [], relayHeatsP, relayScoresP);
    ok('接力晋级 生成1组决赛', res.length === 1, 'res=' + res.length);
    ok('接力晋级 取前2名', res.length === 1 && res[0].newHeats.length === 1 && res[0].newHeats[0].relayEntries.length === 2, res.length ? ('entries=' + res[0].newHeats[0].relayEntries.length) : '0');
  })();

  /* ---------- 14. 电计成绩导入 importElectronicResults ---------- */
  (function () {
    var meet = sampleMeet();
    var teams = baseTeams();
    var athletes = baseAthletes(); // 101/a1, 102/a2, 201/a3
    var heats = [{ id: 'h1', eventId: 'e1', subGroupId: 'sg1', roundIndex: 1, roundKind: '决赛', timeUnitId: 'u1', entries: [{ athleteId: 'a1', lane: 1 }, { athleteId: 'a2', lane: 2 }, { athleteId: 'a3', lane: 3 }], status: 'pending' }];

    // 14a 选中分组模式：号码,成绩
    var r1 = D.importElectronicResults(meet, athletes, heats, [], { text: '101,12.00\n102,12.50\n201,abc\n999,13.00', selectedHeatId: 'h1' });
    ok('导入(选中分组) 成功2条', r1.assignments.length === 2, 'n=' + r1.assignments.length + ' rows=' + r1.rows.length);
    ok('导入(选中分组) 201成绩无效被拒', r1.rows.some(function (x) { return x.number === '201' && !x.ok && x.reason.indexOf('成绩无法解析') >= 0; }), JSON.stringify(r1.rows.map(function (x) { return x.number + ':' + (x.ok ? 'ok' : x.reason); })));
    ok('导入(选中分组) 999号码未匹配', r1.rows.some(function (x) { return x.number === '999' && !x.ok && x.reason.indexOf('未匹配') >= 0; }), '');
    ok('导入(选中分组) 赋值落在h1', r1.assignments.every(function (a) { return a.heatId === 'h1'; }), '');

    // 14b 项目列模式：按项目名匹配决赛分组（不指定 selectedHeatId）
    var r2 = D.importElectronicResults(meet, athletes, heats, [], { text: '项目,号码,成绩\n100米,101,12.00', selectedHeatId: null });
    ok('导入(项目列) 成功1条', r2.assignments.length === 1 && r2.assignments[0].heatId === 'h1', JSON.stringify(r2.assignments));

    // 14c 表头自动识别：号码,成绩
    var r3 = D.importElectronicResults(meet, athletes, heats, [], { text: '号码,成绩\n102,12.50', selectedHeatId: 'h1' });
    ok('导入(表头识别) 成功1条', r3.assignments.length === 1 && r3.assignments[0].athleteId === 'a2', JSON.stringify(r3.assignments));

    // 14d 接力分组拒绝导入
    var relayHeat = [{ id: 'rh', eventId: 'e1', subGroupId: 'sg1', roundKind: '决赛', entries: [], relayEntries: [{ id: 'rt1', teamId: 'tA', runners: ['a1'] }], status: 'pending' }];
    var r4 = D.importElectronicResults(meet, athletes, relayHeat, [], { text: '101,50.00', selectedHeatId: 'rh' });
    ok('导入(接力分组) 被拒', r4.assignments.length === 0 && r4.rows[0].reason.indexOf('棒次表') >= 0, JSON.stringify(r4.rows));
  })();

  /* ---------- 15. 电子报名表多工作簿导入 buildRosterFromWorkbooks ---------- */
  (function () {
    var meet = sampleMeet();
    // 15a 单文件单 sheet
    var b1 = { fileName: '报名表.xlsx', sheets: [{ name: 'Sheet1', rows: [
      { 代表队: '高一1班', 姓名: '张三', 子组: '男子甲组', 号码: '101', 报名项目: '100米' },
      { 代表队: '高一1班', 姓名: '李四', 子组: '男子甲组', 号码: '102', 报名项目: '100米' },
      { 代表队: '高一2班', 姓名: '王五', 子组: '男子甲组', 号码: '201', 报名项目: '100米' }
    ] }] };
    var r1 = D.buildRosterFromWorkbooks([b1], meet, [], [], {});
    ok('多工作簿-单文件单sheet 2队3人', r1.teams.length === 2 && r1.athletes.length === 3, r1.teams.length + '/' + r1.athletes.length);

    // 15b 单文件多 sheet + 以工作表名作代表队
    var b2 = { fileName: '全部.xlsx', sheets: [
      { name: '高一1班', rows: [{ 姓名: '张三', 子组: '男子甲组', 号码: '101', 报名项目: '100米' }] },
      { name: '高一2班', rows: [{ 姓名: '李四', 子组: '男子甲组', 号码: '102', 报名项目: '100米' }] }
    ] };
    var r2 = D.buildRosterFromWorkbooks([b2], meet, [], [], { useSheetName: true });
    ok('多工作簿-多sheet以表名作队名', r2.teams.length === 2 && r2.teams.some(function (t) { return t.name === '高一1班'; }) && r2.teams.some(function (t) { return t.name === '高一2班'; }), r2.teams.map(function (t) { return t.name; }).join(','));
    ok('多工作簿-sources数=工作表数', r2.sources.length === 2, r2.sources.length);

    // 15c 多文件（每队一个文件）
    var f1 = { fileName: '高一1班.csv', sheets: [{ name: 'a', rows: [{ 代表队: '高一1班', 姓名: '张三', 子组: '男子甲组', 号码: '101', 报名项目: '100米' }] }] };
    var f2 = { fileName: '高一2班.csv', sheets: [{ name: 'b', rows: [{ 代表队: '高一2班', 姓名: '李四', 子组: '男子甲组', 号码: '102', 报名项目: '100米' }] }] };
    var r3 = D.buildRosterFromWorkbooks([f1, f2], meet, [], [], {});
    ok('多工作簿-多文件 2队2人', r3.teams.length === 2 && r3.athletes.length === 2, r3.teams.length + '/' + r3.athletes.length);

    // 15d 追加到已有名单（队不重复、人数累加）
    var r4 = D.buildRosterFromWorkbooks([b1], meet, [{ id: 'tX', name: '高一1班' }], [{ id: 'aX', teamId: 'tX', name: '旧人', number: '999', subGroupId: 'sg1', registeredEventIds: ['e1'], notes: '' }], {});
    ok('多工作簿-追加 队不重复', r4.teams.length === 2, r4.teams.length);
    ok('多工作簿-追加 人数=旧1+新3', r4.athletes.length === 4, r4.athletes.length);

    // 15e 错误汇总
    var bad = { fileName: 'bad.xlsx', sheets: [{ name: 'S', rows: [
      { 代表队: '高一1班', 姓名: '张三', 子组: '男子甲组', 号码: '101', 报名项目: '不存在的项目' },
      { 代表队: '', 姓名: '', 子组: '', 号码: '', 报名项目: '' }
    ] }] };
    var r5 = D.buildRosterFromWorkbooks([bad], meet, [], [], {});
    ok('多工作簿-错误汇总 ok=false', r5.ok === false && r5.errors.length > 0, r5.errors.join('|'));
  })();

  /* ---------- 16. 默认按大组出榜（大组间不比较） + 赛次失效回退 ---------- */
  (function () {
    // 两个大组：甲组(男甲/女甲)、乙组(男乙/女乙)；同一项目 e1 适用于全部子组
    var meet = {
      groups: [
        { id: 'g1', name: '甲组', children: [{ id: 'sg1', name: '男子甲组', gender: '男' }, { id: 'sg2', name: '女子甲组', gender: '女' }] },
        { id: 'g2', name: '乙组', children: [{ id: 'sg3', name: '男子乙组', gender: '男' }, { id: 'sg4', name: '女子乙组', gender: '女' }] }
      ],
      events: [{ id: 'e1', name: '100米', type: 'track', unit: 's', coefficient: 1, category: '', rounds: [{ kind: '决赛', qualifierCount: 0 }] }],
      timeUnits: [{ id: 'u1', name: '单元1', date: '2026-05-01', startTime: '08:00', endTime: '12:00' }],
      scorePlaces: 8, venues: [], teamScore: { enabled: true, mode: 'combined', categories: [] }
    };
    var teams = [{ id: 'tA', name: 'A队' }, { id: 'tB', name: 'B队' }];
    var athletes = [
      { id: 'a1', teamId: 'tA', subGroupId: 'sg1', registeredEventIds: ['e1'] }, { id: 'a2', teamId: 'tB', subGroupId: 'sg1', registeredEventIds: ['e1'] },
      { id: 'a3', teamId: 'tA', subGroupId: 'sg2', registeredEventIds: ['e1'] }, { id: 'a4', teamId: 'tB', subGroupId: 'sg2', registeredEventIds: ['e1'] },
      { id: 'a5', teamId: 'tA', subGroupId: 'sg3', registeredEventIds: ['e1'] }, { id: 'a6', teamId: 'tB', subGroupId: 'sg3', registeredEventIds: ['e1'] },
      { id: 'a7', teamId: 'tA', subGroupId: 'sg4', registeredEventIds: ['e1'] }, { id: 'a8', teamId: 'tB', subGroupId: 'sg4', registeredEventIds: ['e1'] }
    ];
    var heats = [], scores = [];
    var rowsBySg = { sg1: [['a1', '12.00', 9], ['a2', '13.00', 7]], sg2: [['a3', '12.00', 9], ['a4', '13.00', 7]], sg3: [['a5', '12.00', 9], ['a6', '13.00', 7]], sg4: [['a7', '12.00', 9], ['a8', '13.00', 7]] };
    var hi = 0, si = 0;
    Object.keys(rowsBySg).forEach(function (sg) {
      hi++; var hid = 'h' + hi;
      heats.push({ id: hid, eventId: 'e1', subGroupId: sg, roundIndex: 0, roundKind: '决赛', timeUnitId: 'u1', entries: rowsBySg[sg].map(function (r, i) { return { athleteId: r[0], lane: i + 1 }; }), status: 'pending' });
      rowsBySg[sg].forEach(function (r) { si++; scores.push({ id: 's' + si, athleteId: r[0], eventId: 'e1', subGroupId: sg, roundKind: '决赛', heatId: hid, value: r[1], isRecord: false }); });
    });
    var st = { meet: meet, teams: teams, athletes: athletes, heats: heats, scores: scores, records: [], penalties: [] };
    var boards = D.computeTeamScores(st);
    ok('默认计分: 每个大组各一张榜(共2张)', boards.length === 2, 'len=' + boards.length);
    var jia = boards.filter(function (b) { return b.category.indexOf('甲组') >= 0; })[0];
    var yi = boards.filter(function (b) { return b.category.indexOf('乙组') >= 0; })[0];
    var jiaA = jia && jia.rows.filter(function (t) { return t.teamName === 'A队'; })[0];
    ok('甲组榜 A队=18(仅甲组两子组 9+9，不含乙组)', jiaA && jiaA.points === 18, jiaA ? jiaA.points : 'null');
    var yiB = yi && yi.rows.filter(function (t) { return t.teamName === 'B队'; })[0];
    ok('乙组榜 B队=14(仅乙组两子组 7+7)', yiB && yiB.points === 14, yiB ? yiB.points : 'null');

    // 赛次失效：项目 rounds=[预赛,决赛]，但编排选了已删除的「复赛」
    var meet2 = JSON.parse(JSON.stringify(meet));
    meet2.events[0].rounds = [{ kind: '预赛', qualifierCount: 0 }, { kind: '决赛', qualifierCount: 0 }];
    // 新模型：编排条目以 roundIndex 标识赛次；这里设定一个超出当前赛次链(2轮)的 roundIndex=5，视为失效
    var session = { assignments: [{ eventId: 'e1', timeUnitId: 'u1', order: 1, roundIndex: 5 }] };
    var stale = D.validateSessionRounds(meet2, session);
    ok('赛次失效检测: 识别出1个失效项', stale.length === 1, 'len=' + stale.length);
    var heats2 = D.generateHeats(meet2, athletes, session);
    ok('赛次失效回退: 生成分组用末轮(决赛)而非静默首轮', heats2.length > 0 && heats2[0].roundKind === '决赛' && heats2[0].roundIndex === 1, heats2.length ? (heats2[0].roundKind + '/' + heats2[0].roundIndex) : 'none');
    // 正常：roundIndex=0 即「预赛」
    var session3 = { assignments: [{ eventId: 'e1', timeUnitId: 'u1', order: 1, roundIndex: 0 }] };
    var heats3 = D.generateHeats(meet2, athletes, session3);
    ok('赛次正常: 选预赛得到 roundIndex 0', heats3.length > 0 && heats3[0].roundKind === '预赛' && heats3[0].roundIndex === 0, heats3.length ? (heats3[0].roundKind + '/' + heats3[0].roundIndex) : 'none');
  })();

  /* ---------- 17. 记分规则由录取人数派生 + 比赛类型默认值 + 田赛一组 + 全局限报 ---------- */
  (function () {
    // 17a computeScoringRule
    ok('computeScoringRule(6)=[7,5,4,3,2,1]', JSON.stringify(D.computeScoringRule(6)) === JSON.stringify([7, 5, 4, 3, 2, 1]), JSON.stringify(D.computeScoringRule(6)));
    ok('computeScoringRule(8)=[9,7,6,5,4,3,2,1]', JSON.stringify(D.computeScoringRule(8)) === JSON.stringify([9, 7, 6, 5, 4, 3, 2, 1]), JSON.stringify(D.computeScoringRule(8)));
    ok('computeScoringRule(0)=[]', D.computeScoringRule(0).length === 0, 'len=' + D.computeScoringRule(0).length);

    // 17b scoringRuleFor 读取 meet.scorePlaces
    var m = sampleMeet();
    m.scorePlaces = 6;
    ok('scoringRuleFor(录取6)=[7,5,4,3,2,1]', JSON.stringify(D.scoringRuleFor(m)) === JSON.stringify([7, 5, 4, 3, 2, 1]), JSON.stringify(D.scoringRuleFor(m)));

    // 17c defaultCategoryFor 比赛类型默认
    ok('defaultCategoryFor 100米=直道', D.defaultCategoryFor('100米', 'track') === '直道', D.defaultCategoryFor('100米', 'track'));
    ok('defaultCategoryFor 200米=分道', D.defaultCategoryFor('200米', 'track') === '分道', D.defaultCategoryFor('200米', 'track'));
    ok('defaultCategoryFor 800米=分道', D.defaultCategoryFor('800米', 'track') === '分道', D.defaultCategoryFor('800米', 'track'));
    ok('defaultCategoryFor 1500米=抢道', D.defaultCategoryFor('1500米', 'track') === '抢道', D.defaultCategoryFor('1500米', 'track'));
    ok('defaultCategoryFor 4×100米接力=接力', D.defaultCategoryFor('4×100米接力', 'track') === '接力', D.defaultCategoryFor('4×100米接力', 'track'));
    ok('defaultCategoryFor 跳远=远度(田赛)', D.defaultCategoryFor('跳远', 'field') === '远度', D.defaultCategoryFor('跳远', 'field'));
    ok('defaultCategoryFor 跳高=高度(田赛)', D.defaultCategoryFor('跳高', 'field') === '高度', D.defaultCategoryFor('跳高', 'field'));
    ok('defaultCategoryFor 撑杆跳高=高度(田赛)', D.defaultCategoryFor('撑杆跳高', 'field') === '高度', D.defaultCategoryFor('撑杆跳高', 'field'));
    ok('defaultCategoryFor 铅球=远度(田赛)', D.defaultCategoryFor('铅球', 'field') === '远度', D.defaultCategoryFor('铅球', 'field'));
    ok('defaultCategoryFor 引体向上=个数(田赛)', D.defaultCategoryFor('引体向上', 'field') === '个数', D.defaultCategoryFor('引体向上', 'field'));
    ok('defaultCategoryFor 仰卧起坐=个数(田赛)', D.defaultCategoryFor('仰卧起坐', 'field') === '个数', D.defaultCategoryFor('仰卧起坐', 'field'));
    ok('defaultCategoryFor 跳绳=个数(田赛)', D.defaultCategoryFor('跳绳', 'field') === '个数', D.defaultCategoryFor('跳绳', 'field'));
    ok('defaultCategoryFor 拔河=其他(田赛)', D.defaultCategoryFor('拔河', 'field') === '其他', D.defaultCategoryFor('拔河', 'field'));

    // 17d 田赛统一一组比赛
    var fm = sampleMeet([{ id: 'ef', name: '跳远', type: 'field', unit: 'm', coefficient: 1, rounds: [{ kind: '决赛' }] }]);
    ok('田赛 suggestGroupCount=1', D.suggestGroupCount(fm, fm.events[1], 30) === 1, 'grp=' + D.suggestGroupCount(fm, fm.events[1], 30));
    var fp = D.suggestHeatPlan(fm, fm.events[1], fm.groups[0].children[0], 30);
    ok('田赛 suggestHeatPlan 组数=1', fp.groups === 1, 'groups=' + fp.groups);

    // 17f 径赛按道数分组（人数 ÷ 每组道次，向上取整）；田赛=1组、径赛=ceil(人数/道数)
    var tm = sampleMeet([{ id: 'et', name: '200米', type: 'track', unit: 's', coefficient: 1, category: '分道', rounds: [{ kind: '预赛', qualifierCount: 8 }, { kind: '决赛' }] }]);
    tm.straightLanes = 8; tm.curveLanes = 8;
    ok('径赛 8人/8道=1组', D.suggestGroupCount(tm, tm.events[1], 8) === 1, 'grp=' + D.suggestGroupCount(tm, tm.events[1], 8));
    ok('径赛 9人/8道=2组', D.suggestGroupCount(tm, tm.events[1], 9) === 2, 'grp=' + D.suggestGroupCount(tm, tm.events[1], 9));
    ok('径赛 17人/8道=3组', D.suggestGroupCount(tm, tm.events[1], 17) === 3, 'grp=' + D.suggestGroupCount(tm, tm.events[1], 17));
    var tp = D.suggestHeatPlan(tm, tm.events[1], tm.groups[0].children[0], 17);
    ok('径赛 suggestHeatPlan 组数=3', tp.groups === 3, 'groups=' + tp.groups);

    // 17g 赛次理论参赛人数：预赛=总人数，决赛=录取人数（封顶总人数）
    tm.scorePlaces = 8;
    ok('roundParticipantCount 预赛=总人数', D.roundParticipantCount(tm, tm.events[1], 0, 66) === 66, D.roundParticipantCount(tm, tm.events[1], 0, 66));
    ok('roundParticipantCount 决赛=录取人数(8)', D.roundParticipantCount(tm, tm.events[1], 1, 66) === 8, D.roundParticipantCount(tm, tm.events[1], 1, 66));
    tm.scorePlaces = 6;
    ok('roundParticipantCount 决赛=录取人数(6)', D.roundParticipantCount(tm, tm.events[1], 1, 66) === 6, D.roundParticipantCount(tm, tm.events[1], 1, 66));
    ok('roundParticipantCount 决赛封顶总人数(5<6)', D.roundParticipantCount(tm, tm.events[1], 1, 5) === 5, D.roundParticipantCount(tm, tm.events[1], 1, 5));

    // 17h 单一赛次（仅决赛）= 整场，按总人数处理
    var fm2 = sampleMeet([{ id: 'ef2', name: '跳远', type: 'field', unit: 'm', coefficient: 1, rounds: [{ kind: '决赛' }] }]);
    ok('roundParticipantCount 单赛次=总人数', D.roundParticipantCount(fm2, fm2.events[1], 0, 30) === 30, D.roundParticipantCount(fm2, fm2.events[1], 0, 30));

    // 17e 每队每项目限报人数（entryLimitPerEvent，§6.52 起按队累计）
    var lm = sampleMeet();
    lm.entryLimitPerEvent = 2;
    var sgs = D.allSubGroups(lm);
    var many = [];
    sgs.forEach(function (sg) {
      for (var i = 0; i < 3; i++) many.push({ id: 'x' + sg.id + i, teamId: 'tA', name: '人' + i, number: '1' + i, subGroupId: sg.id, registeredEventIds: ['e1'], notes: '' });
    });
    var rl = D.validateRegistrationLimits(lm, many);
    ok('全局限报: 每子组3人>2人 报错', !rl.ok && rl.errors.some(function (e) { return e.indexOf('限报') >= 0; }), rl.errors.join(';'));
    lm.entryLimitPerEvent = 0;
    var rl2 = D.validateRegistrationLimits(lm, many);
    ok('全局限报=0 不限制', rl2.ok, 'ok');
  })();

  /* ---------- §C.30 检录单：远度跳跃类项目多一列「预赛最好成绩」 ---------- */
  (function () {
    function mkFieldEv(id, name) {
      return { id: id, name: name, type: 'field', unit: 'm', coefficient: 1, category: '', applicableSubGroupIds: ['sg1'], subGroupLimits: {}, rounds: [{ kind: '决赛' }], scoringRule: [9, 7, 6, 5] };
    }
    var fm = sampleMeet([mkFieldEv('eLJ', '跳远'), mkFieldEv('eTJ', '三级跳远'), mkFieldEv('eSJ', '立定跳远'), mkFieldEv('eSP', '铅球'), mkFieldEv('eHJ', '跳高'), mkFieldEv('eSU', '仰卧起坐')]);
    var fa = [
      { id: 'a1', teamId: 'tA', name: '张三', number: '101', subGroupId: 'sg1', registeredEventIds: [], notes: '' },
      { id: 'a2', teamId: 'tB', name: '李四', number: '201', subGroupId: 'sg1', registeredEventIds: [], notes: '' }
    ];
    var fh = ['eLJ', 'eTJ', 'eSJ', 'eSP', 'eHJ', 'eSU'].map(function (eid) {
      return { id: 'h' + eid, eventId: eid, subGroupId: 'sg1', roundIndex: 0, roundKind: '决赛', timeUnitId: 'u1', order: 1, status: 'pending', entries: [{ athleteId: 'a1' }, { athleteId: 'a2' }] };
    });
    var st = { meet: fm, teams: baseTeams(), athletes: fa, heats: fh, scores: [], records: [] };
    var blocks = D.buildCheckinPrint(st).blocks;
    function blkOf(eid) { return blocks.filter(function (b) { return b.projId === eid + '|sg1'; })[0]; }
    ok('§C.30 跳远检录单标记 prelimBest', !!blkOf('eLJ') && blkOf('eLJ').prelimBest === true, '');
    ok('§C.30 三级跳远检录单标记 prelimBest', !!blkOf('eTJ') && blkOf('eTJ').prelimBest === true, '');
    ok('§C.30 立定跳远检录单标记 prelimBest', !!blkOf('eSJ') && blkOf('eSJ').prelimBest === true, '');
    ok('§C.32 铅球检录单标记 prelimBest（投掷类同跳远）', !!blkOf('eSP') && blkOf('eSP').prelimBest === true, '');
    ok('§C.32 铅球动作词为试投', !!blkOf('eSP') && blkOf('eSP').trialWord === '试投', blkOf('eSP') && blkOf('eSP').trialWord);
    ok('§C.32 跳远动作词仍为试跳', !!blkOf('eLJ') && blkOf('eLJ').trialWord === '试跳', blkOf('eLJ') && blkOf('eLJ').trialWord);
    ok('§C.30 跳高专用表不受影响', !!blkOf('eHJ') && blkOf('eHJ').kind === 'highjump' && !blkOf('eHJ').prelimBest, blkOf('eHJ') && blkOf('eHJ').kind);
    ok('§C.30 远度跳跃类仍固定6次试跳', blkOf('eLJ').hasFinal === true && blkOf('eLJ').entries.length === 2, '');
    /* ---------- §C.31 跳高 26 格 + 仰卧起坐单列成绩 ---------- */
    ok('§C.31 跳高高度格 22→26', !!blkOf('eHJ') && blkOf('eHJ').heightCols === 26, blkOf('eHJ') && blkOf('eHJ').heightCols);
    ok('§C.31 仰卧起坐标记 singleScore', !!blkOf('eSU') && blkOf('eSU').singleScore === true, blkOf('eSU') && blkOf('eSU').singleScore);
    ok('§C.31 仰卧起坐不加预赛最好列', !!blkOf('eSU') && !blkOf('eSU').prelimBest, '');
    ok('§C.31 跳远不标记单列成绩', !!blkOf('eLJ') && !blkOf('eLJ').singleScore, '');
    ok('§C.31 铅球不标记单列成绩', !!blkOf('eSP') && !blkOf('eSP').singleScore, '');
    ok('§C.31 仰卧起坐仍为田赛普通块', !!blkOf('eSU') && blkOf('eSU').kind === 'field' && blkOf('eSU').entries.length === 2, blkOf('eSU') && blkOf('eSU').kind);
    /* ---------- §C.32 通用分类：投掷/次数/高度按类别自动套用 ---------- */
    (function () {
      function mk(id, name, cat, unit) {
        return { id: id, name: name, type: 'field', unit: unit || 'm', coefficient: 1, category: cat || '', applicableSubGroupIds: ['sg1'], subGroupLimits: {}, rounds: [{ kind: '决赛' }], scoringRule: [9, 7, 6, 5] };
      }
      var evs = [
        mk('eJV', '标枪'), mk('eDT', '铁饼'), mk('eHA', '链球'), mk('eMS', '实心球'),
        mk('eIT3', '立定三级跳'), mk('ePU', '引体向上', '', '次'), mk('ePF', '俯卧撑'), mk('eRS', '跳绳'),
        mk('ePV', '撑杆跳高'), mk('eCBH', '自定义高度', '高度', 'm'), mk('eCBP', '自定义投掷', '远度', 'm'),
        mk('eCBC', '自定义计数', '个数', '次'), mk('eOTH', '障碍接力', '其他', 'm')
      ];
      var fm2 = sampleMeet(evs);
      var fh2 = evs.map(function (e) {
        return { id: 'h' + e.id, eventId: e.id, subGroupId: 'sg1', roundIndex: 0, roundKind: '决赛', timeUnitId: 'u1', order: 1, status: 'pending', entries: [{ athleteId: 'a1' }, { athleteId: 'a2' }] };
      });
      var st2 = { meet: fm2, teams: baseTeams(), athletes: fa, heats: fh2, scores: [], records: [] };
      var bl2 = D.buildCheckinPrint(st2).blocks;
      function b2(id) { return bl2.filter(function (x) { return x.projId === id + '|sg1'; })[0]; }
      ok('§C.32 标枪投掷类标记 prelimBest', !!b2('eJV') && b2('eJV').prelimBest === true, '');
      ok('§C.32 铁饼投掷类标记 prelimBest', !!b2('eDT') && b2('eDT').prelimBest === true, '');
      ok('§C.32 链球投掷类标记 prelimBest', !!b2('eHA') && b2('eHA').prelimBest === true, '');
      ok('§C.32 实心球投掷类标记 prelimBest', !!b2('eMS') && b2('eMS').prelimBest === true, '');
      ok('§C.32 立定三级跳标记 prelimBest', !!b2('eIT3') && b2('eIT3').prelimBest === true, '');
      ok('§C.32 引体向上次数类标记 singleScore', !!b2('ePU') && b2('ePU').singleScore === true, '');
      ok('§C.32 俯卧撑次数类标记 singleScore', !!b2('ePF') && b2('ePF').singleScore === true, '');
      ok('§C.32 跳绳次数类标记 singleScore', !!b2('eRS') && b2('eRS').singleScore === true, '');
      ok('§C.32 撑杆跳高走高度表', !!b2('ePV') && b2('ePV').kind === 'highjump', b2('ePV') && b2('ePV').kind);
      ok('§C.32 自定义category高度走高度表', !!b2('eCBH') && b2('eCBH').kind === 'highjump', b2('eCBH') && b2('eCBH').kind);
      ok('§C.32 自定义category远度标记 prelimBest', !!b2('eCBP') && b2('eCBP').prelimBest === true, '');
      ok('§C.32 自定义category个数标记 singleScore', !!b2('eCBC') && b2('eCBC').singleScore === true, '');
      ok('§C.32 其他类田赛保持普通版式', !!b2('eOTH') && b2('eOTH').kind === 'field' && !b2('eOTH').prelimBest && !b2('eOTH').singleScore, b2('eOTH') && b2('eOTH').kind);
      ok('§C.32 投掷类动作词为试投', !!b2('eJV') && b2('eJV').trialWord === '试投' && b2('eDT').trialWord === '试投', '');
    })();
  })();

  /* ---------- 渲染结果 ---------- */
  var passN = results.filter(function (r) { return r.pass; }).length;
  var html = '<div class="summary">通过 <span class="ok">' + passN + '</span> / ' + results.length + ' ；失败 <span class="' + (passN === results.length ? 'ok' : 'bad') + '">' + (results.length - passN) + '</span></div>';
  html += '<table><thead><tr><th>#</th><th>用例</th><th>结果</th><th>详情</th></tr></thead><tbody>';
  results.forEach(function (r, i) {
    html += '<tr class="' + (r.pass ? '' : 'fail') + '"><td>' + (i + 1) + '</td><td>' + r.name + '</td><td class="' + (r.pass ? 'pass' : 'fail') + '">' + (r.pass ? '✓ PASS' : '✗ FAIL') + '</td><td class="meta">' + String(r.detail) + '</td></tr>';
  });
  html += '</tbody></table>';
  var root = document.getElementById('root');
  if (root) root.innerHTML = html;
  else console.log('tests done', passN + '/' + results.length);
})();
