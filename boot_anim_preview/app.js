'use strict';

var NOTES = {
  A: {
    name: '粒子聚拢 · AEGIS 徽标成形',
    tag: '最"重"',
    lead: '190 颗粒子从屏幕外沿沿曲线收拢，聚成盾形徽标；锁定瞬间一圈冲击波扩散，接着自上而下八条带扫过揭幕，图标跟着落位。',
    impl: '把 <code>app_launcher.cpp:56</code> 注释掉的 boot_anim() 换成一个静态粒子数组（190×12B ≈ 2.3KB 放 .bss，零动态分配），逐帧画进已有的 240×109 画布后 pushSprite；最后一帧直接就是桌面首帧。',
    cost: '最重的方案：每帧 190 条 ≤40px 短线 + 1 个环 ≈ 3~5ms 绘制，加上 10.4ms 推屏 → 建议锁 30fps。'
  },
  B: {
    name: '网格成型 · 蓝图扫描',
    tag: '最连贯',
    lead: '进度轨直接演变成桌面那条品红地平线，一个扫描头从左走到右，走过的地方落下透视地板线；顶栏先落、图标随后滑入。开机动画画出来的就是桌面背景本身。',
    impl: 'boot_anim() 里只画 1 条地平线 + 16 条透视线，坐标直接照抄 <code>menu.cpp:361-380</code>，收尾时桌面接管时网格没动过，等于没有转场。',
    cost: '每帧约 20 条直线 + 8 个图元 ≈ 1ms 以内，成本几乎全在推屏上。'
  },
  C: {
    name: '环形装配 · 仪表收环',
    tag: '最"设备感"',
    lead: '主弧本身就是进度条，读数在圆心；副环 12 个刻度随弧头点亮，雷达楔形扫一圈半；最后圆环收到半径 34 —— 正好等于桌面选中图标的光晕，再以它为中心圆形展开。',
    impl: 'boot_anim() 里用一张 64 项定点 sin 表画弧（无浮点三角函数），圆心取 (120,70)，就是 Launcher 选中图标的中心；收尾的 iris 展开直接从这个圆长出去。',
    cost: '每帧 2 条弧（约 330 px）+ 12 个刻度 + 9 条雷达线 ≈ 1.5ms。'
  },
  D: {
    name: '排版上升 · 字标即仪表',
    tag: '最"省"',
    lead: '计数器升到顶部当读数，巨型 AEGIS 逐字从下方顶上来，细线一横拉出；收尾时字标逐字上飞出画，图标从同一条基线升进同样的槽位 —— 全程没有遮盖、没有闪白。',
    impl: 'boot_anim() 里只有 fillRect + 位图字（A~Z 0~9 点阵约 700B 字模，编译期常量），无粒子无弧线，是四个里 CPU 最省的。',
    cost: '每帧 5 个 4× 字块 + 2 条线 ≈ 0.5ms，可以试 60fps。'
  }
};

var scenes = {};
var activeId = 'A';
var mode = 'single';
var clock = 0;
var playing = true;
var speed = 1;
var fps30 = false;
var loop = true;
var lastNow = 0;
var costMs = 0;

var stageEl, hudEl, tabsEl, noteEl;

window.onerror = function (msg) {
  var el = document.getElementById('hud');
  if (el) el.innerHTML = '<b style="color:#ff6b6b">脚本错误：' + msg + '</b>';
};

function buildStage() {
  stageEl = document.getElementById('stage');
  ['A', 'B', 'C', 'D'].forEach(function (id) {
    var fig = document.createElement('figure');
    fig.dataset.s = id;
    var cv = document.createElement('canvas');
    cv.className = 'scr';
    cv.width = W; cv.height = H;
    fig.appendChild(cv);
    var cap = document.createElement('figcaption');
    cap.innerHTML = '<b>' + id + '</b> · ' + NOTES[id].name;
    fig.appendChild(cap);
    stageEl.appendChild(fig);

    var sc = new SCENES[id]();
    sc.view = makeView(cv);
    sc.fig = fig;
    scenes[id] = sc;
  });
}

function buildTabs() {
  tabsEl = document.getElementById('tabs');
  var items = [['A', 'A 粒子'], ['B', 'B 网格'], ['C', 'C 环形'], ['D', 'D 排版'], ['ALL', '并排对比']];
  items.forEach(function (it) {
    var b = document.createElement('button');
    b.className = 'tab' + (it[0] === 'A' ? ' on' : '');
    b.dataset.k = it[0];
    b.innerHTML = it[0] === 'ALL' ? it[1] : '<b>' + it[0] + '</b>' + it[1].slice(2);
    b.onclick = function () { setMode(it[0]); };
    tabsEl.appendChild(b);
  });
}

function setMode(k) {
  if (k === 'ALL') {
    mode = 'compare';
    stageEl.dataset.mode = 'compare';
  } else {
    mode = 'single';
    activeId = k;
    stageEl.dataset.mode = 'single';
  }
  Array.prototype.forEach.call(tabsEl.children, function (b) {
    b.classList.toggle('on', b.dataset.k === (mode === 'compare' ? 'ALL' : activeId));
  });
  ['A', 'B', 'C', 'D'].forEach(function (id) {
    scenes[id].fig.classList.toggle('on', id === activeId);
  });
  renderNote();
  render(clock);
}

