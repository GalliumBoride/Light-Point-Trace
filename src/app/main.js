// 光点法边界追踪 — 网页版主程序.
// 流程: ① 光路 → ② 晶体取向 → ③ 太阳高度 (任一改动自动重算) → 图 (天空 / 取向平面 / 3D 抬升) → 右栏解读.
// 计算在 Worker 里 (每条光路: 天球 + 取向平面两个 Worker 并行), 分段回传: 弧 → 取向平面 → 末端点 → 连线.

import { EnginePool } from './pool.js';
import { Renderer, PLOT_THEMES, lensNames, fovMax, oriArea, css, lensTag, skyColorIndex, ISO_COL } from './render.js';
import { CrystalPreview } from './crystal.js';
import { parsePaths, modeParams } from '../engine/formlogic.js';
import { apexDegFromMiller, millerFromApexDeg, setSun, setIndex, axesMeta, isPyramidFace, LP, SqK } from '../engine/lp.js';
import { apSupports } from '../engine/aperture.js';
import { term, famInfo, skyName, epLabel, EP_KINDS } from './terms.js';
import { classifyPath, classifyExternal } from '../engine/classify.js';
import { kappaStats } from '../engine/kappa.js';
import { createTour } from './tour.js';
import { PRESETS } from './presets.js';
import { initGlossary } from './glossary.js';
import { View3D, KIND3D } from './view3d.js';
import { ruledGroupKey } from './sphere3d.js';
import { SphereView } from './sphere3d.js';
import { TorusView } from './torus3d.js';
import { Dof3View } from './dof3view.js';
import { t as tr, L, LANGS, setLang, detectLang, applyI18n } from './i18n.js';

/* global WORKER_SRC */

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const STORE_KEY = 'lightpoint-trace/v2';

const DEFAULTS = {
  view: 0, path: '3-1-5', sun: 10, partial: false, mode: 0, fixed: 90,
  apexMode: 0, apexUp: 56.0, apexLo: 56.0, upA: 1, upB: 1, loA: 1, loB: 1,
  real: false, dist: [1, 1, 1, 1, 1, 1], h: 1,
  hU: 0.5, hL: 0.5,                                // 锥晶: 柱身上下两段截头锥的高 (同 h 的单位)
  lens: 2, az: 0, el: 10, fov: 180,
  xw: 360, yw: 360, xc: 180, yc: 180,
  arcs: true, mc: true, lines: true, endpoints: true, sym: false,
  dots: false,                                     // 线上的采样点 (边界点 / 根点): 默认不画, 只画线; 关了连线时照样画点
  lineW: 2, mcSize: 1, checked: [], introDone: false, tab: 'setup', moreOpen: false,
  kz: 1.6, liftRef: 'auto', drops: true, lang: '', langPicked: false, tourSeen: false, zenHalf: false, hlFull: true, liftBase: 'flat', nIce: 1.31, cryPyr: false,
  iso: false, isoW: 'fresnel', isoLv: '', oriTorus: false,
  mdCircle: true,                                 // 最小偏向圆 (以太阳为心、过最小偏向点的虚线圆)
  mdShow: true,                                   // 最小偏向点 (准星、圆、末端点表里那几行)
  kappa: false,                                   // 凹凸度着色: 线按测地曲率 κg 上色
  sunR: 0,                                        // 太阳视半径° (0 = 点太阳; > 0 时边界画成半影带, 见 engine/sunsize.js)
  range: false, fixed2: 75,                       // 三自由度: 第三个角放开到 [fixed, fixed2] (板晶: 摆幅 0–fixed2)
  ruled: false, ruledSel: [],                     // 天球视图的直纹曲面; 2DOF 时画哪些边界 (族键)
  ruledA: [0.55, 0.35], ruledShow: [true, true], // 可达 / 不可达两部分的不透明度与显示 (默认同窗体)
};

const S = (() => {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (e) { saved = {}; }
  const s = { ...DEFAULTS, ...saved };
  if (!Array.isArray(s.dist) || s.dist.length !== 6) s.dist = DEFAULTS.dist.slice();
  s.checked = new Set(Array.isArray(s.checked) ? s.checked : []);
  s.probe = null; s.hoverEp = null;
  return s;
})();

let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const o = { ...S, checked: [...S.checked] };
      delete o.probe; delete o.hoverEp;
      localStorage.setItem(STORE_KEY, JSON.stringify(o));
    } catch (e) { /* 隐私模式等: 不记忆即可 */ }
  }, 250);
}

// 取向模式: 固定角的符号与范围; 名称、说明、标签在语言文件 modes[i] 里
const MODE_META = [{ sym: 'ζ', min: 0, max: 180 }, { sym: '', min: 0, max: 180 }, { sym: 'roll', min: 0, max: 360 }, { sym: 'roll', min: 0, max: 360 }];
const modeInfo = i => ({ ...MODE_META[i], ...L().modes[i] });

// ============================================================ 引擎 / 渲染
const pool = new EnginePool(WORKER_SRC);
const renderer = new Renderer($('cv'));
const view3d = new View3D($('cv3'), $('cv3o'));
const sphere = new SphereView($('cv4'), $('cv4o'));     // 视图 3: 从球外旁观天球
sphere.onHover = h => readout3d(h);
const torus = new TorusView($('cv5'), $('cv5o'));     // 视图 1 的另一种样子: 取向平面卷成环面
torus.onHover = h => { if (torusOn()) readoutOri(h ? h.x : null, h ? h.y : null); };
torus.onPick = (x, y) => probeDeg(x, y);
const torusOn = () => S.view === 1 && S.oriTorus && !d3On();
const d3view = new Dof3View($('cv6'), $('cv6o'), 'space');     // 三自由度的取向空间 (视图 1) / 抬升 (视图 2)
const d3On = () => !!(R && R.params.dof3);
const d3ViewOn = () => d3On() && (S.view === 1 || S.view === 2);
view3d.kz = S.kz;
view3d.base = S.liftBase === 'sphere' ? 'sphere' : 'flat';
view3d.onHover = h => readout3d(h);
S.lang = setLang(S.langPicked ? detectLang(S.lang) : 'en');   // 默认英文; 只有访客自己在菜单里选过才记住
const glossary = initGlossary();
const crystal = new CrystalPreview($('cvCrystal'), f => appendFace(f));
const realCry = new CrystalPreview($('cvReal'), null);   // 「真实晶体尺寸」里只展示的那块晶体
let R = null, Rnext = null;
LP.zenHalf = S.mode === 3 && S.zenHalf;
let lastAxes = modeParams(S.mode, S.fixed).om + '|' + LP.zenHalf;   // 取向平面的轴 (模式 + ζ 范围) 变了就回到全图
let dragging = false;

const theme = () => PLOT_THEMES.paper;           // 白底 + matplotlib 配色

// ============================================================ 输入: 光路
const FACE_KIND = f => (f === 1 ? tr('face.top') : f === 2 ? tr('face.bottom') : f >= 3 && f <= 8 ? tr('face.prism')
  : f >= 13 && f <= 18 ? tr('face.upper') : f >= 23 && f <= 28 ? tr('face.lower') : null);

function renderChain() {
  const box = $('chain'), msg = $('pathMsg');
  box.textContent = ''; msg.textContent = '';
  const text = $('inPath').value.trim();
  if (!text) { msg.textContent = tr('path.empty'); msg.style.color = 'var(--ink-3)'; return; }
  msg.style.color = '';
  const groups = text.split(/[,;，；\s]+/).filter(Boolean);
  const multi = groups.length > 1;
  const problems = [];
  groups.forEach((g, gi) => {
    const row = el('div', 'chain-row');
    if (multi) { const d = el('i', 'pathdot'); d.style.background = css(theme().pathcol[gi % 6]); row.append(d); }
    const toks = g.split('-').filter(t => t !== '');
    toks.forEach((t, i) => {
      const f = /^\d+$/.test(t) ? +t : NaN, kind = FACE_KIND(f);
      const role = toks.length === 1 ? 'ext' : i === 0 ? 'in' : i === toks.length - 1 ? 'out' : 'mid';   // 单个面 = 外反射
      const chip = el('span', 'face ' + (role === 'ext' ? 'mid' : role));
      chip.append(el('b', '', t), el('small', '', kind ? tr('role.' + role) : tr('face.none')));
      if (!kind) { chip.style.setProperty('--c', 'var(--bad)'); problems.push(tr('path.errNoFace', { t })); }
      chip.title = kind ? `${t}: ${kind}` : '';
      if (i > 0) row.append(el('span', 'arrow', '→'));
      row.append(chip);
    });
    box.append(row);
  });
  if (groups.length > 6) problems.push(tr('path.errMax'));
  if (problems.length) msg.textContent = problems[0] + tr('path.errHelp');
  renderName();
}

// ============================================================ 弧的名字 (336 弧表, engine/classify.js)
// 随输入即时更新, 不等计算: ① 镜子挪到最后 ② 楔角定家族 ③ 在这种取向里面和镜子是什么样 → 名字; 再列同一片晕的其他光路.
const NAME_KEYS = ['column', 'plate', 'parry', 'lowitz'];      // 与 S.mode 同序
function renderName() {
  const card = $('nameCard'), box = $('nameBody');
  box.textContent = ''; $('nameAside').textContent = '';
  const groups = $('inPath').value.trim().split(/[,;，；\s]+/).filter(Boolean);
  const faces = groups.length ? groups[0].split('-').filter(Boolean).map(Number) : [];
  card.hidden = faces.length < 1 || faces.some(f => !Number.isInteger(f));
  if (card.hidden) return;
  if (faces.length === 1) { renderNameExternal(faces[0], groups.length > 1); return; }
  const c = classifyPath(faces, { partial: !!S.partial, orient: S.mode });   // 同一片晕只列当前反射规则下真能走通的光路
  if (!c) { box.append(el('p', 'foot', tr(faces.some(f => f > 8) ? 'name.pyr' : 'name.none'))); return; }
  $('nameAside').textContent = tr('name.row', { n: c.row });
  const grid = el('div', 'name-grid');
  NAME_KEYS.forEach((k, m) => {
    const b = el('button', 'name-item' + (m === S.mode ? ' on' : ''));
    const o = el('span', 'o', modeInfo(m).name);
    if (k === 'lowitz') o.append(el('i', '', tr('name.proposed')));
    b.append(o, el('b', '', c.names[k]));
    b.title = tr('name.switch', { o: modeInfo(m).name });
    b.addEventListener('click', () => { if (S.mode !== m) { S.mode = m; syncMode(); compute(); } });
    grid.append(b);
  });
  box.append(grid);
  // 三步
  const s = c.steps, R0 = s.roles[S.mode] || s.roles[0], oName = modeInfo(S.mode).name;
  const lTxt = L => L.type === 'mirror' ? tr(L.faces[0] === 1 ? 'name.L.basal' : 'name.L.prism', { f: L.faces.join('/') })
    : L.type === 'half' ? tr('name.L.half', { f: L.faces.join('/') }) : tr('name.L.' + L.type);
  const lWorld = L => L.type === 'mirror' ? tr('name.Lw.mirror.' + L.world) : L.type === 'half' ? tr('name.Lw.half.' + L.world)
    : tr('name.Lw.turn.' + L.world) + (L.type === 'turn120m' ? tr('name.Lw.plusBasal') : '');
  const ol = el('ol', 'name-steps');
  const li = h => { const x = el('li'); x.innerHTML = h; ol.append(x); };
  li(s.mids.length ? tr('name.s1', { e: s.e, mids: s.mids.join('、'), xd: s.xd, L: lTxt(s.L) }) : tr('name.s1direct', { e: s.e, x: s.x }));
  li(tr('name.w' + s.wedge, { e: s.e, xd: s.xd }));
  li(s.wedge === 0 ? tr('name.s3zw', { o: oName, L: lWorld(R0.L) })
    : tr(R0.L.type === 'none' ? 'name.s3' : 'name.s3L', { o: oName, ek: tr('name.k.' + R0.e), xk: tr('name.k.' + R0.xd), L: R0.L.type === 'none' ? '' : lWorld(R0.L) }));
  box.append(ol);
  const res = el('p', 'name-res');
  res.innerHTML = tr('name.result', { o: oName, name: c.names[NAME_KEYS[S.mode]] });
  box.append(res);
  // 同一片晕
  const sm = c.same[S.mode];
  const same = el('div', 'name-same');
  const k = NAME_KEYS[S.mode];
  same.append(el('span', 'lbl', tr(k === 'parry' || k === 'lowitz' ? 'name.same.' + k : 'name.same', { o: oName })));
  if (!sm.paths.length) same.append(el('span', 'none', tr('name.sameNone')));
  if (sm.needPartial) same.append(el('span', 'none', tr('name.needPartial')));
  for (const p of sm.paths.slice(0, 12)) {
    const b = el('button', 'pchip', p);
    b.title = tr('name.load', { p });
    b.addEventListener('click', () => setPathText(p, 0));
    same.append(b);
  }
  if (sm.paths.length > 12) same.append(el('span', 'none', tr('name.more', { n: sm.paths.length - 12 })));
  box.append(same);
  if (sm.conflict) box.append(el('p', 'foot', tr('name.conflict', { names: sm.conflict.join(' / ') })));
  if (groups.length > 1) box.append(el('p', 'foot', tr('name.multi')));
}

