/*
 * 四个候选开机动画 + 共用开头
 *
 * 共用开头（四个方案逐帧一致，方便对比）
 *   0.00-0.10  全黑，背光 0（真机上就是从复位到 M5.begin() 返回的空窗）
 *   0.10-0.58  背光 0→目标，占空比按 duty = p^2.2（感知线性）
 *   0.16-0.50  内容分层浮出：进度轨 → 计数器 → "AEGIS OS"
 *   0.10-1.42  计数器 0.00000 → 1.00000，逐位滚动、单调、每帧微增
 *   0.62-1.38  各方案主体
 *   1.42-1.72  转场接桌面首屏
 *   1.42-1.56  计数器淡出（刚好停在 1.00000）
 */
'use strict';

var T_FADE_A = 0.10, T_FADE_B = 0.58;
var T_DONE = 1.42, T_END = 1.76;

/* ---------- 配色（对齐 awa/main/apps/utils/theme.h 与 ui_theme.h） ---------- */
var CLR = {
  fg: C(231, 247, 247),        // 0xE7BE
  dim: C(104, 110, 126),
  dimmer: C(56, 60, 74),
  track: C(26, 28, 38),
  grid: C(98, 0, 131),         // menu.cpp 的 0x6010 透视网格
  horizon: C(255, 0, 255),     // TFT_MAGENTA 地平线
  sysbg: C(8, 16, 8),          // ui_sysbar 的 0x0841
  iconbg: C(49, 49, 49),       // 0x3186 未选中图标底
  white: C(255, 255, 255),
  yellow: C(255, 255, 0)
};
var ACCENTS = [
  { n: '青色', c: C(0, 255, 255) },
  { n: '绿色', c: C(0, 255, 0) },
  { n: '橙色', c: C(255, 165, 0) },
  { n: '紫色', c: C(255, 0, 255) },
  { n: '粉色', c: C(255, 192, 203) }
];
var uiAccent = 0;
var ACC = ACCENTS[0].c;

/* ---------- 计数器曲线：单调、平滑、无跳数 ---------- */
var COUNTER_MILE = [
  [0.10, 0.0000], [0.34, 0.0520], [0.60, 0.1630], [0.90, 0.4360],
  [1.10, 0.6820], [1.26, 0.8740], [1.34, 1.0000]
];
var COUNTER_TABLE = (function () {
  var dt = 1 / 240, N = Math.ceil(1.8 / dt) + 4, tab = new Float64Array(N);
  var v = 0, k = 6.0, floorRate = 0.020;
  for (var i = 0; i < N; i++) {
    var t = i * dt, tgt = COUNTER_MILE[0][1];
    for (var m = 0; m < COUNTER_MILE.length; m++) {
      var a = COUNTER_MILE[m], b = COUNTER_MILE[Math.min(m + 1, COUNTER_MILE.length - 1)];
      if (t >= a[0]) tgt = b[0] > a[0] ? lerp(a[1], b[1], clamp((t - a[0]) / (b[0] - a[0]), 0, 1)) : b[1];
    }
    var nv = v + (tgt - v) * (1 - Math.exp(-k * dt)) + floorRate * dt;
    if (nv < v) nv = v;
    v = Math.min(nv, 1);
    tab[i] = v;
  }
  /* 末段 smoothstep 收到正好 1.00000，末速为 0，不会在最后一位跳 */
  var i0 = Math.round(1.04 / dt), vA = tab[i0];
  for (var j = i0; j < N; j++) {
    var tt = ((j * dt) - 1.04) / (1.34 - 1.04);
    tab[j] = tt >= 1 ? 1 : Math.max(tab[j], lerp(vA, 1, smoothstep(tt)));
  }
  return tab;
})();
function counterV(t) {
  var i = Math.round(t * 240);
  if (i < 0) return 0;
  return i >= COUNTER_TABLE.length ? 1 : COUNTER_TABLE[i];
}
/* 背光占空比：0→1，感知线性 */
function backlight(t) {
  if (t <= T_FADE_A) return 0;
  if (t >= T_FADE_B) return 1;
  return Math.pow((t - T_FADE_A) / (T_FADE_B - T_FADE_A), 2.2);
}
function fmt5(v) {
  var n = Math.min(100000, Math.floor(v * 100000 + 1e-9)), s = String(n);
  while (s.length < 6) s = '0' + s;
  return s.charAt(0) + '.' + s.substr(1);
}

