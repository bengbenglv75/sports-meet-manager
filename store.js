/* ============================================================
 * store.js — 数据存储层（基于 localStorage，零后端）
 * 所有页面通过 Store 读写，便于随时修改与替换存储实现。
 * ============================================================ */
(function (global) {
  'use strict';

  var KEYS = {
    meet: 'smm_meet',          // 运动会初始设置（含组别/项目/场地/单元/纪录/破纪录加分）
    teams: 'smm_teams',        // 代表队
    athletes: 'smm_athletes',  // 运动员
    session: 'smm_session',    // 日程编排（SessionPlan）
    heats: 'smm_heats',        // 竞赛分组
    scores: 'smm_scores',      // 成绩
    records: 'smm_records',    // 纪录（往届 + 本届更新）
    timing: 'smm_timing',      // 电计系统接入配置
    penalties: 'smm_penalties', // 团体加减分（违规扣分）
    ocr: 'smm_ocr',            // 图片识别成绩配置（§6.84；apiKey 不进备份）
    meta: 'smm_meta'
  };

  function read(key, def) {
    try {
      var v = localStorage.getItem(key);
      return v == null ? def : JSON.parse(v);
    } catch (e) { return def; }
  }
  function write(key, val) {
    localStorage.setItem(key, JSON.stringify(val == null ? null : val));
  }
  function remove(key) { localStorage.removeItem(key); }

  var subscribers = [];
  function emit() { subscribers.forEach(function (fn) { try { fn(); } catch (e) {} }); }
  function subscribe(fn) { subscribers.push(fn); return function () { subscribers = subscribers.filter(function (f) { return f !== fn; }); }; }

  var Store = {
    KEYS: KEYS,
    subscribe: subscribe,
    emit: emit,

    // ---- 读取 ----
    getMeet: function () { return read(KEYS.meet, null); },
    getTeams: function () { return read(KEYS.teams, []); },
    getAthletes: function () { return read(KEYS.athletes, []); },
    getSession: function () { return read(KEYS.session, { assignments: [] }); },
    getHeats: function () { return read(KEYS.heats, []); },
    getScores: function () { return read(KEYS.scores, []); },
    getRecords: function () { return read(KEYS.records, []); },
    getTiming: function () { return read(KEYS.timing, { type: 'none' }); },
    getPenalties: function () { return read(KEYS.penalties, []); },
    // §6.84 图片识别成绩配置。默认全关=软件零联网；apiKey 仅存本机，绝不写入 JSON 备份。
    getOcr: function () {
      var v = read(KEYS.ocr, null);
      return {
        enabled: !!(v && v.enabled),
        endpoint: (v && v.endpoint) || '',
        model: (v && v.model) || '',
        apiKey: (v && v.apiKey) || ''
      };
    },
    getOcrPublic: function () {
      var v = this.getOcr();
      return { enabled: v.enabled, endpoint: v.endpoint, model: v.model };
    },

    // ---- 写入（统一触发更新） ----
    setMeet: function (v) { write(KEYS.meet, v); emit(); },
    setTeams: function (v) { write(KEYS.teams, v); emit(); },
    setAthletes: function (v) { write(KEYS.athletes, v); emit(); },
    setSession: function (v) { write(KEYS.session, v); emit(); },
    setHeats: function (v) { write(KEYS.heats, v); emit(); },
    setScores: function (v) { write(KEYS.scores, v); emit(); },
    setRecords: function (v) { write(KEYS.records, v); emit(); },
    setTiming: function (v) { write(KEYS.timing, v); emit(); },
    setPenalties: function (v) { write(KEYS.penalties, v); emit(); },
    setOcr: function (v) { write(KEYS.ocr, v); emit(); },

    // 全量快照（用于导出的数据结构）
    snapshot: function () {
      return {
        _app: 'sports-meet-manager',
        _version: 1,
        _exportedAt: new Date().toISOString(),
        meet: this.getMeet(), teams: this.getTeams(), athletes: this.getAthletes(),
        session: this.getSession(), heats: this.getHeats(), scores: this.getScores(),
        records: this.getRecords(), timing: this.getTiming(), penalties: this.getPenalties(),
        ocr: this.getOcrPublic() // §6.84 只带开关/地址/模型，不含 apiKey
      };
    },

    // 全量覆盖导入
    loadSnapshot: function (data, opts) {
      if (!data || data._app !== 'sports-meet-manager') throw new Error('不是有效的运动会管理系统备份文件');
      this.setMeet(data.meet || null);
      this.setTeams(data.teams || []);
      this.setAthletes(data.athletes || []);
      this.setSession(data.session || { assignments: [] });
      this.setHeats(data.heats || []);
      this.setScores(data.scores || []);
      this.setRecords(data.records || []);
      this.setTiming(data.timing || { type: 'none' });
      this.setPenalties(data.penalties || []);
      if (data.ocr) { var o = this.getOcr(); this.setOcr({ enabled: !!data.ocr.enabled, endpoint: data.ocr.endpoint || '', model: data.ocr.model || '', apiKey: o.apiKey }); }
    },

    // 合并导入（多终端汇总）：相同 id 覆盖，不同 id 追加；数组按 id 去重
    mergeSnapshot: function (data) {
      function mergeArr(local, incoming, idKey) {
        var map = {};
        (local || []).forEach(function (x) { if (x && x[idKey]) map[x[idKey]] = x; });
        (incoming || []).forEach(function (x) {
          if (!x || !x[idKey]) return;
          map[x[idKey]] = x; // 后到覆盖先到
        });
        return Object.keys(map).map(function (k) { return map[k]; });
      }
      var m = data.meet;
      if (m) this.setMeet(m); // 配置以导入方为准
      this.setTeams(mergeArr(this.getTeams(), data.teams, 'id'));
      this.setAthletes(mergeArr(this.getAthletes(), data.athletes, 'id'));
      this.setSession(this.getSession().assignments.length ? this.getSession() : (data.session || { assignments: [] }));
      this.setHeats(mergeArr(this.getHeats(), data.heats, 'id'));
      this.setScores(mergeArr(this.getScores(), data.scores, 'id'));
      this.setRecords(mergeArr(this.getRecords(), data.records, 'id'));
      if (data.timing) this.setTiming(data.timing);
      if (data.penalties) this.setPenalties(mergeArr(this.getPenalties(), data.penalties, 'id'));
      if (data.ocr) { var mo = this.getOcr(); this.setOcr({ enabled: !!data.ocr.enabled, endpoint: data.ocr.endpoint || '', model: data.ocr.model || '', apiKey: mo.apiKey }); }
    },

    // 清除全部数据；keepRecords=true 时仅清本届比赛数据、保留往届纪录
    resetAll: function (keepRecords) {
      var recs = keepRecords ? this.getRecords() : null;
      Object.keys(KEYS).forEach(function (k) { remove(KEYS[k]); });
      if (keepRecords && recs) write(KEYS.records, recs);
      write(KEYS.meta, { version: 1, resetAt: new Date().toISOString() });
      emit();
    },

    hasData: function () {
      return !!(this.getMeet() || this.getTeams().length || this.getAthletes().length);
    }
  };

  global.Store = Store;
})(window);