/** 名字卡片: 单个面 = 外反射. 名字只看这个面在各取向里是水平 / 竖直 / 斜的 */
function renderNameExternal(f, multi) {
  const box = $('nameBody'), c = classifyExternal(f);
  if (!c) { box.append(el('p', 'foot', tr(f > 8 ? 'name.pyr' : 'name.none'))); return; }
  $('nameAside').textContent = tr('name.ext.aside');
  const grid = el('div', 'name-grid');
  NAME_KEYS.forEach((k, m) => {
    const b = el('button', 'name-item' + (m === S.mode ? ' on' : ''));
    b.append(el('span', 'o', modeInfo(m).name), el('b', '', tr('name.ext.' + c.names[k])));
    b.title = tr('name.switch', { o: modeInfo(m).name });
    b.addEventListener('click', () => { if (S.mode !== m) { S.mode = m; syncMode(); compute(); } });
    grid.append(b);
  });
  box.append(grid);
  const k = NAME_KEYS[S.mode], oName = modeInfo(S.mode).name, R0 = c.roles[S.mode], nm = c.names[k];
  const ol = el('ol', 'name-steps');
  const li = h => { const x = el('li'); x.innerHTML = h; ol.append(x); };
  li(tr('name.ext.s1', { f }));
  li(tr('name.ext.s2', { o: oName, f, k: tr('name.k.' + R0.k) }) + ' ' + tr('name.ext.why.' + nm));
  box.append(ol);
  const res = el('p', 'name-res');
  res.innerHTML = nm === 'none' || nm === 'down' ? tr('name.ext.noName', { o: oName }) : tr('name.result', { o: oName, name: tr('name.ext.' + nm) });
  box.append(res);
  if (c.same[k].length) {
    const same = el('div', 'name-same');
    same.append(el('span', 'lbl', tr('name.ext.same', { o: oName })));
    for (const g of c.same[k]) {
      const b = el('button', 'pchip', String(g));
      b.title = tr('name.load', { p: g });
      b.addEventListener('click', () => setPathText(String(g), 0));
      same.append(b);
    }
    box.append(same);
  }
  if (multi) box.append(el('p', 'foot', tr('name.multi')));
}

let editTimer = 0;
function setPathText(t, delay) {
  $('inPath').value = t;
  renderChain();
  clearTimeout(editTimer);
  if (delay !== undefined) editTimer = setTimeout(compute, delay);
}
function appendFace(f) {
  let t = $('inPath').value.trim();
  t = !t || /[,，;；]\s*$/.test(t) ? t + f : t + '-' + f;
  setPathText(t, 550);
}

// ============================================================ 计算
function readApex() {
  const miller = S.apexMode === 1;
  const one = (deg, a, b, info, fallback) => {
    let d = fallback;
    if (miller) {
      if (Number.isInteger(a) && Number.isInteger(b) && a > 0 && b > 0) d = apexDegFromMiller(a, b);
      info.textContent = `= ${d.toFixed(2)}°`;
    } else {
      if (Number.isFinite(deg) && deg > 0 && deg < 180) d = deg;
      const [ma, mb] = millerFromApexDeg(d);
      info.textContent = `≈ (${ma} 0 −${ma} ${mb})`;
    }
    return d;
  };
  S.apexUpEff = one(S.apexUp, S.upA, S.upB, $('lbUpInfo'), S.apexUpEff ?? 56.0);
  S.apexLoEff = one(S.apexLo, S.loA, S.loB, $('lbLoInfo'), S.apexLoEff ?? 56.0);
}

function readReal() {
  const d = S.dist.map(v => (Number.isFinite(v) && v > 0.05 && v <= 5 ? v : 1));
  const h = Number.isFinite(S.h) && S.h > 0.005 && S.h <= 20 ? S.h : 1;
  const fh = v => (Number.isFinite(v) && v >= 0 && v <= 20 ? v : 0.5);
  const hU = fh(S.hU), hL = fh(S.hL);
  document.querySelectorAll('[data-d]').forEach((e, i) => e.classList.toggle('invalid', d[i] !== S.dist[i]));
  $('inH').classList.toggle('invalid', h !== S.h);
  $('inHU').classList.toggle('invalid', hU !== S.hU);
  $('inHL').classList.toggle('invalid', hL !== S.hL);
  return { d, h, hU, hL };
}

function realTag(on, d, h, pyr) {
  if (!on) return '';
  const reg = d.every(x => Math.abs(x - 1) <= 1e-9);
  const f = x => String(Math.round(x * 100) / 100);
  return tr('export.real', { h: Math.round(h * 1000) / 1000, d: reg ? 'd=1' : 'd=[' + d.map(f).join(',') + ']' }) +
         (pyr ? tr('export.realPyr', { u: Math.round(pyr[0] * 1000) / 1000, l: Math.round(pyr[1] * 1000) / 1000 }) : '');
}

function syncMore(paths) {
  const flat = (paths || []).flat();
  const pyr = flat.some(isPyramidFace);
  $('optApex').classList.toggle('hot', pyr);
  $('optApex').classList.toggle('idle', !pyr);
  $('apexOff').hidden = pyr;
  $('optReal').classList.toggle('off', !S.real);
  $('apexGrid').classList.toggle('miller', S.apexMode === 1);
  const tags = $('moreTags');
  tags.textContent = '';
  if (Math.abs(S.nIce - 1.31) > 1e-9) tags.append(el('span', '', tr('tag.n', { n: S.nIce })));
  if (pyr) tags.append(el('span', '', tr('tag.apex', { deg: S.apexUpEff.toFixed(1) })));
  if (S.real) tags.append(el('span', '', tr('tag.real')));
  if (S.sunR > 0) tags.append(el('span', '', tr('tag.sunR', { r: S.sunR })));
  if (S.real && paths && paths.length && !paths.some(p => apSupports(p, !!S.cryPyr)))
    tags.append(el('span', '', tr('tag.realNoEffect')));
  if (pyr) S.cryPyr = true;                      // 光路用了锥面: 晶体图自动换成锥晶, 才点得到那些面
  syncCrystal();
}

/** 晶体图: 棱柱 / 锥晶 (锥面顶角取「更多选项」里的值). */
function syncCrystal() {
  document.querySelectorAll('#crySeg button').forEach(b => {
    const on = (b.dataset.cry === '1') === !!S.cryPyr;
    b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on));
  });
  crystal.setShape(!!S.cryPyr, S.apexUpEff ?? 56, S.apexLoEff ?? 56);
  realCry.setShape(!!S.cryPyr, S.apexUpEff ?? 56, S.apexLoEff ?? 56);
  document.querySelectorAll('.pyr-only').forEach(e => { e.hidden = !S.cryPyr; });   // 锥台高只在锥晶时有意义
}

function compute() {
  clearTimeout(editTimer);
  renderChain();
  const paths = parsePaths($('inPath').value);
  const sun = parseFloat($('inSun').value);
  const sunOk = Number.isFinite(sun) && sun >= -90 && sun <= 90;
  const nIce = parseFloat($('inN').value), nOk = Number.isFinite(nIce) && nIce > 1 && nIce <= 3;
  const sunR = $('inSunR').value.trim() === '' ? 0 : parseFloat($('inSunR').value), sunROk = Number.isFinite(sunR) && sunR >= 0 && sunR <= 2;
  $('inPath').classList.toggle('invalid', !paths && $('inPath').value.trim() !== '');
  $('inSun').closest('.numbox').classList.toggle('invalid', !sunOk);
  $('inN').closest('.numbox').classList.toggle('invalid', !nOk);
  $('inSunR').closest('.numbox').classList.toggle('invalid', !sunROk);
  if (!paths || !sunOk || !nOk || !sunROk) {
    setStatus('err', !paths ? 'status.badPath' : !sunOk ? 'status.badSun' : !nOk ? 'status.badN' : 'status.badSunR');
    if (!sunOk) $('pathMsg').textContent = $('pathMsg').textContent || tr('path.errSun');
    return;
  }
  S.path = $('inPath').value.trim(); S.sun = sun; S.nIce = nIce; S.sunR = sunR;
  setIndex(nIce);
  readApex();
  const { d, h, hU, hL } = readReal();
  syncMore(paths);
  const { om, fx } = modeParams(S.mode, S.fixed);
  setSun(sun);
  const zenHalf = S.mode === 3 && S.zenHalf;
  LP.zenHalf = zenHalf;                          // 主线程里也要知道取向平面的 ζ 范围 (画轴、回到全图)
  const cfg = { sun, n: nIce, partial: S.partial, apexUp: S.apexUpEff, apexLo: S.apexLoEff, aperture: { on: S.real, dist: d, h, pyr: !!S.cryPyr, hU, hL }, zenHalf, sunR };
  if (om + '|' + zenHalf !== lastAxes) { lastAxes = om + '|' + zenHalf; resetOriView(); }
  const dof3 = rangeSpec();
  const twoDof = !dof3 && (S.mode === 0 || S.mode === 3);
  const tasks = [], prs = [];
  paths.forEach((faces, i) => {
    const base = { faces, cfg, modeIdx: S.mode, fixedDeg: S.fixed, idx: i, dof3 };
    const pr = { idx: i, name: faces.join('-'), faces, parts: [], doneParts: new Set(), oriSlot: -1, d3Slot: -1, skySlot: tasks.length, base };
    tasks.push({ ...base, part: 'sky' }); pr.parts.push('sky');
    if (dof3) { pr.d3Slot = tasks.length; tasks.push({ ...base, part: 'dof3' }); pr.parts.push('dof3'); }
    else if (twoDof) { pr.oriSlot = tasks.length; tasks.push({ ...base, part: 'ori' }); pr.parts.push('ori'); }
    prs.push(pr);
  });
  const job = pool.compute(tasks);
  Rnext = {
    job, t0: performance.now(),
    params: { sun, n: nIce, partial: S.partial, mode: S.mode, fixed: S.fixed, om, fx, twoDof, real: S.real, h, realTag: realTag(S.real, d, h, S.cryPyr ? [hU, hL] : null), zenHalf, sunR,
              dof3: dof3 ? { ...dof3, zenHalf } : null },
    paths: prs, oriLocal: null, clouds: new Map(), requestCloud,
  };
  S.probe = null; S.hoverEp = null; $('probeCard').hidden = true;
  setStatus('busy', 'status.busy');
  $('progress').classList.add('on');
  crystal.set(d, h, paths[0], hU, hL);
  realCry.set(d, h, paths[0], hU, hL);
  renderCrumbs(paths);
  save();
}

/** 第三个角放开到区间时的取向族 {kind, lo, hi} (度); 没开或区间太窄时 null */
function rangeSpec() {
  if (!S.range || S.mode === 2) return null;
  let r;
  if (S.mode === 1) r = { kind: 'col', lo: 0, hi: Math.max(0, Math.min(90, S.fixed2)) };
  else if (S.mode === 0) { const a = Math.max(0, Math.min(180, S.fixed)), b = Math.max(0, Math.min(180, S.fixed2)); r = { kind: 'col', lo: Math.min(a, b), hi: Math.max(a, b) }; }
  else { const a = ((S.fixed % 360) + 360) % 360; let b = ((S.fixed2 % 360) + 360) % 360; if (b < a) b += 360; r = { kind: 'low', lo: a, hi: b }; }
  return r.hi - r.lo >= 0.5 ? r : null;
}

function requestCloud(pr, fm) {
  const T = R, key = pr.name + '|' + fm.name;
  T.clouds.set(key, 'pending');
  pool.request(pr.oriSlot, { type: 'cloud', fam: fm.name }).then(data => {
    T.clouds.set(key, data || new Float32Array(0));
    if (T === R) requestRender();
  });
}