/* ---------- 数码管式进位滚动 ---------- */
function Odometer() {
  this.cur = [0, 0, 0, 0, 0, 0]; this.from = [0, 0, 0, 0, 0, 0];
  this.t0 = [-9, -9, -9, -9, -9, -9]; this.fast = [0, 0, 0, 0, 0, 0]; this.init = false;
}
Odometer.prototype.update = function (t, v) {
  var s = fmt5(v), k = 0;
  for (var i = 0; i < s.length; i++) {
    if (s.charAt(i) === '.') continue;
    var d = +s.charAt(i);
    if (!this.init) { this.from[k] = d; this.cur[k] = d; }
    else if (this.cur[k] !== d) {
      /* 变化太快（<0.30s）的位不滚动，否则连进位时会糊成一片 */
      this.fast[k] = (t - this.t0[k]) < 0.30 ? 1 : 0;
      this.from[k] = this.cur[k]; this.cur[k] = d; this.t0[k] = t;
    }
    k++;
  }
  this.init = true;
};
Odometer.prototype.roll = function (k, t) {
  if (k >= 3 || this.fast[k]) return 1;    /* 末三位每帧在变，直接换字；快速进位也不滚 */
  return clamp((t - this.t0[k]) / 0.10, 0, 1);
};

/* 画 0.00000：sc 固定 3，只有位置/透明度会变，避免任何尺寸突变 */
var C_SC = 3;
function counterW() { return 6 * (CH_W + 1) * C_SC + 2 * C_SC - C_SC; }

function drawCounter(fb, v, odo, t, x, y, align, alpha, colMain, colTail) {
  if (alpha <= 0.01) return;
  var s = fmt5(v), sc = C_SC;
  var adv = (CH_W + 1) * sc, dotW = 2 * sc, total = counterW();
  var cx = Math.round(x);
  if (align === 'center') cx = Math.round(x - total / 2);
  else if (align === 'right') cx = Math.round(x - total);
  var k = 0;
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i);
    if (ch === '.') { fb.rect(cx + sc, y + 6 * sc - sc, dotW, sc, colMain); cx += dotW; continue; }
    var col = k >= 3 ? colTail : colMain;
    var p = odo ? odo.roll(k, t) : 1;
    if (p >= 1) {
      text(fb, ch, cx, y, sc, col, { alpha: alpha });
    } else {
      var y0 = fb.cy0, y1 = fb.cy1;
      fb.setClip(fb.cx0, y, fb.cx1, y + CH_H * sc);
      text(fb, String(odo.from[k]), cx, Math.round(y - p * CH_H * sc), sc, col, { alpha: alpha * 0.75 });
      text(fb, ch, cx, Math.round(y + (1 - p) * CH_H * sc), sc, col, { alpha: alpha });
      fb.setClip(fb.cx0, y0, fb.cx1, y1);
    }
    cx += adv; k++;
  }
}

/* ---------- 桌面背景：复刻 menu.cpp renderBackground 的紫黑渐变 ---------- */
/* 桌面那条是 5px 台阶（menu.cpp:340-346 原样），开机层用 1px 让它更顺；
   两级最多差 1 个色阶，转场时看不出来。 */
function paintDesktopBg(fb, step) {
  for (var y = 0; y < H; y += step) {
    fb.rect(0, y, W, step, C(20 + (y * 40 / 135), (y * 10 / 135), 40 + (y * 80 / 135)));
  }
}
var STARS = (function () {
  var s = 20260101, rnd = function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  var a = [];
  for (var i = 0; i < 26; i++) a.push({ x: rnd() * 240, y: 30 + rnd() * 98, sp: 0.15 + rnd() * 0.9, br: 0.25 + rnd() * 0.75 });
  return a;
})();