function renderNote() {
  var id = mode === 'compare' ? activeId : activeId;
  var n = NOTES[id];
  var html = '<div class="card"><h2>' + id + ' · ' + n.name + '<span class="tag">' + n.tag + '</span></h2>' +
    '<p class="lead">' + n.lead + '</p>' +
    '<div class="impl"><b>固件里怎么实现 / 挂在哪一步：</b><br>' + n.impl + '</div>' +
    '<div class="cost">' + n.cost + '</div></div>';
  if (mode === 'compare') {
    html = '<div class="card"><h3>并排对比</h3><p class="lead">四个方案共用同一套开头与同一时间轴，可以直接比"开头之后的节奏"和"接首屏的那一下"。点上面的方案标签看单独的实尺度和实现说明。</p></div>' + html;
  }
  noteEl.innerHTML = html;
}

function buildAccent() {
  var el = document.getElementById('acc');
  ACCENTS.forEach(function (a, i) {
    var d = document.createElement('div');
    d.className = 'sw' + (i === 0 ? ' on' : '');
    d.title = a.n;
    d.style.background = 'rgb(' + (cr(a.c) * 255 / 31 | 0) + ',' + (cg(a.c) * 255 / 63 | 0) + ',' + (cb(a.c) * 255 / 31 | 0) + ')';
    d.onclick = function () {
      uiAccent = i; ACC = a.c;
      Array.prototype.forEach.call(el.children, function (x) { x.classList.remove('on'); });
      d.classList.add('on');
      resetAll();
      render(clock);
    };
    el.appendChild(d);
  });
}

function resetAll() {
  clock = 0;
  ['A', 'B', 'C', 'D'].forEach(function (id) { scenes[id].reset(); });
}

function phaseName(t) {
  if (t < 0.10) return '熄屏';
  if (t < 0.58) return '背光渐亮';
  if (t < 0.62) return '开头：浮出';
  if (t < T_DONE) return '主体';
  if (t < T_END) return '接首屏';
  return '首屏';
}

function render(t) {
  var v = counterV(t);
  var bl = backlight(t);
  var list = mode === 'compare' ? ['A', 'B', 'C', 'D'] : [activeId];
  var t0 = performance.now();
  list.forEach(function (id) {
    var sc = scenes[id];
    sc.draw(t, v);
    blit(sc.out, sc.view, bl);
  });
  costMs = performance.now() - t0;

  var pct = (bl * 100).toFixed(0);
  hudEl.innerHTML =
    '<span>t <b>' + t.toFixed(3) + 's</b></span>' +
    '<span>计数 <b>' + fmt5(v) + '</b></span>' +
    '<span class="bl">背光 <b>' + pct + '%</b><span class="blbar"><i style="width:' + pct + '%"></i></span></span>' +
    '<span>阶段 <b>' + phaseName(t) + '</b></span>' +
    '<span>本机渲染 <b>' + costMs.toFixed(2) + 'ms</b>/帧' + (mode === 'compare' ? '（4 路）' : '') + '</span>';
}

function tick(now) {
  requestAnimationFrame(tick);
  if (!lastNow) lastNow = now;
  var d = (now - lastNow) / 1000;
  lastNow = now;
  if (d > 0.12) d = 0.12;
  if (playing) clock += d * speed;
  if (clock > T_END + 0.85) {
    if (loop) resetAll();
    else { clock = T_END + 0.85; playing = false; syncBtn(); }
  }
  var t = fps30 ? Math.floor(clock * 30) / 30 : clock;
  render(t);
}

function syncBtn() {
  document.getElementById('btnPlay').textContent = playing ? '暂停' : '播放';
}

function init() {
  buildStage();
  buildTabs();
  buildAccent();
  noteEl = document.getElementById('note');
  hudEl = document.getElementById('hud');

  var q = new URLSearchParams(location.search);
  var s = (q.get('s') || 'A').toUpperCase();
  if (s === 'ALL' || s === 'COMPARE') setMode('ALL'); else setMode(NOTES[s] ? s : 'A');

  document.getElementById('btnPlay').onclick = function () { playing = !playing; syncBtn(); };
  document.getElementById('btnReplay').onclick = function () { resetAll(); playing = true; syncBtn(); };
  document.getElementById('btnStep').onclick = function () {
    playing = false; syncBtn();
    clock = Math.min(T_END + 0.85, clock + 1 / 60);
    render(fps30 ? Math.floor(clock * 30) / 30 : clock);
  };
  document.getElementById('speed').onchange = function (e) { speed = parseFloat(e.target.value); };
  document.getElementById('fps30').onchange = function (e) { fps30 = e.target.checked; };
  document.getElementById('loop').onchange = function (e) { loop = e.target.checked; };
  window.addEventListener('keydown', function (e) {
    if (e.code === 'Space') { e.preventDefault(); playing = !playing; syncBtn(); }
    else if (e.code === 'KeyR') { resetAll(); playing = true; syncBtn(); }
    else if (e.code === 'ArrowRight') { playing = false; syncBtn(); clock = Math.min(T_END + 0.85, clock + 1 / 60); }
    else if (e.code === 'Digit1') setMode('A');
    else if (e.code === 'Digit2') setMode('B');
    else if (e.code === 'Digit3') setMode('C');
    else if (e.code === 'Digit4') setMode('D');
    else if (e.code === 'Digit5') setMode('ALL');
  });
  requestAnimationFrame(tick);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