pool.onMessage = m => {
  const T = Rnext && Rnext.job === m.job ? Rnext : (R && R.job === m.job ? R : null);
  if (!T) return;
  const pr = T.paths[m.idx];
  if (!pr) return;
  switch (m.type) {
    case 'sky': Object.assign(pr, { sky: m.sky, mc: m.mc, traceMs: m.ms }); break;
    case 'ori': Object.assign(pr, { ori: m.ori, oriMs: m.ms }); break;
    case 'eps': pr.eps0 = m.eps; pr.eps = mergeEps(pr); pr.epsMs = m.ms; pr.arcs1 = m.arcs && m.arcs.length ? m.arcs : null; break;   // arcs: 一自由度 / 降成一条线的弧, 画到精确末端点
    case 'mindev':                                 // 最小偏向点: 并进末端点表 (表、悬停、定位、各视图的符号都现成)
      pr.md = m.md.map(r => ({ ...r, alive: true })); pr.mdMs = m.ms;
      if (!pr.eps0) pr.eps0 = (pr.eps || []).filter(r => r.kind !== 'mindev');
      pr.eps = mergeEps(pr); break;
    case 'kappa':                                  // 凹凸度 κg: 二自由度按族、逐条折线; 一自由度 / 降成一条线按画线用的折线
      pr.kapLines = m.lines ? new Map(m.lines.map(k => [k.name, k.ks])) : null;
      pr.kapArcs = m.arcs && m.arcs.length ? m.arcs : null; pr.kapMs = m.ms; break;
    case 'lines': pr.lines = new Map(m.lines.map(l => [l.name, l])); pr.linesMs = m.ms; break;
    case 'band': pr.band = m.band; pr.bandMs = m.ms; break;            // 有限太阳的半影带 (连线之后才到)
    case 'slice': {                                // 三自由度: 区间一端的 2DOF 取向平面 (取向空间的顶/底面)
      pr.slices = pr.slices || [];
      const sl = pr.slices[m.si] || (pr.slices[m.si] = { z: m.z, face: m.face });
      if (m.sub === 'ori') sl.ori = m.ori;
      else if (m.sub === 'eps') sl.eps = m.eps;
      else if (m.sub === 'lines') sl.lines = new Map(m.lines.map(l => [l.name, l]));
      if (m.ms) pr.sliceMs = (pr.sliceMs || 0) + m.ms;
      break;
    }
    case 'dof3':                                   // 三自由度: 外轮廓 + 末端点
      pr.d3 = m.d3; pr.eps = m.d3.eps; pr.d3Ms = m.ms;
      pr.sky = m.d3.lines.map(l => ({ name: l.name, pts: l.pts, ks: l.ks || null }));
      break;
    case 'done':
      pr.doneParts.add(m.part);
      pr.done = pr.parts.every(p => pr.doneParts.has(p));
      if (pr.done) pr.totalMs = performance.now() - T.t0;
      break;
    case 'error': pr.error = (pr.error ? pr.error + '\n' : '') + m.message; break;
  }
  if (T === Rnext) {
    if (m.type !== 'sky' && m.type !== 'ori' && !T.paths.every(p => p.done)) return;
    const wasD3 = d3On();
    R = Rnext; Rnext = null;                    // 首个结果到达才换下旧图, 免得画面闪白
    if (S.tab === 'setup') $('tabBadge').classList.add('on');
    if (wasD3 !== d3On()) syncView();           // 二/三自由度切换: 取向平面 ↔ 取向空间, 抬升换一种
  }
  if (T.paths.every(p => p.done)) {
    const wall = (performance.now() - T.t0) / 1000;
    const bad = T.paths.filter(p => p.error);
    setStatus(bad.length ? 'err' : 'ok', bad.length ? 'status.doneErr' : 'status.done', { n: bad.length, s: wall.toFixed(wall < 10 ? 1 : 0) });
    $('progress').classList.remove('on');
  }
  requestRender();
  renderRead();
};

let lastStatus = ['ok', 'status.ready', null];
/** 状态栏: 存下键和变量, 换语言时照样重写. */
function setStatus(kind, key, vars) {
  lastStatus = [kind, key, vars];
  const text = tr(key, vars);
  const s = $('status');
  s.classList.toggle('busy', kind === 'busy');
  s.classList.toggle('err', kind === 'err');
  $('statusText').textContent = text;
  s.title = text;
  if (kind !== 'busy') $('progress').classList.remove('on');
}

function renderCrumbs(paths) {
  const c = $('crumbs');
  c.textContent = '';
  const mi = modeInfo(S.mode);
  const rs = rangeSpec();
  const modeTxt = rs ? `${mi.name} ${rs.kind === 'low' ? 'roll' : 'ζ'} ${fmt(rs.lo)}–${fmt(rs.hi)}° · ${tr('crumb.dof3')}`
    : mi.name + (S.mode === 1 ? '' : ` ${mi.sym} ${fmt(S.fixed)}°`);
  c.append(el('b', '', paths.map(p => p.join('-')).join(', ')), el('span', 'sep', '/'),
           el('span', '', modeTxt + (S.mode === 3 && S.zenHalf ? ' · ζ 0–180°' : '')),
           el('span', 'sep', '/'), el('span', '', tr('crumb.sun', { v: fmt(S.sun) })));
}
const axName = s => s.split(' ')[0].replace('°', '');
const fmt = v => (Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100));

// ============================================================ 渲染
let rafId = 0;
function requestRender() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => { rafId = 0; doRender(false); });
}

function viewState(chrome) {
  const plot = $('plot');
  const P = R ? R.params : null;
  const famTitle = (pr, fm) => { const i = famInfo(fm, pr.faces, P && P.partial); return `${i.title}  ${i.tag}`; };
  const skyTitle = (pr, key) => skyName(key, pr.faces, P && P.partial);
  let title = '';
  if (chrome && R) {
    const lens = S.view === 0 ? ` · ${lensTag(S.lens)} ${S.lens === 5 ? '360×180' : Math.round(S.fov) + '°'}` : tr('export.ori');
    title = tr('export.title', { paths: R.paths.map(p => p.name).join(' + '),
      mode: modeInfo(P.mode).name + (P.mode === 1 ? '' : ' ' + fmt(P.fixed) + '°'), sun: fmt(P.sun),
      refl: tr(P.partial ? 'export.partial' : 'export.pure'), real: P.realTag + (P.sunR > 0 ? tr('export.sunR', { r: P.sunR }) : ''), view: lens });
  }
  return {
    W: plot.clientWidth, H: plot.clientHeight, dpr: Math.min(window.devicePixelRatio || 1, 3), theme: theme(),
    view: S.view, lens: S.lens, az: S.az, el: S.el, fov: S.fov, xw: S.xw, yw: S.yw, xc: S.xc, yc: S.yc,
    mc: S.mc, arcs: S.arcs, lines: S.lines, endpoints: S.endpoints, sym: S.sym, dots: S.dots,
    lineW: S.lineW, mcSize: S.mcSize, dragging, checked: S.checked, probe: S.view === 1 ? S.probe : null,
    hoverEp: S.hoverEp, mdCircle: S.mdCircle, mdShow: S.mdShow, kappa: S.kappa, chrome, title, famTitle, skyTitle, drops: S.drops, hlFull: S.hlFull, iso: S.iso && S.view !== 1 && S.view !== 2,
    famKey: (pr, name) => (R && R.paths.length > 1 ? pr.name + '·' + name : name),
    ruled: ruledOn(), ruledSel: new Set(S.ruledSel), ruledA: S.ruledA, ruledShow: S.ruledShow,
    ruledHide: R ? R.ruledHide : null, ruledHover: R ? R.ruledHover : null,
    axes: axesMeta(R ? R.params.om : modeParams(S.mode, S.fixed).om),
  };
}

function doRender(chrome) {
  if (S.view === 1) ensureMirrors();
  if (S.iso && (S.view === 0 || S.view === 3)) ensureIso();
  renderIsoNote();
  if (d3ViewOn()) {
    ensureD3();
    d3view.mode = S.view === 1 ? 'space' : 'lift';
    const ax = d3Axes();
    d3view.labels = { x: ax.x, y: ax.y, z: ax.z, sun: tr('d3v.sunLabel') };
    d3view.setData(R, viewState(false));
  } else if (S.view === 2) {
    ensureLifts();
    const V = viewState(false);
    view3d.setData(R, V);
    view3d.layout(V);
  } else if (S.view === 3) {
    ensureRuled();
    renderRuledPanel();
    const V = viewState(false);
    sphere.setRuledFit(V.ruled);
    sphere.setData(R, V);
    sphere.layout(V);
  } else if (torusOn()) torus.setData(R, viewState(false));
  else renderer.render(viewState(chrome), R);
  // 画面上没有东西可看时说一句为什么
  const note = $('emptyNote');
  let msg = '';
  if (d3ViewOn() && R.paths.some(p => !p.d3 || p[S.view === 1 ? 'space3' : 'lift3'] === undefined || p.d3Pending)) msg = tr('note.d3Busy');
  else if (d3ViewOn()) msg = '';
  else if (S.view === 2 && R && R.paths.some(p => p.liftPending)) msg = tr('note.lift3dBusy');
  else if (S.view === 2 && R && R.paths.every(p => p.lift)) {
    if (R.paths.every(p => !p.lift.n && !(p.lift.lines || []).some(l => l.seg.length)))
      msg = tr('note.liftNone');
  } else if (R && R.paths.every(p => p.done)) {
    if (S.view === 1 && !R.params.twoDof) msg = tr('note.ori1dof');
    else if ((S.view === 0 || S.view === 3) && R.paths.every(p => (!p.mc || p.mc.length === 0) && (!p.sky || p.sky.every(s => s.pts.length === 0))))
      msg = tr('note.skyNone');
  }
  note.hidden = !msg; note.textContent = msg; note.style.whiteSpace = 'pre-line';
}

// ============================================================ 三自由度: 取向空间 / 抬升的网格 (切到视图时才向 Worker 要)
/** 三个族内坐标的名字 (柱晶: α, roll, ζ; Lowitz: α, ζ, roll) */
function d3Axes() {
  const P = R && R.params.dof3;
  return P && P.kind === 'low' ? { x: 'α', y: 'ζ', z: 'roll' } : { x: 'α', y: 'roll', z: 'ζ' };
}
function ensureD3() {
  const T = R, key = S.view === 1 ? 'space3' : 'lift3';
  if (!T || !T.params.dof3) return;
  for (const pr of T.paths) {
    if (!pr.d3 || pr[key] !== undefined || pr[key + 'Pending']) continue;
    pr[key + 'Pending'] = true;
    liftBusy++; $('progress').classList.add('on');
    pool.request(pr.d3Slot, { type: key }).then(d => {
      pr[key + 'Pending'] = false;
      pr[key] = d || null;
      if (--liftBusy === 0 && !Rnext) $('progress').classList.remove('on');
      if (T === R) requestRender();
    });
  }
}

// ============================================================ 左右镜像: 取向平面里补上镜像光路 (勾选时才算)
function ensureMirrors() {
  const T = R;
  if (!T || !T.params.twoDof || !S.sym) return;
  for (const pr of T.paths) {
    if (pr.mirror || pr.mirrorPending || !pr.lines || !pr.doneParts.has('ori')) continue;
    pr.mirrorPending = true;
    liftBusy++; $('progress').classList.add('on');
    pool.request(pr.oriSlot, { type: 'mirror' }).then(d => {
      pr.mirrorPending = false;
      if (--liftBusy === 0 && !Rnext) $('progress').classList.remove('on');
      d = d || { status: 'none' };
      if (d.status === 'ok') {
        d.linesMap = new Map(d.lines.map(l => [l.name, l]));
        d.dup = T.paths.some(q => q !== pr && q.name === d.name);   // 镜像光路本来就在输入里
      }
      pr.mirror = d;
      if (T === R) { requestRender(); renderCurves(); }
    });
  }
}

function mirrorNote(pr) {
  const m = pr.mirror;
  if (!m || pr.mirrorPending) return tr('mirror.pending', { name: pr.name });
  if (m.status === 'self') return tr('mirror.self', { name: pr.name });
  if (m.status === 'none') return tr('mirror.none');
  return tr(m.dup ? 'mirror.dup' : 'mirror.ok', { name: m.name });
}

// ============================================================ 3D 抬升: 切到这个视图时才向 Worker 要网格
let liftBusy = 0;
function ensureLifts() {
  const T = R;
  if (!T) return;
  for (const pr of T.paths) {
    if (pr.lift || pr.liftPending) continue;
    let slot, msg;
    if (T.params.twoDof) {
      if (!pr.lines || !pr.doneParts.has('ori')) continue;
      slot = pr.oriSlot; msg = { type: 'lift', ref: S.liftRef };
    } else {
      if (!pr.doneParts.has('sky')) continue;
      slot = pr.skySlot; msg = { type: 'lift1', faces: pr.base.faces, cfg: pr.base.cfg, modeIdx: pr.base.modeIdx, fixedDeg: pr.base.fixedDeg };
    }
    pr.liftPending = true;
    liftBusy++; $('progress').classList.add('on');
    pool.request(slot, msg).then(d => {
      pr.liftPending = false;
      pr.lift = d || { n: 0, lines: [], eps: [] };
      if (--liftBusy === 0 && !Rnext) $('progress').classList.remove('on');
      if (T === R) requestRender();
    });
  }
}