/* ---------- 首屏复刻（图标为示意，真实为 48×48 位图） ---------- */
var APPS = ['Multimeter', 'Network', 'Clock', 'IMU', 'StringIR', 'SciCalc', 'SysInfo', 'Gomoku'];
var SEL = 2, ICON_W = 48, ICON_GAP = 20, ICON_TOP = 46;
/* 让第 SEL 个图标的中心正好落在 x=120（对齐 menu.cpp:512 的 x_offset 算法） */
var X0 = (120 - ICON_W / 2) - SEL * (ICON_W + ICON_GAP);

function drawSysBar(fb, alpha, slide) {
  if (alpha <= 0.01) return;
  var dy = slide || 0;
  fb.rectA(0, dy, W, 26, CLR.sysbg, alpha);
  fb.rectA(2, 3 + dy, 12, 10, ACC, alpha);
  text(fb, 'E', 5, 4 + dy, 1, C(0, 0, 0), { alpha: alpha });
  text(fb, 'ESP-NOW', 17, 5 + dy, 1, CLR.dim, { alpha: alpha });
  fb.rectA(196, 9 + dy, 16, 8, CLR.dimmer, alpha);
  fb.rectA(197, 10 + dy, 12, 6, C(0, 200, 40), alpha);
  text(fb, '20:14', 234, 5 + dy, 1, CLR.fg, { alpha: alpha, align: 'right' });
}

function drawIcon(fb, i, x, y, alpha, selected, glowP, floatY) {
  if (alpha <= 0.01) return;
  if (selected) {
    var cx = x + ICON_W / 2, cy = y + ICON_W / 2 + (floatY || 0);
    if (glowP > 0) {
      for (var r = 0; r < 5; r++) {
        var k = (5 - r) / 5 * glowP;
        fb.ring(cx, cy, 32 + r, C(cr(ACC) * 8 * k, cg(ACC) * 4 * k, cb(ACC) * 8 * k), 1);
      }
    }
    fb.rectA(cx - 20, cy + 34, 40, 4, C(0, 0, 0), 0.35 * alpha);
    fb.roundRectA(cx - 32, cy - 32, 64, 64, 8, CLR.white, alpha);
    fb.roundRectA(cx - 20, cy - 20, 40, 40, 6, CLR.iconbg, alpha);
    text(fb, APPS[i].charAt(0), cx, cy - 10, 3, CLR.white, { align: 'center', alpha: alpha });
    text(fb, APPS[i].toUpperCase(), cx, cy + 37, 1, CLR.yellow, { align: 'center', alpha: alpha });
    return;
  }
  fb.roundRectA(x, y, ICON_W, ICON_W, 8, CLR.iconbg, alpha);
  fb.roundRectA(x + 4, y + 4, 40, 40, 6, C(30, 30, 30), alpha);
  text(fb, APPS[i].charAt(0), x + 24, y + 15, 2, CLR.dim, { align: 'center', alpha: alpha });
  text(fb, APPS[i].toUpperCase(), x + 24, y + ICON_W + 6, 1, C(198, 198, 198), { align: 'center', alpha: alpha });
}

function drawGridFloor(fb, alpha, revealFn) {
  if (alpha <= 0.01) return;
  var hy = 126;
  fb.rectA(0, hy, W, 1, CLR.horizon, alpha);
  for (var x = -200; x < 460; x += 40) {
    var p = revealFn ? revealFn(x) : 1;
    if (p <= 0) continue;
    fb.line(120, 86, x, hy + 9 * p, CLR.grid);
  }
  for (var y = hy + 3; y < H; y += 4) fb.rectA(0, y, W, 1, CLR.grid, alpha * 0.5 * (1 - (y - hy) / 14));
}
function drawStars(fb, t, alpha) {
  if (alpha <= 0.01) return;
  for (var i = 0; i < STARS.length; i++) {
    var st = STARS[i], x = (st.x - t * 12 * st.sp + 960) % 240;
    var c = C(160 * st.br, 160 * st.br, 160 * st.br);
    fb.pxA(x, st.y, c, alpha);
  }
}

