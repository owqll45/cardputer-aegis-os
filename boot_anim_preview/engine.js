/*
 * 240x135 / RGB565 像素级渲染内核
 * 所有颜色先量化成 565 再存，和真机 SPRITE 缓冲一致；亮度按背光 PWM 占空比做乘算。
 */
'use strict';

var W = 240, H = 135;

function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function lerp(a, b, t) { return a + (b - a) * t; }
function smoothstep(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }
function easeOutCubic(t) { t = clamp(t, 0, 1); var u = 1 - t; return 1 - u * u * u; }
function easeInCubic(t) { t = clamp(t, 0, 1); return t * t * t; }
function easeInOutCubic(t) { t = clamp(t, 0, 1); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
function easeOutQuint(t) { t = clamp(t, 0, 1); return 1 - Math.pow(1 - t, 5); }
function easeOutBack(t, k) { t = clamp(t, 0, 1); if (k == null) k = 1.1; var u = t - 1; return 1 + (k + 1) * u * u * u + k * u * u; }
function seg(t, a, b) { return clamp((t - a) / (b - a), 0, 1); }

/* ---------- RGB565 ---------- */
function C(r, g, b) {
  r = clamp(Math.round(r), 0, 255); g = clamp(Math.round(g), 0, 255); b = clamp(Math.round(b), 0, 255);
  return ((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3);
}
function cr(c) { return (c >> 11) & 31; }
function cg(c) { return (c >> 5) & 63; }
function cb(c) { return c & 31; }
function scale565(c, f) {
  return (clamp(Math.round(cr(c) * f), 0, 31) << 11) |
         (clamp(Math.round(cg(c) * f), 0, 63) << 5) |
          clamp(Math.round(cb(c) * f), 0, 31);
}
function mix565(a, b, t) {
  if (t <= 0) return a; if (t >= 1) return b;
  return (Math.round(lerp(cr(a), cr(b), t)) << 11) |
         (Math.round(lerp(cg(a), cg(b), t)) << 5) |
          Math.round(lerp(cb(a), cb(b), t));
}

/* ---------- 帧缓冲 ---------- */
function Frame() { this.p = new Uint16Array(W * H); this.cx0 = 0; this.cy0 = 0; this.cx1 = W; this.cy1 = H; }
Frame.prototype.clear = function (c) { this.p.fill(c); };
Frame.prototype.copy = function (o) { this.p.set(o.p); };
Frame.prototype.setClip = function (x0, y0, x1, y1) {
  this.cx0 = Math.max(0, Math.round(x0)); this.cy0 = Math.max(0, Math.round(y0));
  this.cx1 = Math.min(W, Math.round(x1)); this.cy1 = Math.min(H, Math.round(y1));
};
Frame.prototype.resetClip = function () { this.cx0 = 0; this.cy0 = 0; this.cx1 = W; this.cy1 = H; };
Frame.prototype.px = function (x, y, c) {
  x = x | 0; y = y | 0;
  if (x < this.cx0 || x >= this.cx1 || y < this.cy0 || y >= this.cy1) return;
  this.p[y * W + x] = c;
};
Frame.prototype.pxA = function (x, y, c, a) {
  x = x | 0; y = y | 0;
  if (x < this.cx0 || x >= this.cx1 || y < this.cy0 || y >= this.cy1) return;
  var i = y * W + x; this.p[i] = mix565(this.p[i], c, a);
};
Frame.prototype.rect = function (x, y, w, h, c) {
  var x0 = Math.max(this.cx0, Math.round(x)), y0 = Math.max(this.cy0, Math.round(y));
  var x1 = Math.min(this.cx1, Math.round(x + w)), y1 = Math.min(this.cy1, Math.round(y + h));
  if (x1 <= x0 || y1 <= y0) return;
  for (var yy = y0; yy < y1; yy++) this.p.fill(c, yy * W + x0, yy * W + x1);
};
Frame.prototype.rectA = function (x, y, w, h, c, a) {
  if (a <= 0) return;
  if (a >= 1) return this.rect(x, y, w, h, c);
  var x0 = Math.max(this.cx0, Math.round(x)), y0 = Math.max(this.cy0, Math.round(y));
  var x1 = Math.min(this.cx1, Math.round(x + w)), y1 = Math.min(this.cy1, Math.round(y + h));
  for (var yy = y0; yy < y1; yy++) {
    var o = yy * W;
    for (var xx = x0; xx < x1; xx++) this.p[o + xx] = mix565(this.p[o + xx], c, a);
  }
};
Frame.prototype.hline = function (x, y, w, c) { this.rect(x, y, w, 1, c); };
Frame.prototype.vline = function (x, y, h, c) { this.rect(x, y, 1, h, c); };
Frame.prototype.line = function (x0, y0, x1, y1, c) {
  x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
  var dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
  var sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1, e = dx - dy;
  for (var i = 0; i < 4000; i++) {
    this.px(x0, y0, c);
    if (x0 === x1 && y0 === y1) break;
    var e2 = 2 * e;
    if (e2 > -dy) { e -= dy; x0 += sx; }
    if (e2 < dx) { e += dx; y0 += sy; }
  }
};
Frame.prototype.disc = function (cx, cy, r, c) {
  if (r < 0.5) { this.px(cx, cy, c); return; }
  for (var dy = -r; dy <= r; dy++) {
    var dx = Math.sqrt(Math.max(0, r * r - dy * dy));
    this.rect(cx - dx, cy + dy, dx * 2 + 1, 1, c);
  }
};
Frame.prototype.ring = function (cx, cy, r, c, w) {
  w = w || 1;
  for (var i = 0; i < w; i++) {
    var rr = r - i, n = Math.max(12, Math.ceil(rr * 6.3));
    for (var k = 0; k < n; k++) {
      var a = k / n * Math.PI * 2;
      this.px(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, c);
    }
  }
};
/* 角度制弧线：0 = 3 点钟，顺时针（屏幕 y 向下） */
Frame.prototype.arc = function (cx, cy, r, a0, a1, c, w) {
  w = w || 1;
  var len = Math.abs(a1 - a0);
  if (len < 0.001) return;
  var n = Math.max(6, Math.ceil(r * len * 1.7));
  var step = (a1 - a0) / n;
  for (var i = 0; i <= n; i++) {
    var a = a0 + step * i;
    var x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
    if (w <= 1) this.px(x, y, c);
    else this.rect(x - w / 2 + 0.5, y - w / 2 + 0.5, w, w, c);
  }
};
Frame.prototype.roundRect = function (x, y, w, h, r, c) {
  x = Math.round(x); y = Math.round(y); r = Math.round(r);
  if (w <= 0 || h <= 0) return;
  this.rect(x + r, y, w - 2 * r, h, c);
  this.rect(x, y + r, r, h - 2 * r, c);
  this.rect(x + w - r, y + r, r, h - 2 * r, c);
  for (var j = 0; j <= r; j++) {
    var dx = Math.round(Math.sqrt(Math.max(0, r * r - j * j)));
    this.rect(x + r - dx, y + r - j, dx, 1, c);
    this.rect(x + w - r, y + r - j, dx, 1, c);
    this.rect(x + r - dx, y + h - r + j - 1, dx, 1, c);
    this.rect(x + w - r, y + h - r + j - 1, dx, 1, c);
  }
};

Frame.prototype.roundRectA = function (x, y, w, h, r, c, a) {
  if (a <= 0.01) return;
  if (a >= 1) return this.roundRect(x, y, w, h, r, c);
  x = Math.round(x); y = Math.round(y); r = Math.round(r);
  this.rectA(x + r, y, w - 2 * r, h, c, a);
  this.rectA(x, y + r, r, h - 2 * r, c, a);
  this.rectA(x + w - r, y + r, r, h - 2 * r, c, a);
  for (var j = 0; j <= r; j++) {
    var dx = Math.round(Math.sqrt(Math.max(0, r * r - j * j)));
    this.rectA(x + r - dx, y + r - j, dx, 1, c, a);
    this.rectA(x + w - r, y + r - j, dx, 1, c, a);
    this.rectA(x + r - dx, y + h - r + j - 1, dx, 1, c, a);
    this.rectA(x + w - r, y + h - r + j - 1, dx, 1, c, a);
  }
};

/* ---------- 5x7 点阵字体 ---------- */
var FONT_SRC = {
  '0': '01110/10001/10011/10101/11001/10001/01110',
  '1': '00100/01100/00100/00100/00100/00100/01110',
  '2': '01110/10001/00001/00010/00100/01000/11111',
  '3': '11111/00010/00100/00010/00001/10001/01110',
  '4': '00010/00110/01010/10010/11111/00010/00010',
  '5': '11111/10000/11110/00001/00001/10001/01110',
  '6': '00110/01000/10000/11110/10001/10001/01110',
  '7': '11111/00001/00010/00100/01000/01000/01000',
  '8': '01110/10001/10001/01110/10001/10001/01110',
  '9': '01110/10001/10001/01111/00001/00010/01100',
  'A': '01110/10001/10001/11111/10001/10001/10001',
  'B': '11110/10001/10001/11110/10001/10001/11110',
  'C': '01110/10001/10000/10000/10000/10001/01110',
  'D': '11100/10010/10001/10001/10001/10010/11100',
  'E': '11111/10000/10000/11110/10000/10000/11111',
  'F': '11111/10000/10000/11110/10000/10000/10000',
  'G': '01110/10001/10000/10111/10001/10001/01111',
  'H': '10001/10001/10001/11111/10001/10001/10001',
  'I': '01110/00100/00100/00100/00100/00100/01110',
  'J': '00111/00010/00010/00010/00010/10010/01100',
  'K': '10001/10010/10100/11000/10100/10010/10001',
  'L': '10000/10000/10000/10000/10000/10000/11111',
  'M': '10001/11011/10101/10101/10001/10001/10001',
  'N': '10001/11001/10101/10011/10001/10001/10001',
  'O': '01110/10001/10001/10001/10001/10001/01110',
  'P': '11110/10001/10001/11110/10000/10000/10000',
  'Q': '01110/10001/10001/10001/10101/10010/01101',
  'R': '11110/10001/10001/11110/10100/10010/10001',
  'S': '01111/10000/10000/01110/00001/00001/11110',
  'T': '11111/00100/00100/00100/00100/00100/00100',
  'U': '10001/10001/10001/10001/10001/10001/01110',
  'V': '10001/10001/10001/10001/10001/01010/00100',
  'W': '10001/10001/10001/10101/10101/11011/10001',
  'X': '10001/01010/00100/00100/00100/01010/10001',
  'Y': '10001/01010/00100/00100/00100/00100/00100',
  'Z': '11111/00001/00010/00100/01000/10000/11111',
  '.': '00000/00000/00000/00000/00000/01100/01100',
  ':': '00000/01100/01100/00000/01100/01100/00000',
  '-': '00000/00000/00000/11111/00000/00000/00000',
  '+': '00000/00100/00100/11111/00100/00100/00000',
  '/': '00001/00010/00010/00100/01000/01000/10000',
  ' ': '00000/00000/00000/00000/00000/00000/00000'
};
var FONT = (function () {
  var o = {};
  for (var k in FONT_SRC) o[k] = FONT_SRC[k].split('/');
  return o;
})();

var CH_W = 5, CH_H = 7, CH_ADV = 6;
function glyph(ch) { return FONT[ch] || FONT[' ']; }
function textW(s, sc, tr) {
  tr = tr || 0;
  return s.length * ((CH_W + 1) * sc + tr) - sc - tr;
}
/* opts: {align:'left'|'center'|'right', tr, alpha, sc} */
function text(fb, s, x, y, sc, col, opts) {
  opts = opts || {};
  var tr = opts.tr || 0, alpha = opts.alpha == null ? 1 : opts.alpha;
  if (alpha <= 0.01) return;
  sc = sc || 1;
  var w = textW(s, sc, tr), cx = Math.round(x);
  if (opts.align === 'center') cx = Math.round(x - w / 2);
  else if (opts.align === 'right') cx = Math.round(x - w);
  var adv = (CH_W + 1) * sc + tr;
  for (var i = 0; i < s.length; i++) {
    var g = glyph(s.charAt(i).toUpperCase());
    for (var r = 0; r < CH_H; r++) {
      var row = g[r];
      for (var c = 0; c < CH_W; c++) {
        if (row.charAt(c) !== '1') continue;
        if (sc === 1) {
          if (alpha >= 1) fb.px(cx + c, y + r, col); else fb.pxA(cx + c, y + r, col, alpha);
        } else {
          if (alpha >= 1) fb.rect(cx + c * sc, y + r * sc, sc, sc, col);
          else fb.rectA(cx + c * sc, y + r * sc, sc, sc, col, alpha);
        }
      }
    }
    cx += adv;
  }
}

/* ---------- 输出到 canvas（含背光乘算） ---------- */
var LUT = (function () {
  var l = new Uint32Array(65536);
  for (var c = 0; c < 65536; c++) {
    var r = ((c >> 11) & 31) * 255 / 31 | 0;
    var g = ((c >> 5) & 63) * 255 / 63 | 0;
    var b = (c & 31) * 255 / 31 | 0;
    l[c] = (255 << 24) | (b << 16) | (g << 8) | r;
  }
  return l;
})();

function makeView(canvas) {
  var ctx = canvas.getContext('2d', { alpha: false });
  var img = ctx.createImageData(W, H);
  return { canvas: canvas, ctx: ctx, img: img, u32: new Uint32Array(img.data.buffer) };
}
function blit(fb, view, bright) {
  var src = fb.p, dst = view.u32, lut = LUT, n = W * H, i;
  if (bright >= 0.999) {
    for (i = 0; i < n; i++) dst[i] = lut[src[i]];
  } else if (bright <= 0.001) {
    for (i = 0; i < n; i++) dst[i] = 0xff000000;
  } else {
    var k = bright * 256 | 0;
    for (i = 0; i < n; i++) {
      var v = lut[src[i]];
      dst[i] = 0xff000000 | (((v >> 16 & 255) * k >> 8) << 16) | (((v >> 8 & 255) * k >> 8) << 8) | ((v & 255) * k >> 8);
    }
  }
  view.ctx.putImageData(view.img, 0, 0);
}