// ============================================================ 等光强线: 勾了图层、在天空 / 天球视图时才向 Worker 要
const isoLevels = () => (S.isoLv || '').split(/[\s,，、;；]+/).map(Number).filter(v => Number.isFinite(v) && v > 0);
const isoKey = () => [S.isoW, isoLevels().join(',')].join('|');
function ensureIso() {
  const T = R;
  if (!T || !T.params.twoDof) return;
  for (const pr of T.paths) {
    if (pr.iso || pr.isoPending || !pr.lines || !pr.doneParts.has('ori')) continue;
    const key = isoKey();
    pr.isoPending = true;
    liftBusy++; $('progress').classList.add('on');
    pool.request(pr.oriSlot, { type: 'iso', weight: S.isoW, levels: isoLevels() }).then(d => {
      pr.isoPending = false;
      if (--liftBusy === 0 && !Rnext) $('progress').classList.remove('on');
      pr.iso = key === isoKey() ? (d || { status: 'error', curves: [], levels: [] }) : undefined;   // 等待期间改了设置: 作废重算
      if (T === R) requestRender();
    });
  }
}
// ============================================================ 直纹曲面 (天球视图): 打开时才向 Worker 要
// 1DOF: 扫描角转一圈的那一张, 由天球 Worker 直接算; 2DOF: 每条勾选的边界 (连同不成立的延伸部分) 一张, 由取向平面 Worker 算.
const ruledOn = () => S.view === 3 && S.ruled && !d3On();
function ensureRuled() {
  const T = R;
  if (!T || !ruledOn()) return;
  const sel = new Set(S.ruledSel);
  for (const pr of T.paths) {
    const reqs = [];
    if (T.params.twoDof) {
      if (!pr.lines || !pr.doneParts.has('ori')) continue;
      pr.ruledMap = pr.ruledMap || new Map();
      for (const fm of pr.ori.fams)
        if (sel.has(famKey(T, pr, fm)) && !pr.ruledMap.has(fm.name))
          reqs.push([fm.name, pr.oriSlot, { type: 'ruled', fam: fm.name }]);
    } else if (pr.ruled1 === undefined && pr.doneParts.has('sky')) {
      reqs.push(['', pr.skySlot, { type: 'ruled1', faces: pr.base.faces, cfg: pr.base.cfg, modeIdx: pr.base.modeIdx, fixedDeg: pr.base.fixedDeg }]);
    }
    for (const [name, slot, msg] of reqs) {
      if (T.params.twoDof) pr.ruledMap.set(name, null); else pr.ruled1 = null;      // null = 算着呢
      liftBusy++; $('progress').classList.add('on');
      pool.request(slot, msg).then(d => {
        if (T.params.twoDof) pr.ruledMap.set(name, d || false); else pr.ruled1 = d || false;
        if (--liftBusy === 0 && !Rnext) $('progress').classList.remove('on');
        if (T === R) requestRender();
      });
    }
  }
}
/** 直纹曲面的小面板 (天球视图左下, 镜头按钮上方): 图例, 2DOF 时勾选画哪些边界. */
// 片的开关与加亮: 存在这次结果上 (换光路 / 重算就重置)
const ruledHide = () => (R.ruledHide || (R.ruledHide = new Set()));
function setRuledHover(keys) { if (!R) return; R.ruledHover = new Set(keys); requestRender(); }
/** 一条光路一张 (或一条边界一张) 曲面里的片, 按组 (区域 k 的第 j 条边 / 它的延伸 / 没归到区的延伸) 归并: [{ g, reach, region, seg, a0, a1 }] */
function ruledGroups(pr, name, data) {
  const out = new Map();
  for (const pc of data.pieces) {
    const g = ruledGroupKey(pr.name, name, pc);
    if (!out.has(g)) out.set(g, { g, reach: pc.reach, region: pc.region, seg: pc.seg || 0, a0: pc.a0, a1: pc.a1 });
  }
  const lone = g => (g.region ? 0 : 1);            // 没归到区的延伸排最后; 每段后面紧跟它的延伸
  return [...out.values()].sort((a, b) => lone(a) - lone(b) || a.region - b.region || a.seg - b.seg || (a.reach ? 0 : 1) - (b.reach ? 0 : 1));
}
function ruledChip(grp, label, title) {
  const keys = Array.isArray(grp) ? grp : [grp];
  const hide = ruledHide(), allOff = keys.every(k => hide.has(k));
  const b = el('button', 'rchip ' + (label.ext ? 'ext' : 'reach') + (allOff ? ' off' : ''), label.text);
  if (title) b.title = title;
  b.addEventListener('click', () => {
    if (allOff) keys.forEach(k => hide.delete(k)); else keys.forEach(k => hide.add(k));
    requestRender();
  });
  b.addEventListener('mouseenter', () => setRuledHover(keys));
  b.addEventListener('mouseleave', () => setRuledHover([]));
  return b;
}
let ruledCardKey = '';
/** 右栏「直纹曲面」卡片: 可达 / 不成立两部分的显示与不透明度; 1DOF 列出各片, 2DOF 勾边界、按区域或逐条边界开关各片. */
function renderRuledPanel() {
  const card = $('ruledCard'), box = $('ruledBody'), T = R;
  $('btnRuled').parentElement.hidden = d3On();               // 三自由度: 没有单独一条边界可扫, 不提供
  $('btnRuled').setAttribute('aria-pressed', String(!!S.ruled));
  $('btnRuled').classList.toggle('on', !!S.ruled);
  card.hidden = !ruledOn() || !T;
  if (card.hidden) { ruledCardKey = ''; return; }
  const state = p => (T.params.twoDof ? [...(p.ruledMap || new Map()).entries()].map(([k, v]) => k + (v === null ? '…' : v ? '+' : '-')).join(',')
                                      : String(p.ruled1 === null ? '…' : !!p.ruled1));
  const pk = [T.job, S.lang, S.ruledSel.join('|'), S.ruledShow.join(','), [...ruledHide()].join('|'), T.paths.map(p => (p.ori ? 'o' : '') + state(p)).join(';')].join('§');
  if (pk === ruledCardKey) return;
  ruledCardKey = pk;
  box.textContent = '';
  // 可达 / 不成立: 显示开关 + 不透明度 (同窗体的颜色 / 透明度设置)
  [['ruled.reach', [50, 120, 200]], ['ruled.unreach', [150, 80, 80]]].forEach(([k, col], j) => {
    const row = el('label', 'ruled-alpha');
    const ck = el('input'); ck.type = 'checkbox'; ck.checked = S.ruledShow[j];
    ck.addEventListener('change', () => { S.ruledShow = S.ruledShow.map((v, i) => (i === j ? ck.checked : v)); save(); requestRender(); });
    const sw = el('i'); sw.style.background = css(col);
    const rg = el('input'); rg.type = 'range'; rg.min = '0'; rg.max = '100'; rg.step = '5'; rg.value = String(Math.round(100 * S.ruledA[j]));
    const out = el('output', '', rg.value + '%');
    rg.addEventListener('input', () => { S.ruledA = S.ruledA.map((v, i) => (i === j ? +rg.value / 100 : v)); out.textContent = rg.value + '%'; requestRender(); });
    rg.addEventListener('change', save);
    row.append(ck, sw, el('span', '', tr(k)), rg, out);
    box.append(row);
  });
  const multi = T.paths.length > 1, th = theme();
  const regLabel = (pr, g) => (multi ? pr.name + ' ' : '') + tr('ruled.region', { k: g.region || '?' });
  const segLabel = (pr, g) => (multi ? pr.name + ' ' : '') + tr(g.seg ? 'ruled.edge' : 'ruled.region', { k: g.region || '?', j: g.seg });
  // 延伸芯片: 归到区的叫「区k·j 延伸」, 没归到的叫「延伸」
  const extChip = (pr, g, base) => ruledChip(g.g, { text: g.region ? tr('ruled.extOf', { name: base(pr, g) }) : (multi ? pr.name + ' ' : '') + tr('ruled.ext'), ext: true },
                                             tr(g.region ? 'ruled.extOfTitle' : 'ruled.extTitle'));
  if (!T.params.twoDof) {
    const busy = T.paths.some(p => p.ruled1 === null);
    box.append(el('p', 'ruled-note', tr(busy ? 'ruled.busy' : 'ruled.dof1')));
    const row = el('div', 'ruled-chips top');
    for (const pr of T.paths) {
      if (!pr.ruled1) continue;
      for (const g of ruledGroups(pr, '', pr.ruled1))
        row.append(g.reach ? ruledChip(g.g, { text: regLabel(pr, g) }, tr('ruled.range', { a: g.a0.toFixed(1), b: g.a1.toFixed(1) })) : extChip(pr, g, regLabel));
    }
    if (row.childElementCount) box.append(row);
    box.append(el('p', 'ruled-note', tr('ruled.chipHint')));
    return;
  }
  const sel = new Set(S.ruledSel);
  // 区域: 跨所有勾选的边界, 一块成立区域的各段一起开关
  const regions = new Map();
  T.paths.forEach(pr => {
    if (!pr.ori || !pr.ruledMap) return;
    for (const fm of pr.ori.fams) {
      const d = sel.has(famKey(T, pr, fm)) && pr.ruledMap.get(fm.name);
      if (!d) continue;
      for (const g of ruledGroups(pr, fm.name, d)) {
        if (!g.region) continue;                       // 区域芯片连同归到这块区域的延伸一起开关
        const rk = pr.name + '#' + g.region;
        if (!regions.has(rk)) regions.set(rk, { pr, g: { ...g, seg: 0 }, keys: [] });
        regions.get(rk).keys.push(g.g);
      }
    }
  });
  if (regions.size) {
    const row = el('div', 'ruled-chips top');
    row.append(el('span', 'lbl', tr('ruled.regions')));
    for (const { pr, g, keys } of [...regions.values()].sort((a, b) => a.g.region - b.g.region))
      row.append(ruledChip(keys, { text: regLabel(pr, g) }, tr('ruled.regionTitle')));
    box.append(row);
  }
  box.append(el('p', 'ruled-note', tr('ruled.pick')));
  T.paths.forEach((pr, k) => {
    if (!pr.ori) return;
    pr.ori.fams.forEach((fm, fi) => {
      const key = famKey(T, pr, fm), info = famInfo(fm, pr.faces, T.params.partial);
      const row = el('div', 'ruled-row'), lab = el('label');
      const ck = el('input'); ck.type = 'checkbox'; ck.checked = sel.has(key);
      ck.addEventListener('change', () => {
        const s2 = new Set(S.ruledSel);
        if (ck.checked) s2.add(key); else s2.delete(key);
        S.ruledSel = [...s2]; save(); requestRender();
      });
      const sw = el('i'); sw.style.background = css(multi ? th.pathcol[k % 6] : th.palette[fi % th.palette.length]);
      lab.append(ck, sw, el('span', '', (multi ? pr.name + ' · ' : '') + info.title));
      row.append(lab);
      const d = pr.ruledMap && pr.ruledMap.get(fm.name);
      if (sel.has(key) && d === null) row.append(el('small', '', tr('ruled.busyShort')));
      box.append(row);
      if (sel.has(key) && d) {
        const chips = el('div', 'ruled-chips');
        for (const g of ruledGroups(pr, fm.name, d))
          chips.append(g.reach ? ruledChip(g.g, { text: segLabel(pr, g) }, tr('ruled.edgeTitle')) : extChip(pr, g, segLabel));
        if (!d.pieces.length) chips.append(el('small', '', tr('ruled.none')));
        box.append(chips);
      }
    });
  });
  box.append(el('p', 'ruled-note', tr('ruled.chipHint')));
}
function resetIso() {
  if (R) for (const pr of R.paths) if (!pr.isoPending) pr.iso = undefined;
  requestRender();
}
let isoNoteKey = '';
/** 图层里等光强线一行下面的说明: 计算中 / 各级数值 (带颜色) / 为什么没有 */
function renderIsoNote() {
  const box = $('isoNote');
  const parts = [];
  if (S.iso && R) {
    if (!R.params.twoDof) parts.push(['t', tr('iso.only2dof')]);
    else for (const pr of R.paths) {
      const d = pr.iso, name = R.paths.length > 1 ? pr.name + ': ' : '';
      if (pr.isoPending || !d) parts.push(['t', name + tr('iso.busy')]);
      else if (d.status === 'ok') parts.push(['lv', name, d.levels, (d.ms / 1000).toFixed(d.ms < 10000 ? 1 : 0), d.curves.length]);
      else parts.push(['t', name + tr({ aperture: 'iso.aperture', degenerate: 'iso.degenerate', none: 'iso.none' }[d.status] || 'iso.err')]);
    }
  }
  const key = JSON.stringify(parts) + S.lang;
  if (key === isoNoteKey) return;
  isoNoteKey = key;
  box.textContent = '';
  box.hidden = !parts.length;
  for (const p of parts) {
    const line = el('div', 'iso-line');
    if (p[0] === 't') line.textContent = p[1];
    else {
      if (p[1]) line.append(el('span', '', p[1]));
      p[2].forEach((c, k) => { const ch = el('span', 'iso-chip'); ch.style.setProperty('--c', css(ISO_COL[k % ISO_COL.length])); ch.textContent = String(c); line.append(ch); });
      line.append(el('span', 'iso-meta', tr('iso.meta', { s: p[3], n: p[4] })));
    }
    box.append(line);
  }
}

function resetLifts() {
  if (R) for (const pr of R.paths) if (!pr.liftPending) pr.lift = undefined;
  requestRender();
}

function readout3d(h) {
  if (S.view !== 2 && S.view !== 3) return;
  if (!h || !R) { updateReadout(null); return; }
  const ro = $('readout');
  ro.textContent = '';
  const D = h.D, th = R.params.sun * Math.PI / 180, per = v => ((v % 360) + 360) % 360;
  const az = Math.atan2(D[1], D[0]) * 180 / Math.PI, elv = Math.asin(Math.max(-1, Math.min(1, D[2]))) * 180 / Math.PI;
  const sep = Math.acos(Math.max(-1, Math.min(1, D[0] * Math.cos(th) + D[2] * Math.sin(th)))) * 180 / Math.PI;
  if (h.onSurf) {
    const ax = axesMeta(R.params.om);
    ro.append(axName(ax.xl) + ' ', el('b', '', per(h.x).toFixed(1) + '°'), '  ' + axName(ax.yl) + ' ', el('b', '', per(h.y).toFixed(1) + '°'), '  →  ');
  }
  ro.append(tr('ro.az') + ' ', el('b', '', az.toFixed(1) + '°'), '  ' + tr('ro.el') + ' ', el('b', '', elv.toFixed(1) + '°'), '  ' + tr('ro.sep') + ' ', el('b', '', sep.toFixed(1) + '°'));
}