/* ---------- 合成 ---------- */
function composite(dst, bootFb, uiFb, mask) {
  var b = bootFb.p, u = uiFb.p, d = dst.p, i = 0, y, x;
  if (mask == null) { d.set(u); return; }
  if (typeof mask === 'function') {
    for (y = 0; y < H; y++) for (x = 0; x < W; x++, i++) {
      var a = mask(x, y);
      d[i] = a <= 0 ? b[i] : (a >= 1 ? u[i] : mix565(b[i], u[i], a));
    }
    return;
  }
  for (y = 0; y < H; y++) {
    var ra = mask[y], o = y * W;
    if (ra <= 0) { d.set(b.subarray(o, o + W), o); continue; }
    if (ra >= 1) { d.set(u.subarray(o, o + W), o); continue; }
    for (x = 0; x < W; x++) d[o + x] = mix565(b[o + x], u[o + x], ra);
  }
}

/* ---------- 场景基类 ---------- */
function Scene(id) {
  this.id = id;
  this.fbB = new Frame();      /* 开机动画层 */
  this.fbU = new Frame();      /* 首屏层 */
  this.out = new Frame();      /* 合成结果 */
  this.bgBoot = new Frame();
  this.bgUi = new Frame();
  paintDesktopBg(this.bgBoot, 1);
  paintDesktopBg(this.bgUi, 5);
  this.odo = new Odometer();
}
Scene.prototype.reset = function () { this.odo = new Odometer(); };

/* 开头四件套：标题 / 计数器 / 进度轨，参数化位置，四个方案共用 */
function drawOpening(fb, o, t, v, odo) {
  text(fb, 'AEGIS OS', o.markX, o.markY, 1, CLR.dim, { align: o.markAlign, tr: 4, alpha: o.markA });
  drawCounter(fb, v, odo, t, o.countX, o.countY, o.countAlign, o.countA, CLR.fg, CLR.dim);
  if (o.railA > 0.01) {
    fb.rectA(o.railX, o.railY, o.railW, 1, CLR.track, o.railA);
    fb.rectA(o.railX, o.railY, o.railW * v, 1, ACC, o.railA);
    for (var i = 1; i < 5; i++) fb.rectA(o.railX + o.railW * i / 5, o.railY - 2, 1, 5, CLR.dimmer, o.railA);
  }
}
function openPose(t, over) {
  var appear = smoothstep(seg(t, 0.16, 0.50));
  var o = {
    markX: 120, markY: 38, markAlign: 'center', markA: appear * 0.9,
    countX: 120, countY: 60, countAlign: 'center', countA: appear,
    railX: 20, railY: 94, railW: 200, railA: appear
  };
  for (var k in over) o[k] = over[k];
  return o;
}

/* ================= 方案 A：粒子聚拢 ================= */
function SceneA() {
  Scene.call(this, 'A');
  var s = 991, rnd = function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  var segs = [
    [[120, 8], [156, 29]], [[156, 29], [156, 71]], [[156, 71], [120, 92]],
    [[120, 92], [84, 71]], [[84, 71], [84, 29]], [[84, 29], [120, 8]],
    [[120, 24], [104, 64]], [[120, 24], [136, 64]], [[110, 52], [130, 52]]
  ];
  var total = 0, i;
  for (i = 0; i < segs.length; i++) total += Math.hypot(segs[i][1][0] - segs[i][0][0], segs[i][1][1] - segs[i][0][1]);
  var N = 190, pts = [];
  for (var n = 0; n < N; n++) {
    var tg = total * (n + 0.5) / N, acc2 = 0, sg = segs[0], lp = 0;
    for (var q = 0; q < segs.length; q++) {
      var L = Math.hypot(segs[q][1][0] - segs[q][0][0], segs[q][1][1] - segs[q][0][1]);
      if (tg <= acc2 + L) { sg = segs[q]; lp = (tg - acc2) / L; break; }
      acc2 += L;
    }
    pts.push({
      tx: lerp(sg[0][0], sg[1][0], lp) + (rnd() - 0.5) * 1.2,
      ty: lerp(sg[0][1], sg[1][1], lp) + (rnd() - 0.5) * 1.2,
      ang: rnd() * Math.PI * 2, dist: 150 + rnd() * 140,
      delay: rnd() * 0.18, dur: 0.30 + rnd() * 0.12, bend: (rnd() - 0.5) * 36
    });
  }
  this.pts = pts;
}
SceneA.prototype = Object.create(Scene.prototype);
SceneA.prototype.draw = function (t, v) {
  var B = this.fbB, U = this.fbU, i;
  B.copy(this.bgBoot);
  this.odo.update(t, v);
  var move = smoothstep(seg(t, 0.58, 0.78));
  var pose = openPose(t, {
    markA: smoothstep(seg(t, 0.16, 0.50)) * 0.9 * (1 - move),
    countY: lerp(60, 98, move),
    countA: smoothstep(seg(t, 0.16, 0.50)) * (1 - seg(t, 1.40, 1.54)),
    railY: lerp(94, 126, move),
    railA: smoothstep(seg(t, 0.16, 0.50)) * (1 - seg(t, 0.62, 0.80))
  });
  drawOpening(B, pose, t, v, this.odo);

  var ca = { x: 120, y: 50 }, arrived = 0;
  for (i = 0; i < this.pts.length; i++) {
    var p = this.pts[i];
    var pr = clamp((t - 0.74 - p.delay) / p.dur, 0, 1);
    if (pr <= 0) continue;
    var e = easeOutCubic(pr);
    var sx = ca.x + Math.cos(p.ang) * p.dist, sy = ca.y + Math.sin(p.ang) * p.dist;
    var x = lerp(sx, p.tx, e) + Math.cos(p.ang + 1.57) * Math.sin(pr * Math.PI) * p.bend;
    var y = lerp(sy, p.ty, e) + Math.sin(p.ang + 1.57) * Math.sin(pr * Math.PI) * p.bend;
    if (pr >= 1) { arrived++; B.px(p.tx, p.ty, ACC); continue; }
    /* 拖尾用固定时间差算，快的地方长、慢的地方短，像运动模糊 */
    var pe = clamp(pr - 0.045 / p.dur, 0, 1), ee = easeOutCubic(pe);
    var x2 = lerp(sx, p.tx, ee) + Math.cos(p.ang + 1.57) * Math.sin(pe * Math.PI) * p.bend;
    var y2 = lerp(sy, p.ty, ee) + Math.sin(p.ang + 1.57) * Math.sin(pe * Math.PI) * p.bend;
    B.line(x2, y2, x, y, scale565(ACC, 0.30));
    B.px(x, y, ACC);
  }
  if (arrived > 10) B.ring(ca.x, ca.y, 24, scale565(ACC, 0.18 + 0.25 * clamp(arrived / 190, 0, 1)), 1);
  if (t > 1.28 && t < 1.48) {
    var q2 = seg(t, 1.28, 1.48);
    B.ring(ca.x, ca.y, lerp(14, 88, easeOutCubic(q2)), scale565(ACC, 1 - q2), 1);
  }

  /* ---- 首屏 ---- */
  U.copy(this.bgUi);
  drawGridFloor(U, smoothstep(seg(t, 1.44, 1.66)), null);
  drawStars(U, t, smoothstep(seg(t, 1.42, 1.60)));
  for (i = 0; i < APPS.length; i++) {
    var d0 = Math.abs(i - SEL) * 0.024;
    var ip = easeOutCubic(seg(t, 1.48 + d0, 1.72 + d0));
    drawIcon(U, i, X0 + i * (ICON_W + ICON_GAP) + (1 - ip) * (i >= SEL ? 30 : -30), ICON_TOP, ip, i === SEL, 0, 0);
  }
  drawSysBar(U, smoothstep(seg(t, 1.54, 1.70)), 0);

  var revP = easeInOutCubic(seg(t, 1.42, 1.72));
  var edge = revP * (H + 56) - 28;
  if (revP > 0 && revP < 1) {
    B.rect(0, edge - 1, W, 1, scale565(ACC, 0.9));
    B.rect(0, edge, W, 1, scale565(ACC, 0.25));
  }
  var mask = new Float32Array(H);
  for (var yy = 0; yy < H; yy++) mask[yy] = clamp((revP * (H + 56) - yy) / 56, 0, 1);
  composite(this.out, this.fbB, this.fbU, mask);
};