// ============================================================ 右栏: 解读
const KIND_ORDER = { mindev: -1, end: 0, turn: 1, cusp: 2, focus: 3, cross: 4, aper: 5, tan: 6, corner: 7 };
/** 三自由度末端点: 哪几段边在这里相接 */
function d3EpLabel(r, pr) {
  const P = R ? R.params : {};
  const nm = q => (q.src === 'slice' ? skyName(`端面|${q.z}|${q.fam}`, pr.faces, P.partial)
    : q.src === 'arc' ? tr('d3.arc', { d: q.d.toFixed(2), src: tr('d3.src.' + q.from) }) : tr('sky.zenEdge'));
  const parts = (r.pieces || []).map(nm);
  if (r.label && !parts.length) return epLabel(r.label, P.partial);
  return [...new Set(parts)].join(' ∩ ') || '—';
}

/** 末端点表 = 引擎的末端点 + (打开时) 最小偏向点 */
function mergeEps(pr) { return [...(pr.eps0 || []), ...(S.mdShow ? (pr.md || []) : [])]; }

/** 凹凸度卡片: 每条线 (二自由度按族, 一自由度整条弧) 的分类、κ 范围、凹向太阳的比例; 一自由度另给 ∫κ ds */
function renderKappa() {
  const card = $('kappaCard'), box = $('kappaBody');
  box.textContent = '';
  const T = R, P = T && T.params;
  if (!T) { card.hidden = true; return; }
  const th = theme(), multi = T.paths.length > 1, rows = [];
  T.paths.forEach((pr, k) => {
    if (pr.ori && pr.lines && pr.kapLines)
      pr.ori.fams.forEach((fm, fi) => {
        const ks = pr.kapLines.get(fm.name), fl = pr.lines.get(fm.name);
        if (!ks || !fl) return;
        const st = kappaStats(fl.sky, ks, 4);
        if (st) rows.push({ name: (multi ? pr.name + ' · ' : '') + famInfo(fm, pr.faces, P.partial).title, col: multi ? th.pathcol[k % 6] : th.palette[fi % th.palette.length], st, oneD: false });
      });
    if (P.dof3 && pr.sky) {                        // 三自由度: 外轮廓按曲线归并 (同一端面同一族 / 同一半径的圆弧算一条)
      const groups = new Map();
      pr.sky.forEach((s, fi) => {
        if (!s.ks) return;
        let g = groups.get(s.name);
        if (!g) groups.set(s.name, g = { fi, pts: [], ks: [] });
        g.pts.push(s.pts); g.ks.push(s.ks);
      });
      for (const [name, g] of groups) {
        const st = kappaStats(g.pts, g.ks, 3);
        if (st) rows.push({ name: (multi ? pr.name + ' · ' : '') + skyName(name, pr.faces, P.partial), col: multi ? th.pathcol[k % 6] : th.palette[skyColorIndex(pr, name, g.fi) % th.palette.length], st, oneD: false });
      }
    }
    if (pr.arcs1 && pr.kapArcs) {
      const st = kappaStats(pr.arcs1, pr.kapArcs, 3);
      if (st) rows.push({ name: (multi ? pr.name + ' · ' : '') + tr('kap.arc'), col: multi ? th.pathcol[k % 6] : th.palette[0], st, oneD: true });
    }
  });
  card.hidden = !rows.length;
  const f2 = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2);
  for (const r of rows) {
    const row = el('div', 'kap-row');
    const sw = el('span', 'swt'); sw.style.background = css(r.col);
    const t = el('div', 't');
    t.append(el('b', '', r.name), el('span', 'kap-cls kap-' + r.st.cls, tr('kap.cls.' + r.st.cls)));
    const d = el('div', 'd', tr('kap.range', { lo: f2(r.st.lo), hi: f2(r.st.hi) }) + ' · ' + tr('kap.cave', { p: r.st.cavePct.toFixed(0) })
      + (r.oneD ? ' · ' + tr('kap.int', { v: f2(r.st.integ * 180 / Math.PI).replace(/\.(\d)\d$/, '.$1') }) : ''));
    row.append(sw, t, d);
    box.append(row);
  }
}

function renderRead() {
  renderCurves();
  renderKappa();
  renderEndpoints();
  renderStats();
  $('intro').hidden = !!S.introDone;
}

function famKey(T, pr, fm) { return T.paths.length > 1 ? pr.name + '·' + fm.name : fm.name; }

function renderCurves() {
  const box = $('curves');
  box.textContent = '';
  const T = R;
  if (!T) { box.append(el('div', 'empty', tr('curves.empty'))); return; }
  const th = theme(), multi = T.paths.length > 1, P = T.params;
  let n = 0;
  T.paths.forEach((pr, k) => {
    if (multi) {
      const g = el('div', 'curve-group');
      const dot = el('i'); dot.style.background = css(th.pathcol[k % 6]);
      g.append(dot, document.createTextNode(pr.name));
      box.append(g);
    }
    if (pr.ori) {
      pr.ori.fams.forEach((fm, fi) => {
        n++;
        const info = famInfo(fm, pr.faces, P.partial), key = famKey(T, pr, fm), on = S.checked.has(key);
        const row = el('div', 'curve' + (on ? ' on' : ''));
        row.setAttribute('role', 'button'); row.tabIndex = 0;
        row.setAttribute('aria-pressed', String(on));
        const sw = el('span', 'swt');
        sw.style.background = css(S.view === 2 ? (KIND3D[fm.kind] || [0, 0, 0]) : multi ? th.pathcol[k % 6] : th.palette[fi % th.palette.length]);
        if (multi && S.view !== 2) sw.style.boxShadow = `0 0 0 2px ${css(th.palette[fi % th.palette.length], 0.35)}`;
        const t = el('div', 't');
        const flat = fm.kind === 6 && pr.ori.collapsed;      // 整块压成一条线: 焦散没有意义, 不画
        const same = fm.kind === 3 && pr.ori.parallel;       // 平行光路: 出射临界就是入射掠射
        t.append(el('b', '', info.title), el('code', '', info.tag));
        if (info.note) t.append(el('span', 'note', info.note));
        if (flat) t.append(el('span', 'note', tr('curves.noDraw')));
        if (same) t.append(el('span', 'note', tr('curves.sameAsEntry')));
        const q = el('button', 'qmark', '?'); q.dataset.term = info.term; q.setAttribute('aria-label', tr('curves.explain', { name: info.title }));
        t.append(q);
        const d = el('div', 'd', flat ? tr('curves.collapsed') : same ? tr('curves.parallelExit') : term(info.term).short);
        const hl = el('span', 'hl', tr(on ? 'curves.hlOn' : 'curves.hl'));
        row.append(sw, t, hl, d);
        const toggle = () => {
          if (S.checked.has(key)) S.checked.delete(key); else S.checked.add(key);
          save(); requestRender(); renderCurves();
        };
        row.addEventListener('click', e => { if (!e.target.closest('[data-term]')) toggle(); });
        row.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === row) { e.preventDefault(); toggle(); } });
        box.append(row);
      });
      if (S.sym && S.view === 1 && P.twoDof) box.append(el('div', 'mirror-note', mirrorNote(pr)));
      if (pr.ori.parallel) box.append(el('div', 'info-note', tr('curves.parallel')));
      if (P.zenHalf && k === T.paths.length - 1) box.append(el('div', 'info-note', tr('curves.zenHalf')));
    } else if (P.dof3 && pr.sky) {
      // 三自由度: 外轮廓由哪几种线组成 (同名的合成一行)
      const seen = new Map();
      pr.sky.forEach((s, fi) => {
        if (!seen.has(s.name)) seen.set(s.name, { fi, len: 0 });
        const a = s.pts; let L = 0;
        for (let i = 3; i < a.length; i += 3) L += Math.acos(Math.max(-1, Math.min(1, a[i] * a[i - 3] + a[i + 1] * a[i - 2] + a[i + 2] * a[i - 1])));
        seen.get(s.name).len += L * 180 / Math.PI;
      });
      for (const [name, { fi, len }] of seen) {
        n++;
        const row = el('div', 'curve static');
        const sw = el('span', 'swt'); sw.style.background = css(multi ? th.pathcol[k % 6] : th.palette[skyColorIndex(pr, name, fi) % th.palette.length]);
        const t = el('div', 't');
        t.append(el('b', '', skyName(name, pr.faces, P.partial)), el('code', '', tr('d3.len', { v: len.toFixed(len < 10 ? 1 : 0) })));
        const q = el('button', 'qmark', '?'); q.dataset.term = name.startsWith('圆弧|') ? 'arc3' : 'dof3'; t.append(q);
        row.append(sw, t, el('span'), el('div', 'd', tr(name.startsWith('圆弧|') ? 'd3.arcDesc' : name.endsWith('|端面像') ? 'd3.wholeSliceDesc' : 'd3.sliceDesc')));
        box.append(row);
      }
      if (pr.d3 && k === T.paths.length - 1) box.append(el('div', 'info-note', tr('d3.curvesNote', { c: pr.d3.circles.map(c => c.d.toFixed(2) + '°').join(', ') || '—' })));
      if (!pr.d3 && !pr.done) box.append(el('div', 'empty', tr('curves.pending', { name: pr.name })));
    } else if (pr.sky) {
      pr.sky.forEach((s, fi) => {
        n++;
        const row = el('div', 'curve static');
        const sw = el('span', 'swt'); sw.style.background = css(multi || S.view === 2 ? th.pathcol[k % 6] : th.palette[skyColorIndex(pr, s.name, fi) % th.palette.length]);
        const t = el('div', 't');
        t.append(el('b', '', skyName(s.name, pr.faces, P.partial)), el('code', '', tr('curves.pts', { n: s.pts.length / 3 })));
        const q = el('button', 'qmark', '?'); q.dataset.term = 'dof'; t.append(q);
        row.append(sw, t, el('span'), el('div', 'd', tr('curves.dof1')));
        box.append(row);
      });
    } else if (!pr.done) box.append(el('div', 'empty', tr('curves.pending', { name: pr.name })));
  });
  $('curveAside').textContent = n ? tr('curves.count', { n }) : '';
  $('curveFoot').hidden = !P.twoDof;
  $('hlFullRow').hidden = !P.twoDof;
}

function renderEndpoints() {
  const sum = $('epSum'), tbl = $('epTable');
  sum.textContent = ''; tbl.textContent = '';
  const T = R;
  $('epAside').textContent = '';
  if (!T) return;
  const d3 = !!T.params.dof3;
  const rows = [];
  let hidden = 0, pending = false;
  T.paths.forEach((pr, k) => {
    if (!pr.eps) { pending = true; return; }
    pr.eps.forEach((r, i) => { if (r.alive) rows.push({ pr, k, i, r }); else hidden++; });
  });
  for (const K of EP_KINDS) {
    const cnt = rows.filter(x => x.r.kind === K.kind).length;
    if (cnt === 0 && ((K.kind === 'cross' && !T.params.partial) || (K.kind === 'aper' && !T.params.real))) continue;
    if (cnt === 0 && ((K.kind === 'tan' || K.kind === 'corner') !== d3)) continue;
    if (cnt === 0 && (K.kind === 'focus' || K.kind === 'mindev')) continue;
    const b = el('button', 'epk' + (cnt ? '' : ' zero'));
    b.dataset.term = K.term;
    b.append(el('span', 'gl gl-' + K.kind, K.glyph), el('span', 'n', String(cnt)), el('span', 'nm', tr(K.key)));
    sum.append(b);
  }
  if (hidden) {
    const b = el('button', 'epk');
    b.dataset.term = 'ep_hidden';
    b.append(el('span', 'gl', '–'), el('span', 'n', String(hidden)), el('span', 'nm', tr('eps.hidden')));
    sum.append(b);
  }
  if (pending) { tbl.append(el('div', 'empty', tr('eps.pending'))); return; }
  $('epAside').textContent = rows.length ? tr('eps.count', { n: rows.length }) : '';
  if (!rows.length) { tbl.append(el('div', 'empty', tr('eps.none'))); return; }
  rows.sort((a, b) => (KIND_ORDER[a.r.kind] - KIND_ORDER[b.r.kind]) || (a.r.az - b.r.az));
  const ax = axesMeta(T.params.om);
  const hd = el('div', 'eph');
  // 三自由度: 第一列 = 第三个角 (原像所在的那一层), 第二列 = 偏向角
  if (d3) hd.append(el('span'), el('span', '', d3Axes().z), el('span', '', 'δ'), el('span', '', tr('eps.az')), el('span', '', tr('eps.el')));
  else hd.append(el('span'), el('span', '', axName(ax.xl)), el('span', '', axName(ax.yl)), el('span', '', tr('eps.az')), el('span', '', tr('eps.el')));
  tbl.append(hd);
  const multi = T.paths.length > 1;
  const f3 = v => (Math.abs(v) < 5e-4 ? 0 : v).toFixed(2);
  for (const x of rows) {
    const r = x.r, K = EP_KINDS.find(k => k.kind === r.kind);
    const b = el('button', 'epr');
    const c1 = d3 ? (r.box && r.box.length ? [...new Set(r.box.map(q => q[2].toFixed(1)))].join('/') : '–') : r.sc.toFixed(1), c2 = d3 ? r.d.toFixed(2) : r.sw.toFixed(1);
    b.append(el('span', 'gl gl-' + r.kind, K.glyph), el('span', 'v', c1), el('span', 'v', c2),
             el('span', 'v', f3(r.az)), el('span', 'v', f3(r.el)));
    const lbl = el('span', 'lbl');
    if (multi) lbl.append(el('span', 'pn', x.pr.name + '  '));
    lbl.append(document.createTextNode(tr(K.key) + ': ' + (r.kind === 'mindev' ? tr('md.row', { d: r.d.toFixed(2), where: tr('md.at.' + r.at) }) + (r.global ? tr('md.global') : '')
      : d3 ? d3EpLabel(r, x.pr) : epLabel(r.label, T.params.partial))));
    b.append(lbl);
    b.title = `${tr(K.key)} — ${term(K.term).short}`;
    b.addEventListener('mouseenter', () => { S.hoverEp = { k: x.k, i: x.i }; requestRender(); });
    b.addEventListener('mouseleave', () => { S.hoverEp = null; requestRender(); });
    b.addEventListener('focus', () => { S.hoverEp = { k: x.k, i: x.i }; requestRender(); });
    b.addEventListener('blur', () => { S.hoverEp = null; requestRender(); });
    b.addEventListener('click', () => focusEndpoint(r, x.k, x.i));
    tbl.append(b);
  }
}