/* ================= 方案 B：网格成型 ================= */
function SceneB() { Scene.call(this, 'B'); }
SceneB.prototype = Object.create(Scene.prototype);
SceneB.prototype.draw = function (t, v) {
  var B = this.fbB, U = this.fbU, i;
  B.copy(this.bgBoot);
  this.odo.update(t, v);
  var appear = smoothstep(seg(t, 0.16, 0.50));
  var pose = openPose(t, {
    markX: lerp(120 - textW('AEGIS OS', 1, 4) / 2, 10, smoothstep(seg(t, 0.64, 0.88))),
    markY: lerp(38, 10, smoothstep(seg(t, 0.64, 0.88))),
    markAlign: 'left',
    markConfig: 0,
    markA: appear * 0.9 * (1 - seg(t, 1.34, 1.46)),
    countA: appear * (1 - seg(t, 1.40, 1.54))
  });
  /* 左对齐时 markX 要按左边缘算 */
  pose.markAlign = 'left';
  pose.markX = lerp(120 - textW('AEGIS OS', 1, 4) / 2, 10, smoothstep(seg(t, 0.64, 0.88)));
  drawOpening(B, pose, t, v, this.odo);

  /* 里程碑：五个小方块 + 当前阶段名，贴在标题下面 */
  var mA = smoothstep(seg(t, 0.70, 0.90));
  if (mA > 0.01) {
    var mts = [0.10, 0.34, 0.60, 0.90, 1.12];
    var names = ['NVS', 'HAL', 'SEC', 'APPS', 'UI'];
    var cur = 0;
    for (i = 0; i < mts.length; i++) if (t >= mts[i]) cur = i;
    for (i = 0; i < mts.length; i++) {
      B.rectA(10 + i * 7, 22, 4, 2, t >= mts[i] ? ACC : CLR.dimmer, mA);
    }
    text(B, names[cur] + ' OK', 10, 28, 1, CLR.dimmer, { alpha: mA });
  }

  /* 进度轨 → 桌面品红地平线 */
  var hy = 126;
  var toHor = smoothstep(seg(t, 0.62, 0.84));
  if (toHor > 0.01) {
    var hw = lerp(200, 240, toHor);
    B.rect(120 - hw / 2, hy, hw, 1, CLR.horizon);
  }
  var scanX = lerp(20, 220, clamp(v, 0, 1));
  var reveal = function (xb) {
    var xi = 120 + (xb - 120) * 40 / 49;
    return clamp((scanX - xi + 8) / 16, 0, 1);
  };
  if (t > 0.84) {
    for (var x = -200; x < 460; x += 40) {
      var pr = reveal(x);
      if (pr <= 0) continue;
      B.line(120, 86, x, hy + 9 * pr, CLR.grid);
    }
    for (var y2 = hy + 3; y2 < H; y2 += 4) B.rect(0, y2, 240, 1, scale565(CLR.grid, 0.45));
    B.rect(scanX - 1, hy - 3, 2, 7, scale565(ACC, 0.9));
    B.rect(scanX - 7, hy, 14, 1, scale565(ACC, 0.35));
  }
  drawStars(B, t, smoothstep(seg(t, 1.06, 1.32)) * 0.85);

  /* ---- 首屏 ---- */
  U.copy(this.bgUi);
  drawGridFloor(U, 1, null);
  drawStars(U, t, 0.85);
  var settled = smoothstep(seg(t, 1.44, 1.58));
  for (i = 0; i < APPS.length; i++) {
    var d0 = Math.abs(i - SEL) * 0.02;
    var ip = easeOutCubic(seg(t, 1.44 + d0, 1.68 + d0));
    drawIcon(U, i, X0 + i * (ICON_W + ICON_GAP) + (1 - ip) * 26, ICON_TOP, ip, i === SEL, 0, 0);
  }
  drawSysBar(U, settled, lerp(-26, 0, easeOutCubic(settled)));

  var mask = new Float32Array(H);
  var bodyA = smoothstep(seg(t, 1.42, 1.62));
  for (var yy = 0; yy < H; yy++) mask[yy] = yy < 26 ? settled : bodyA;
  composite(this.out, this.fbB, this.fbU, mask);
};