function focusEndpoint(r, k, i) {
  if (d3ViewOn()) return;
  if (S.view === 2) { view3d.focusEp(k, i); return; }
  if (S.view === 3) { sphere.focusDir(r.D); return; }
  if (S.view === 0) {
    S.az = ((-r.az % 360) + 360) % 360; S.el = r.el;
    S.fov = Math.min(S.fov, 120); clampFov();
  } else {
    S.xc = r.sc; S.yc = r.sw;
    if (S.xw > 120) { S.xw = 90; S.yw = 90; }
  }
  syncCam(); requestRender(); save();
}

function renderStats() {
  const box = $('stats');
  box.textContent = '';
  const T = R;
  $('statsAside').textContent = '';
  if (!T) return;
  const g = el('div', 'grid');
  const ms = v => (Number.isFinite(v) ? (v >= 1000 ? (v / 1000).toFixed(2) + ' s' : v.toFixed(0) + ' ms') : '…');
  const th = theme(), multi = T.paths.length > 1;
  let maxMs = 0;
  T.paths.forEach((pr, k) => {
    const hd = el('div', 'hd');
    if (multi) { const d = el('i'); d.style.background = css(th.pathcol[k % 6]); hd.append(d); }
    hd.append(document.createTextNode(pr.name));
    g.append(hd);
    const add = (a, b) => g.append(el('span', 'k2', a), el('span', '', b));
    const nSky = (pr.sky || []).reduce((s, x) => s + x.pts.length / 3, 0);
    add(tr('stats.pts'), pr.sky ? `${nSky} / ${pr.mc.length / 3}` : '…');
    add(tr('stats.trace'), ms(pr.traceMs));
    if (pr.parts.includes('dof3')) {
      add(tr('stats.slices'), ms(pr.sliceMs));
      add(tr('stats.d3'), ms(pr.d3Ms));
    }
    if (pr.parts.includes('ori')) {
      add(tr('stats.ori'), ms(pr.oriMs));
      add(tr('stats.eps'), ms(pr.epsMs));
      add(tr('stats.lines'), ms(pr.linesMs));
    }
    if (pr.bandMs !== undefined) add(tr('stats.band'), ms(pr.bandMs));
    if (pr.mdMs !== undefined) add(tr('stats.md'), ms(pr.mdMs));
    if (pr.kapMs !== undefined) add(tr('stats.kap'), ms(pr.kapMs));
    add(tr('stats.total'), ms(pr.totalMs));
    if (pr.error) g.append(el('span', 'err', pr.error.split('\n')[0]));
    maxMs = Math.max(maxMs, pr.totalMs || 0);
  });
  box.append(g);
  if (maxMs) $('statsAside').textContent = ms(maxMs);
}

// ============================================================ 位置查看 (取向平面单击)
function probeAt(mx, my) {
  const plot = $('plot');
  const area = oriArea(plot.clientWidth, plot.clientHeight);
  if (mx < area.X || mx > area.X + area.W || my < area.Y || my > area.Y + area.H) return;
  probeDeg((S.xc - S.xw / 2) + (mx - area.X) / area.W * S.xw, (S.yc + S.yw / 2) - (my - area.Y) / area.H * S.yw);
}
/** 位置查看: 取向平面上 (px, py)° 处 (平面图单击或环面单击) */
function probeDeg(px, py) {
  S.probe = { x: px, y: py };
  requestRender();
  if (!R || !R.params.twoDof) return;
  const T = R, P = S.probe;
  $('probeCard').hidden = false;
  if (S.tab === 'setup') $('tabBadge').classList.add('on');
  const body = $('probeBody');
  body.textContent = '';
  const ax = axesMeta(T.params.om), per = v => ((v % 360) + 360) % 360;
  body.append(el('div', 'probe-pos', `${axName(ax.xl)} = ${per(px).toFixed(2)}°   ${axName(ax.yl)} = ${per(py).toFixed(2)}°`));
  Promise.all(T.paths.map(pr => (pr.ori ? pool.request(pr.oriSlot, { type: 'probe', x: px, y: py }) : Promise.resolve(null))))
    .then(list => {
      if (T !== R || S.probe !== P) return;
      const multi = T.paths.length > 1, th = theme();
      list.forEach((d, k) => { if (d) body.append(probeBlock(d, multi ? th.pathcol[k % 6] : null, T.params)); });
    });
}

function probeBlock(d, col, P) {
  const box = el('div', 'probe-path');
  const h = el('h4');
  if (col) { const i = el('i'); i.style.background = css(col); h.append(i); }
  h.append(document.createTextNode(tr('probe.path', { name: d.name })));
  box.append(h);
  const sg = v => (v < 0 ? '−' : '+') + Math.abs(v).toFixed(3);
  const ck = (state, text, code) => {
    const r = el('div', 'ck ' + state);
    r.append(el('span', 'm', state === 'ok' ? '✓' : state === 'bad' ? '✗' : '–'), el('span', '', text), el('code', '', code));
    box.append(r);
  };
  const tol = 1e-8, faces = d.faces, f0 = faces[0], fE = faces[faces.length - 1], ext = faces.length === 1;
  ck(d.g0 >= -tol ? 'ok' : 'bad', tr(d.g0 >= -tol ? (ext ? 'probe.extLit' : 'probe.lit') : 'probe.unlit', { f: f0 }), `g₀ = ${sg(d.g0)}`);
  d.qs.forEach((q, i) => {
    const f = faces[i + 1];
    ck(q <= tol ? 'ok' : 'bad', tr(q <= tol ? 'probe.hit' : 'probe.miss', { f }), `q${i + 1} = ${sg(q)}`);
    const tir = q >= -SqK - tol;
    if (tir) ck('ok', tr('probe.tir', { f }), `≥ −0.846`);
    else if (d.partial) ck('na', tr('probe.partial', { f }), `< −0.846`);
    else ck('bad', tr('probe.leak', { f }), `< −0.846`);
  });
  const ex = d.qE <= -SqK + 1e-6;
  if (!ext) ck(ex ? 'ok' : 'bad', tr(ex ? 'probe.out' : 'probe.trapped', { f: fE }), `q_E = ${sg(d.qE)}`);   // 外反射没有出射这一步
  if (P.real && Number.isFinite(d.margin)) {
    const okA = d.margin > -1e-6 * Math.max(1, P.h);
    ck(okA ? 'ok' : 'bad', tr(okA ? 'probe.apOk' : 'probe.apBad'), tr('probe.margin', { v: sg(d.margin) }));
  }
  const v = el('div', 'verdict ' + (d.ok ? 'ok' : 'bad'));
  v.textContent = d.ok ? tr('probe.ok', { az: d.az.toFixed(1), el: d.el.toFixed(1) }) : tr('probe.bad');
  box.append(v);
  return box;
}

function clearProbe() { S.probe = null; $('probeCard').hidden = true; requestRender(); }

// ============================================================ 界面语言
function localize() {
  applyI18n();
  if (typeof tour !== 'undefined' && tour) tour.relocalize();
  document.title = tr('app.title');
  $('metaDesc').setAttribute('content', tr('app.desc'));
  $('selLang').value = S.lang;
  for (const sel of [$('selLens'), $('selLens2'), $('selLens3')]) lensNames().forEach((n, i) => { if (sel.options[i]) sel.options[i].textContent = n; });
  $('presetsPop').textContent = ''; buildPresets();
  glossary.rebuild();
  syncMode(); syncView(); syncCam(); syncMore(parsePaths(S.path)); renderChain();
  const paths = parsePaths(S.path);
  if (paths) renderCrumbs(paths);
  setStatus(...lastStatus);
  if (lastStatus[0] !== 'busy') $('progress').classList.toggle('on', liftBusy > 0);
  $('btnLift').textContent = tr(view3d.lift > 0.5 ? 'v3.lower' : 'v3.raise');
  if (S.probe) { $('probeCard').hidden = true; S.probe = null; }   // 位置查看的文字是当时生成的, 换语言后收起
  renderRead();
  renderIsoNote();
  view3d.requestDraw();
  sphere.requestDraw();
  requestRender();
}

function setLanguage(code) {
  S.langPicked = true;
  S.lang = setLang(code);
  localize();
  save();
}

// ============================================================ 镜头
function clampFov() { S.fov = Math.max(1, Math.min(fovMax(S.lens), S.fov)); }
function clampOri() { S.xw = Math.max(2, Math.min(360, S.xw)); S.yw = Math.max(2, Math.min(360, S.yw)); }
function resetOriView() {
  const ax = axesMeta(modeParams(S.mode, S.fixed).om);
  S.xw = ax.x1 - ax.x0; S.yw = ax.y1 - ax.y0; S.xc = (ax.x0 + ax.x1) / 2; S.yc = (ax.y0 + ax.y1) / 2;
  if (R) R.oriLocal = null;
  syncCam();
}
function lookAt(az, elv, fov) {
  S.az = ((az % 360) + 360) % 360; S.el = elv;
  if (fov) { S.fov = fov; clampFov(); }
  syncCam(); requestRender(); save();
}
const worldAz = () => { let a = -S.az; a = ((a % 360) + 540) % 360 - 180; return a; };
function syncCam() {
  const set = (id, v) => { if (document.activeElement !== $(id)) $(id).value = String(Math.round(v * 10) / 10); };
  set('inAz', worldAz()); set('inEl', S.el); set('inFov', S.fov);
  $('btnCamNum').textContent = S.lens === 5 ? tr('cam.allSky') : `${Math.round(S.fov)}°`;
  $('selLens').value = S.lens; $('selLens2').value = S.lens; $('selLens3').value = S.lens;
  $('inFov').disabled = S.lens === 5;
  $('oriZoomVal').textContent = `${Math.round(S.xw)}°`;
}

function syncView() {
  const d3v = d3ViewOn(), v3 = S.view === 2 && !d3v, sph = S.view === 3;
  document.querySelectorAll('#viewSeg button').forEach(b => b.classList.toggle('on', +b.dataset.view === S.view));
  const tor = torusOn();
  $('cv').hidden = S.view === 2 || sph || tor || d3v; $('cv3').hidden = !v3; $('cv3o').hidden = !v3; $('cv4').hidden = !sph; $('cv4o').hidden = !sph;
  $('cv5').hidden = !tor; $('cv5o').hidden = !tor;
  $('cv6').hidden = !d3v; $('cv6o').hidden = !d3v;
  $('camD3').hidden = !d3v;
  $('d3Q').dataset.term = S.view === 1 ? 'space3' : 'lift3d3';
  document.querySelectorAll('#viewSeg button').forEach(b => {          // 三自由度时 "取向平面" 变成 "取向空间"
    if (+b.dataset.view === 1) b.textContent = tr(d3On() ? 'view.space' : 'view.ori');
  });
  $('camSky').hidden = S.view !== 0;
  $('camOri').hidden = S.view !== 1 || d3v;
  document.querySelectorAll('#oriSeg button').forEach(b => b.classList.toggle('on', (b.dataset.torus === '1') === S.oriTorus));
  $('oriTorusCam').hidden = !S.oriTorus; $('oriFlatCam').hidden = S.oriTorus; $('oriFlatZoom').hidden = S.oriTorus;
  $('cam3d').hidden = !v3;
  d3view.setActive(d3v);
  $('camSph').hidden = !sph;
  $('viewQ').dataset.term = d3v ? (S.view === 1 ? 'space3' : 'lift3d3') : ['sky', 'oriplane', 'lift3d', 'sphere'][S.view];
  $('app').classList.toggle('view-ori', S.view === 1);
  $('app').classList.toggle('view-3d', v3);
  document.querySelectorAll('[data-l2]').forEach(e => { e.textContent = tr(v3 ? e.dataset.l3 : e.dataset.l2); });
  view3d.setActive(v3);
  sphere.setActive(sph);
  torus.setActive(tor);
  updateReadout(null);
  renderCurves();
}