/* ================= 方案 C：环形装配 ================= */
function SceneC() { Scene.call(this, 'C'); }
SceneC.prototype = Object.create(Scene.prototype);
SceneC.prototype.draw = function (t, v) {
  var B = this.fbB, U = this.fbU, i;
  B.copy(this.bgBoot);
  this.odo.update(t, v);
  var cx = 120, cy = 68;
  var appear = smoothstep(seg(t, 0.16, 0.50));
  var pose = openPose(t, {
    countY: 60,
    countA: appear * (1 - seg(t, 1.40, 1.54)),
    markA: appear * 0.9 * (1 - seg(t, 0.80, 0.96)),
    railA: appear * (1 - seg(t, 0.76, 0.92))
  });
  drawOpening(B, pose, t, v, this.odo);

  var ringOn = smoothstep(seg(t, 0.74, 0.92));
  var gap = smoothstep(seg(t, 1.20, 1.34));
  var r1 = lerp(60, 34, gap), r2 = lerp(66, 38, gap);
  if (ringOn > 0) {
    for (i = 0; i < 12; i++) {
      var a = i / 12 * Math.PI * 2 - Math.PI / 2;
      var lit = (((i / 12) - v) <= 0.02);
      B.rectA(cx + Math.cos(a) * r2 - 0.5, cy + Math.sin(a) * r2 - 0.5, 2, 2, lit ? ACC : CLR.dimmer, ringOn);
    }
    B.ring(cx, cy, r2, scale565(CLR.dim, 0.55), 1);
    var a0 = -Math.PI / 2, a1 = a0 + Math.PI * 2 * clamp(v, 0, 1);
    B.arc(cx, cy, r1, a0, a1, ACC, 1);
    for (var j = 1; j <= 7; j++) {
      B.arc(cx, cy, r1, a1 - j * 0.08, a1 - (j - 1) * 0.08, scale565(ACC, 0.85 - j * 0.1), 1);
    }
    B.disc(cx + Math.cos(a1) * r1, cy + Math.sin(a1) * r1, 1.6, CLR.white);
    var wA = smoothstep(seg(t, 0.90, 1.00)) * (1 - smoothstep(seg(t, 1.16, 1.28)));
    if (wA > 0.01) {
      for (var q = 0; q < 9; q++) {
        var aa = a1 - q * 0.036;
        B.line(cx, cy, cx + Math.cos(aa) * r1, cy + Math.sin(aa) * r1, scale565(CLR.grid, 0.45 * wA));
      }
    }
  }
  if (t > 1.32 && t < 1.52) {
    var q2 = seg(t, 1.32, 1.52);
    B.ring(cx, cy, lerp(34, 98, easeOutCubic(q2)), scale565(ACC, 1 - q2), 1);
  }

  /* ---- 首屏 ---- */
  U.copy(this.bgUi);
  drawGridFloor(U, 1, null);
  drawStars(U, t, 1);
  var iconP = easeOutCubic(seg(t, 1.44, 1.70));
  for (i = 0; i < APPS.length; i++) {
    drawIcon(U, i, X0 + i * (ICON_W + ICON_GAP), ICON_TOP, iconP, i === SEL, 0, 0);
  }
  drawSysBar(U, smoothstep(seg(t, 1.48, 1.66)), 0);

  var R = lerp(34, 178, easeInOutCubic(seg(t, 1.40, 1.74)));
  if (R < 178) B.ring(cx, cy, R, scale565(ACC, 0.8), 1);
  var mask = function (x, y) { return clamp((R - Math.hypot(x - cx, y - cy)) / 16, 0, 1); };
  composite(this.out, this.fbB, this.fbU, mask);
};