function syncMode() {
  renderName();
  document.querySelectorAll('#modes button').forEach(b => {
    const on = +b.dataset.mode === S.mode;
    b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on));
    b.querySelector('.mode-name').textContent = modeInfo(+b.dataset.mode).name;
  });
  const mi = modeInfo(S.mode);
  $('modeDesc').textContent = mi.desc;
  $('fixedRow').hidden = S.mode === 1;
  $('lbFixed').textContent = mi.label;
  $('slFixed').min = mi.min; $('slFixed').max = mi.max;
  $('slFixed').value = S.fixed;
  if (document.activeElement !== $('inFixed')) $('inFixed').value = S.fixed;
  $('fixedNote').textContent = mi.note;
  const lw = S.mode === 3;
  $('zenRow').hidden = !lw; $('zenNote').hidden = !lw;
  document.querySelectorAll('#zenSeg button').forEach(b => {
    const on = (b.dataset.zen === '1') === S.zenHalf;
    b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on));
  });
  $('zenNote').textContent = tr(S.zenHalf ? 'zen.noteHalf' : 'zen.noteFull');
  // 第三个角: 固定 / 一段范围 (柱晶 ζ、板晶摆幅、Lowitz roll; Parry 没有)
  const canRange = S.mode !== 2;
  $('rangeRow').hidden = !canRange;
  document.querySelectorAll('#rangeSeg button').forEach(b => {
    const on = (b.dataset.range === '1') === !!S.range;
    b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on));
  });
  const rOn = canRange && S.range;
  $('range2Row').hidden = !rOn; $('rangeNote').hidden = !rOn;
  if (rOn) {
    const lim = S.mode === 1 ? [0, 90] : S.mode === 0 ? [0, 180] : [0, 360];
    $('lbFixed2').textContent = tr(S.mode === 1 ? 'range.tilt' : 'range.to', { sym: S.mode === 3 ? 'roll' : 'ζ' });
    $('slFixed2').min = lim[0]; $('slFixed2').max = lim[1]; $('slFixed2').value = S.fixed2;
    if (document.activeElement !== $('inFixed2')) $('inFixed2').value = S.fixed2;
    const rs = rangeSpec();
    $('rangeNote').textContent = rs ? tr('range.note', { sym: rs.kind === 'low' ? 'roll' : 'ζ', lo: fmt(rs.lo), hi: fmt(rs.hi) }) : tr('range.narrow');
  }
}

// ============================================================ 读数 (鼠标处)
function updateReadout(e) {
  const ro = $('readout');
  ro.textContent = '';
  const hint = tr(d3ViewOn() ? 'hint.d3' : torusOn() ? 'hint.torus' : ['hint.sky', 'hint.ori', 'hint.3d', 'hint.sph'][S.view]);
  if (!e) { ro.append(el('span', '', hint)); return; }
  const r = $('cv').getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  if (S.view === 0) {
    const D = renderer.proj.unproject(x, y);
    if (!D) { ro.append(el('span', '', hint)); return; }
    const az = Math.atan2(D[1], D[0]) * 180 / Math.PI, elv = Math.asin(Math.max(-1, Math.min(1, D[2]))) * 180 / Math.PI;
    const A = LP.A3, sep = Math.acos(Math.max(-1, Math.min(1, D[0] * A[0] + D[1] * A[1] + D[2] * A[2]))) * 180 / Math.PI;
    ro.append(tr('ro.az') + ' ', el('b', '', az.toFixed(1) + '°'), '  ' + tr('ro.el') + ' ', el('b', '', elv.toFixed(1) + '°'), '  ' + tr('ro.sep') + ' ', el('b', '', sep.toFixed(1) + '°'));
  } else {
    const area = oriArea(r.width, r.height);
    if (x < area.X || x > area.X + area.W || y < area.Y || y > area.Y + area.H) { ro.append(el('span', '', hint)); return; }
    readoutOri((S.xc - S.xw / 2) + (x - area.X) / area.W * S.xw, (S.yc + S.yw / 2) - (y - area.Y) / area.H * S.yw);
  }
}
/** 取向平面 (平面图或环面) 上 (px, py)° 的读数; px 为 null = 不在图上 */
function readoutOri(px, py) {
  if (px === null) { updateReadout(null); return; }
  const ro = $('readout');
  ro.textContent = '';
  const ax = axesMeta(R ? R.params.om : modeParams(S.mode, S.fixed).om), per = v => ((v % 360) + 360) % 360;
  ro.append(axName(ax.xl) + ' ', el('b', '', per(px).toFixed(1) + '°'), '  ' + axName(ax.yl) + ' ', el('b', '', per(py).toFixed(1) + '°'));
}

// ============================================================ 鼠标 / 触控
function initPointer() {
  const cv = $('cv');
  const pts = new Map();
  let drag = null, pinchD = 0;
  const pinchDist = () => { const a = [...pts.values()]; return Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y); };
  cv.addEventListener('pointerdown', e => {
    cv.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false };
    else { if (drag) drag.moved = true; pinchD = pinchDist(); }
    closePops();
  });
  cv.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) { if (e.pointerType === 'mouse') updateReadout(e); return; }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size >= 2) {
      const d = pinchDist();
      if (pinchD > 0 && d > 0) zoom(pinchD / d);
      pinchD = d;
      return;
    }
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (dx === 0 && dy === 0) return;
    drag.x = e.clientX; drag.y = e.clientY;
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 3) drag.moved = true;
    if (!drag.moved) return;
    if (!dragging) { dragging = true; cv.classList.add('dragging'); }
    const W = cv.clientWidth, H = cv.clientHeight;
    if (S.view === 0 && S.lens === 5) {
      S.az = ((S.az + dx * 180 / Math.max(1, Math.min(W / 2, H))) % 360 + 360) % 360;
    } else if (S.view === 0) {
      const scale = S.fov / Math.max(200, Math.min(W, H));
      S.az = ((S.az - dx * scale) % 360 + 360) % 360;         // 内容跟随光标
      S.el = Math.max(-90, Math.min(90, S.el + dy * scale));
    } else {
      const area = oriArea(W, H);
      if (area.W > 10) { S.xc -= dx * S.xw / area.W; S.yc += dy * S.yw / area.H; }
    }
    syncCam(); requestRender();
    if (e.pointerType === 'mouse') updateReadout(e);
  });
  const up = e => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size > 0) { pinchD = pts.size >= 2 ? pinchDist() : 0; return; }
    const wasDrag = dragging;
    dragging = false; cv.classList.remove('dragging');
    if (drag && !drag.moved && S.view === 1 && e.type === 'pointerup') {
      const r = cv.getBoundingClientRect(); probeAt(e.clientX - r.left, e.clientY - r.top);
    }
    drag = null;
    if (wasDrag) { requestRender(); save(); }
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
  cv.addEventListener('pointerleave', () => updateReadout(null));
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    let dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
    dy = Math.max(-100, Math.min(100, dy));
    zoom(Math.exp(dy * 0.0014));               // 一格滚轮 ≈ ×1.15 / ×0.87 (同原窗体)
  }, { passive: false });
}

function zoom(f) {
  if (S.view === 0) { if (S.lens === 5) return; S.fov *= f; clampFov(); }
  else { S.xw *= f; S.yw *= f; clampOri(); }
  syncCam(); requestRender(); save();
}

// ============================================================ 弹出层
function closePops(except) {
  for (const [pop, btn] of [['layersPop', 'btnLayers'], ['presetsPop', 'btnPresets']]) {
    if (pop === except) continue;
    $(pop).hidden = true;
    $(btn).setAttribute('aria-expanded', 'false');
  }
}
function togglePop(pop, btn) {
  const show = $(pop).hidden;
  closePops(pop);
  $(pop).hidden = !show;
  $(btn).setAttribute('aria-expanded', String(show));
  return show;
}

function buildPresets() {
  const box = $('presetsPop');
  for (const p of PRESETS) {
    const b = el('button', 'preset');
    b.setAttribute('role', 'menuitem');
    const mi = modeInfo(p.mode);
    const txt = L().presets[p.id];
    b.append(el('b', '', txt.name), el('code', '', p.path),
             el('span', 'meta', `${mi.name}${p.mode === 1 ? '' : ' · ' + mi.sym + ' ' + p.fixed + '°'} · ${tr('preset.sun', { v: p.sun })}`),
             el('span', '', txt.note));
    b.addEventListener('click', () => applyPreset(p));
    box.append(b);
  }
}

/** 教程用的演示状态: 光路 / 取向 / 太阳 / 视图一次摆好 (蓝边、真实晶体关掉, 免得画面和讲的不一样) */
function tourDemo(p) {
  closePops();
  S.partial = false; $('ckPartial').checked = false;
  S.real = false; $('ckReal').checked = false;
  S.sunR = 0; $('inSunR').value = 0;
  S.mode = p.mode; S.fixed = p.fixed; S.sun = p.sun; S.sym = true; S.zenHalf = false; S.range = false;
  $('inSun').value = p.sun; $('slSun').value = p.sun; $('ckSym').checked = true;   // 镜像那一半也画上: 幻日要成对
  for (const k of ['lens', 'az', 'el', 'fov', 'xw', 'yw', 'xc', 'yc']) S[k] = DEFAULTS[k];     // 相机回到默认, 免得重看教程时还是放大的
  clampFov(); syncCam();
  syncMode();
  S.view = p.view; S.oriTorus = false;
  syncView();
  setPathText(p.path);
  compute();
}

function applyPreset(p) {
  closePops();
  S.mode = p.mode; S.fixed = p.fixed; S.sun = p.sun; S.sym = !!p.sym; S.zenHalf = false;
  $('inSun').value = p.sun; $('slSun').value = p.sun; $('ckSym').checked = S.sym;
  syncMode();
  if (p.cam) { S.az = p.cam[0]; S.el = p.cam[1]; S.fov = p.cam[2]; clampFov(); syncCam(); }
  if (S.view === 1) S.view = 0;
  syncView();
  setPathText(p.path);
  compute();
}

// ============================================================ 导出
function exportPng() {
  const now = new Date(), p2 = n => String(n).padStart(2, '0');
  const name = `halo_${(R ? R.paths.map(p => p.name).join('_') : 'empty')}_${(d3ViewOn() ? (S.view === 1 ? 'space' : 'lift3') : torusOn() ? 'torus' : ['sky', 'orient', '3d', 'sphere'][S.view])}_${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}.png`;
  const done = blob => {
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  if (d3ViewOn()) { d3view.snapshot(done); return; }
  if (S.view === 2) { view3d.snapshot(done); return; }
  if (S.view === 3) { sphere.snapshot(done); return; }
  if (torusOn()) { torus.snapshot(done); return; }
  doRender(true);
  $('cv').toBlob(blob => { doRender(false); done(blob); }, 'image/png');
}

// ============================================================ 绑定
function bindNum(inputId, apply) {
  const inp = $(inputId);
  const go = () => { const v = parseFloat(inp.value); if (Number.isFinite(v)) apply(v); };
  inp.addEventListener('change', go);
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
}

function initControls() {
  // ---- 语言 ----
  for (const l of LANGS) { const o = el('option', '', l.label); o.value = l.code; $('selLang').append(o); }
  $('selLang').value = S.lang;
  $('selLang').addEventListener('change', () => setLanguage($('selLang').value));

  // ---- ① 光路 ----
  $('inPath').value = S.path;
  $('inPath').addEventListener('input', () => { renderChain(); clearTimeout(editTimer); });
  $('inPath').addEventListener('keydown', e => { if (e.key === 'Enter') compute(); });
  $('inPath').addEventListener('change', compute);
  $('btnCompute').addEventListener('click', compute);
  $('btnBack').addEventListener('click', () => {
    let t = $('inPath').value.replace(/\s+$/, '');
    t = /[,，;；]$/.test(t) ? t.replace(/[,，;；]\s*$/, '') : t.replace(/-?\d*$/, '');
    setPathText(t.replace(/[-\s]+$/, ''), parsePaths(t) ? 550 : undefined);
  });
  $('btnNewPath').addEventListener('click', () => {
    const t = $('inPath').value.trim();
    setPathText(t && !/[,，]$/.test(t) ? t + ', ' : t);
    $('inPath').focus();
  });
  $('btnClear').addEventListener('click', () => { setPathText(''); $('inPath').focus(); });
  $('btnPresets').addEventListener('click', e => {
    e.stopPropagation();
    if (togglePop('presetsPop', 'btnPresets')) {
      const r = $('btnPresets').getBoundingClientRect(), pop = $('presetsPop');
      const w = Math.min(340, window.innerWidth - 24);
      pop.style.left = Math.max(12, Math.min(window.innerWidth - w - 12, r.left)) + 'px';
      pop.style.top = (r.bottom + 6) + 'px';
      pop.style.maxHeight = (window.innerHeight - r.bottom - 18) + 'px';
    }
  });
  buildPresets();

  // ---- ② 取向 ----
  document.querySelectorAll('#zenSeg button').forEach(b => b.addEventListener('click', () => {
    const half = b.dataset.zen === '1';
    if (half === S.zenHalf) return;
    S.zenHalf = half; syncMode(); compute();
  }));
  document.querySelectorAll('#modes button').forEach(b => b.addEventListener('click', () => {
    if (S.mode === +b.dataset.mode) return;
    S.mode = +b.dataset.mode; syncMode(); compute();
  }));
  $('slFixed').addEventListener('input', () => { $('inFixed').value = $('slFixed').value; });
  $('slFixed').addEventListener('change', () => { S.fixed = +$('slFixed').value; compute(); });
  bindNum('inFixed', v => { S.fixed = v; $('slFixed').value = v; compute(); });
  document.querySelectorAll('#rangeSeg button').forEach(b => b.addEventListener('click', () => {
    const on = b.dataset.range === '1';
    if (on === !!S.range) return;
    S.range = on;
    // 区间另一端的默认值: 柱晶往下 15°, 板晶摆幅 8°, Lowitz roll 往上 20°
    if (on && (S.mode === 1 ? !(S.fixed2 > 0 && S.fixed2 <= 90) : Math.abs(S.fixed2 - S.fixed) < 0.5 || (S.mode === 0 && (S.fixed2 < 0 || S.fixed2 > 180))))
      S.fixed2 = S.mode === 1 ? 8 : S.mode === 0 ? Math.max(0, S.fixed - 15) : S.fixed + 20;
    syncMode(); compute();
  }));
  $('slFixed2').addEventListener('input', () => { $('inFixed2').value = $('slFixed2').value; });
  $('slFixed2').addEventListener('change', () => { S.fixed2 = +$('slFixed2').value; syncMode(); compute(); });
  bindNum('inFixed2', v => { S.fixed2 = v; $('slFixed2').value = v; syncMode(); compute(); });
  document.querySelectorAll('[data-d3view]').forEach(b => b.addEventListener('click', () => d3view.goView(b.dataset.d3view)));

  // ---- ③ 太阳 ----
  $('inSun').value = S.sun; $('slSun').value = S.sun;
  $('slSun').addEventListener('input', () => { $('inSun').value = $('slSun').value; });
  $('slSun').addEventListener('change', compute);
  bindNum('inSun', v => { $('slSun').value = v; compute(); });

  // ---- 更多 ----
  $('more').open = !!S.moreOpen;
  $('more').addEventListener('toggle', () => { S.moreOpen = $('more').open; save(); });
  $('ckPartial').checked = S.partial;
  $('ckPartial').addEventListener('change', () => { S.partial = $('ckPartial').checked; compute(); renderName(); });   // 名字卡片里列的光路随反射规则变
  const apexInputs = [['inUpDeg', 'apexUp'], ['inLoDeg', 'apexLo'], ['inUpA', 'upA'], ['inUpB', 'upB'], ['inLoA', 'loA'], ['inLoB', 'loB']];
  for (const [id, key] of apexInputs) {
    $(id).value = S[key];
    bindNum(id, v => { S[key] = key.length === 3 ? Math.round(v) : v; compute(); });
  }
  $('selApex').value = String(S.apexMode);
  $('selApex').addEventListener('change', () => {
    readApex();
    S.apexMode = +$('selApex').value;
    if (S.apexMode === 1) { [S.upA, S.upB] = millerFromApexDeg(S.apexUpEff); [S.loA, S.loB] = millerFromApexDeg(S.apexLoEff); }
    else { S.apexUp = Math.round(S.apexUpEff * 100) / 100; S.apexLo = Math.round(S.apexLoEff * 100) / 100; }
    for (const [id, key] of apexInputs) $(id).value = S[key];
    compute();
  });
  $('ckReal').checked = S.real;
  $('ckReal').addEventListener('change', () => { S.real = $('ckReal').checked; compute(); });
  document.querySelectorAll('[data-d]').forEach(inp => {
    const i = +inp.dataset.d;
    inp.value = S.dist[i];
    bindNum(inp.id || (inp.id = 'inD' + (i + 3)), v => { S.dist[i] = v; compute(); });
  });
  $('inH').value = S.h;
  bindNum('inH', v => { S.h = v; compute(); });
  $('inHU').value = S.hU; $('inHL').value = S.hL;
  bindNum('inHU', v => { S.hU = v; compute(); });
  bindNum('inHL', v => { S.hL = v; compute(); });
  $('btnRealReset').addEventListener('click', () => {
    S.dist = [1, 1, 1, 1, 1, 1]; S.h = 1; S.hU = 0.5; S.hL = 0.5;
    document.querySelectorAll('[data-d]').forEach(e => { e.value = 1; });
    $('inH').value = 1; $('inHU').value = 0.5; $('inHL').value = 0.5;
    compute();
  });

  // ---- 图上浮动工具 ----
  document.querySelectorAll('#viewSeg button').forEach(b => b.addEventListener('click', () => {
    S.view = +b.dataset.view; syncView(); requestRender(); save();
  }));
  const chip = $('chipEps');
  const syncChip = () => chip.setAttribute('aria-pressed', String(S.endpoints));
  syncChip();
  chip.addEventListener('click', () => { S.endpoints = !S.endpoints; syncChip(); requestRender(); save(); });
  $('btnLayers').addEventListener('click', e => { e.stopPropagation(); togglePop('layersPop', 'btnLayers'); });
  for (const [id, key] of [['ckArcs', 'arcs'], ['ckMc', 'mc'], ['ckLines', 'lines'], ['ckDots', 'dots'], ['ckSym', 'sym'], ['ckMdCircle', 'mdCircle'], ['ckMinDev', 'mdShow'], ['ckKappa', 'kappa']]) {
    $(id).checked = S[key];
    $(id).addEventListener('change', () => {
      S[key] = $(id).checked;
      if (key === 'mdShow') { S.hoverEp = null; for (const T of [R, Rnext]) if (T) for (const pr of T.paths) if (pr.eps0) pr.eps = mergeEps(pr); renderEndpoints(); }
      requestRender(); if (key === 'sym') renderCurves(); save();
    });
  }
  for (const [id, out, key] of [['slLineW', 'outLineW', 'lineW'], ['slMcSize', 'outMcSize', 'mcSize']]) {
    $(id).value = S[key]; $(out).textContent = S[key];
    $(id).addEventListener('input', () => { S[key] = +$(id).value; $(out).textContent = S[key]; requestRender(); save(); });
  }
  for (const sel of [$('selLens'), $('selLens2'), $('selLens3')]) {   // 工具条 / 窄屏「图层」菜单 / 左栏「相机」
    lensNames().forEach((n, i) => { const o = el('option', '', n); o.value = i; sel.append(o); });
    sel.value = S.lens;
    sel.addEventListener('change', () => { S.lens = +sel.value; clampFov(); syncCam(); requestRender(); save(); });
  }
  document.querySelectorAll('[data-look]').forEach(b => b.addEventListener('click', () => {
    const sun = R ? R.params.sun : S.sun;
    if (b.dataset.look === 'sun') lookAt(0, sun);
    else if (b.dataset.look === 'anti') lookAt(180, sun);
    else lookAt(S.az, 90);                       // 只抬到天顶, 保留当前方位 (不把画面扭回方位 0)
  }));
  document.querySelectorAll('[data-zoom]').forEach(b => b.addEventListener('click', () => zoom(b.dataset.zoom === 'in' ? 0.8 : 1.25)));
  $('btnCamNum').addEventListener('click', () => {           // 精确数值在左栏「相机」里
    setTab('setup');
    $('stepCam').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    $('stepCam').classList.remove('flash'); void $('stepCam').offsetWidth; $('stepCam').classList.add('flash');
    if (S.lens !== 5) $('inFov').focus();
  });
  bindNum('inAz', v => { S.az = ((-v % 360) + 360) % 360; syncCam(); requestRender(); save(); });
  bindNum('inEl', v => { S.el = Math.max(-90, Math.min(90, v)); syncCam(); requestRender(); save(); });
  bindNum('inFov', v => { S.fov = v; clampFov(); syncCam(); requestRender(); save(); });
  $('btnOriReset').addEventListener('click', () => { resetOriView(); requestRender(); save(); });
  document.querySelectorAll('[data-view3]').forEach(b => b.addEventListener('click', () => view3d.goView(b.dataset.view3)));
  document.querySelectorAll('[data-sph]').forEach(b => b.addEventListener('click', () => sphere.goView(b.dataset.sph)));
  $('btnRuled').addEventListener('click', () => {
    S.ruled = !S.ruled;
    if (S.ruled && R && R.params.twoDof && !R.paths.some(pr => pr.ori && pr.ori.fams.some(fm => S.ruledSel.includes(famKey(R, pr, fm)))))
      S.ruledSel = [...S.ruledSel, ...R.paths.flatMap(pr => (pr.ori ? pr.ori.fams.filter(fm => fm.kind === 0).map(fm => famKey(R, pr, fm)) : []))];
    save(); requestRender();
  });
  document.querySelectorAll('#oriSeg button').forEach(b => b.addEventListener('click', () => {
    S.oriTorus = b.dataset.torus === '1'; syncView(); requestRender(); save();
  }));
  document.querySelectorAll('[data-torus-view]').forEach(b => b.addEventListener('click', () => torus.goView(b.dataset.torusView)));
  $('btnLift').addEventListener('click', () => { $('btnLift').textContent = tr(view3d.toggleLift() > 0.5 ? 'v3.lower' : 'v3.raise'); });
  $('inN').value = S.nIce;
  bindNum('inN', () => compute());
  $('btnNReset').addEventListener('click', () => { $('inN').value = 1.31; compute(); });
  $('inSunR').value = S.sunR;
  bindNum('inSunR', () => compute());
  $('btnSunPoint').addEventListener('click', () => { $('inSunR').value = 0; compute(); });
  $('btnSunReal').addEventListener('click', () => { $('inSunR').value = 0.27; compute(); });
  document.querySelectorAll('#crySeg button').forEach(b => b.addEventListener('click', () => {
    S.cryPyr = b.dataset.cry === '1'; syncCrystal();
    if (S.real) compute(); else save();          // 真实晶体: 棱柱 / 锥晶是两块不同的晶体, 要重算
  }));
  $('ckHlFull').checked = S.hlFull;
  $('ckHlFull').addEventListener('change', () => { S.hlFull = $('ckHlFull').checked; requestRender(); save(); });
  // 3D 抬升的地面: 平面鱼眼图 / 天球
  const syncBase = () => document.querySelectorAll('#baseSeg button').forEach(b => b.classList.toggle('on', b.dataset.base === view3d.base));
  syncBase();
  document.querySelectorAll('#baseSeg button').forEach(b => b.addEventListener('click', () => {
    S.liftBase = b.dataset.base; view3d.setBase(S.liftBase); syncBase(); save();
  }));
  $('ckDrops').checked = S.drops;
  $('ckDrops').addEventListener('change', () => { S.drops = $('ckDrops').checked; requestRender(); save(); });
  $('slKz').value = S.kz; $('outKz').textContent = S.kz.toFixed(1);
  $('slKz').addEventListener('input', () => {
    S.kz = view3d.kz = +$('slKz').value; $('outKz').textContent = S.kz.toFixed(1);
    view3d.layoutKey = null; requestRender(); save();
  });
  $('ckIso').checked = S.iso;
  $('ckIso').addEventListener('change', () => { S.iso = $('ckIso').checked; requestRender(); save(); });
  $('selIsoW').value = S.isoW;
  $('selIsoW').addEventListener('change', () => { S.isoW = $('selIsoW').value; resetIso(); save(); });
  $('inIsoLv').value = S.isoLv;
  $('inIsoLv').addEventListener('change', () => { S.isoLv = $('inIsoLv').value.trim(); resetIso(); save(); });
  $('selLiftRef').value = S.liftRef;
  $('selLiftRef').addEventListener('change', () => { S.liftRef = $('selLiftRef').value; resetLifts(); save(); });
  $('btnRefine').addEventListener('click', refineWindow);

  // ---- 右栏 / 顶栏 ----
  $('btnProbeClose').addEventListener('click', clearProbe);
  $('btnIntroClose').addEventListener('click', () => { S.introDone = true; $('intro').hidden = true; save(); });
  $('btnGlossary').addEventListener('click', () => glossary.open());
  $('btnTour').addEventListener('click', () => tour.open(1));
  $('btnExport').addEventListener('click', exportPng);
  document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
  setTab(S.tab);
  document.addEventListener('click', e => {
    if (!e.target.closest('.pop, #btnLayers, #btnCamNum, #btnPresets')) closePops();
  });
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') closePops();
    if (e.target.matches('input, select, textarea')) return;
    if (e.key === 'v' || e.key === 'V') { S.view = { 0: 3, 3: 1, 1: 2, 2: 0 }[S.view]; syncView(); requestRender(); save(); }
  });

  syncMode(); syncView(); syncCam(); readApex(); syncMore(parsePaths(S.path));
  renderChain();
  { const r = readReal(), p0 = (parsePaths(S.path) || [[]])[0]; crystal.set(r.d, r.h, p0, r.hU, r.hL); realCry.set(r.d, r.h, p0, r.hU, r.hL); }
}

function setTab(t) {
  S.tab = t;
  $('app').dataset.tab = t;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  if (t === 'read') $('tabBadge').classList.remove('on');
  save();
}

function refineWindow() {
  if (!R || !R.paths[0] || !R.paths[0].ori) return;
  const T = R;
  setStatus('busy', 'status.refining'); $('progress').classList.add('on');
  pool.request(R.paths[0].oriSlot, { type: 'refine', x0: S.xc - S.xw / 2, x1: S.xc + S.xw / 2, y0: S.yc - S.yw / 2, y1: S.yc + S.yw / 2 })
    .then(d => {
      if (T !== R) return;
      R.oriLocal = d;
      setStatus(d ? 'ok' : 'err', d ? 'status.refined' : 'status.refineFail', { name: R.paths[0].name });
      requestRender();
    });
}

// ============================================================ 启动
applyI18n();
document.title = tr('app.title');
$('metaDesc').setAttribute('content', tr('app.desc'));
initControls();
initPointer();
new ResizeObserver(requestRender).observe($('plot'));
renderRead();
updateReadout(null);
compute();
// 新手教程: 第一次来自动弹欢迎卡; 顶栏「教程」随时重来
var tour = createTour({ S, t: tr, setTab, demo: tourDemo, probeAt: probeDeg, getR: () => R,
                        openMore: () => { $('more').open = true; }, save });
if (!S.tourSeen) setTimeout(() => tour.open(0), 900);