/* ================= 方案 D：排版上升 ================= */
function SceneD() { Scene.call(this, 'D'); }
SceneD.prototype = Object.create(Scene.prototype);
SceneD.prototype.draw = function (t, v) {
  var B = this.fbB, U = this.fbU, i;
  B.copy(this.bgBoot);
  this.odo.update(t, v);
  var up = smoothstep(seg(t, 0.62, 0.86));
  var pose = openPose(t, {
    markY: lerp(38, 10, up),
    markA: smoothstep(seg(t, 0.16, 0.50)) * 0.9 * (1 - up),
    countY: lerp(60, 16, up),
    countA: smoothstep(seg(t, 0.16, 0.50)) * (1 - seg(t, 1.40, 1.54)),
    railY: lerp(94, 112, up),
    railA: smoothstep(seg(t, 0.16, 0.50)) * (1 - seg(t, 0.64, 0.76))
  });
  drawOpening(B, pose, t, v, this.odo);

  /* 巨型字标逐字升起 */
  var word = 'AEGIS', sc = 4, adv = (CH_W + 1) * sc + 3;
  var wW = word.length * adv - sc - 3, bx = Math.round(120 - wW / 2);
  for (i = 0; i < word.length; i++) {
    var t0 = 0.68 + i * 0.06;
    var pr = easeOutCubic(seg(t, t0, t0 + 0.32));
    var leave = easeInCubic(seg(t, 1.44 + (word.length - 1 - i) * 0.028, 1.58 + (word.length - 1 - i) * 0.028));
    var y = lerp(150, 62, pr) - leave * 92;
    if (y > 118 || y < -30) continue;
    var y0 = B.cy0, y1 = B.cy1;
    B.setClip(0, 0, W, 118);
    text(B, word.charAt(i), bx + i * adv, Math.round(y), sc, CLR.fg, {});
    B.setClip(0, y0, W, y1);
  }
  var ulP = easeOutCubic(seg(t, 1.06, 1.30));
  if (ulP > 0) B.rect(120 - (wW + 24) * ulP / 2, 98, (wW + 24) * ulP, 1, scale565(ACC, 0.75));
  text(B, 'OS', 232, 62, 1, CLR.dim, { align: 'right', tr: 2, alpha: smoothstep(seg(t, 1.10, 1.26)) * (1 - seg(t, 1.44, 1.54)) });

  /* ---- 首屏：图标从同一条基线升入 ---- */
  U.copy(this.bgUi);
  drawGridFloor(U, smoothstep(seg(t, 1.46, 1.66)), null);
  drawStars(U, t, smoothstep(seg(t, 1.46, 1.62)));
  for (i = 0; i < APPS.length; i++) {
    var d0 = Math.abs(i - SEL) * 0.022;
    var ip = easeOutCubic(seg(t, 1.44 + d0, 1.70 + d0));
    drawIcon(U, i, X0 + i * (ICON_W + ICON_GAP), ICON_TOP + (1 - ip) * 62, ip, i === SEL, 0, 0);
  }
  drawSysBar(U, smoothstep(seg(t, 1.56, 1.72)), 0);

  var mask = new Float32Array(H);
  var bodyA = smoothstep(seg(t, 1.44, 1.64));
  for (var yy = 0; yy < H; yy++) mask[yy] = yy < 26 ? smoothstep(seg(t, 1.56, 1.72)) : bodyA;
  composite(this.out, this.fbB, this.fbU, mask);
};

var SCENES = { A: SceneA, B: SceneB, C: SceneC, D: SceneD };
