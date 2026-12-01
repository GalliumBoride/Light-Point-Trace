// 计算 Worker. 每条光路分两个 Worker 并行:
//   part='sky' : 天球边界点 (Trace2D / Parry) + MC                       → sky, done
//   part='ori' : 取向平面 601² → 末端点 → 连线 (仅 2DOF)               → ori, eps, lines, done
// ori Worker 保留该光路状态, 供点云 / 细化视窗 / 位置查看 / 3D 抬升 / 左右镜像 / 等光强线 / 直纹曲面按需请求 (cloud / refine / probe / lift / mirror / iso / ruled → reply).
// 退化光路 (整块姿态压成天上一条线, J ≡ 0) 不追踪焦散: 那里只有舍入噪声 (见 engine/collapse.js).

import { setConfig, computeSky, computeOri, computeEps, computeLines } from './engine/pipeline.js';
import { modeParams, sampleCloud, epAlive } from './engine/formlogic.js';
import { PathCtx, orientCompute, Chain3, validAt, skyD, axesMeta } from './engine/lp.js';
import { apMargin } from './engine/aperture.js';
import { computeLift, computeLift1 } from './engine/lift.js';
import { computeIso } from './engine/iso.js';
import { isCollapsed, isCausticEp } from './engine/collapse.js';
import { mirrorPath } from './engine/mirror.js';
import { famSpec, analyzeDof3, packDof3, mcDof3, spaceData, liftData } from './engine/dof3.js';
import { ruled1, ruledPrepare, ruledFamPieces } from './engine/ruled.js';
import { bands1, bands2 } from './engine/sunsize.js';
import { endpoints1D, spec1, specCollapsed } from './engine/ep1.js';
import { minDev1D, minDev2D } from './engine/mindev.js';
import { kappaLines, kappaArcs } from './engine/kappa.js';

let S = null;   // { pr: { P, faces, name, ori, eps }, om, fx, cfg }
let S3 = null;  // 三自由度: { P, F, A, cfg }

function f32(arr) { return arr instanceof Float32Array ? arr : Float32Array.from(arr); }

function packRoots(P, ori, om, fx, withD) {
  return ori.fams.map(fm => {
    const r = ori.roots.get(fm.name);
    const n = r.sc.length;
    const out = { sc: f32(r.sc), sw: f32(r.sw), ok: r.ok.slice() };     // 拷贝: post 会转移缓冲区, 原数组还要给汇聚点判定用
    if (withD) {
      // 完整曲线像 (勾选族检视用): 根点的天球方向
      const D = new Float32Array(3 * n);
      for (let i = 0; i < n; i++) {
        const d = skyD(P, om, fx, r.sc[i] * Math.PI / 180, r.sw[i] * Math.PI / 180);
        const nn = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
        const s = nn > 1e-12 ? 1 / nn : 1;
        D[3 * i] = d[0] * s; D[3 * i + 1] = d[1] * s; D[3 * i + 2] = d[2] * s;
      }
      out.D = D;
    }
    return out;
  });
}

function transferOf(obj, list = []) {
  if (obj && typeof obj === 'object') {
    if (ArrayBuffer.isView(obj)) { if (!list.includes(obj.buffer)) list.push(obj.buffer); return list; }
    for (const k in obj) transferOf(obj[k], list);
  }
  return list;
}

function post(msg) { postMessage(msg, transferOf(msg)); }

function runSky(m, P, om, fx) {
  const t0 = performance.now();
  const r = computeSky(P, m.modeIdx, om, fx, m.fixedDeg);
  const collapsed = (m.modeIdx === 0 || m.modeIdx === 3) && isCollapsed(P, om, fx);
  const sky = [];
  for (const [name, pts] of r.sky) {
    if (collapsed && /^J=0/.test(name)) continue;
    const a = new Float32Array(pts.length * 3);
    for (let i = 0; i < pts.length; i++) { a[3 * i] = pts[i][0]; a[3 * i + 1] = pts[i][1]; a[3 * i + 2] = pts[i][2]; }
    sky.push({ name, pts: a });
  }
  post({ type: 'sky', job: m.job, idx: m.idx, sky, mc: f32(r.mc), ms: performance.now() - t0 });
  // 一自由度的弧 (板晶 / Parry) 的末端点: 停下、折回、尖点、汇聚点 (ep1.js)
  if (m.modeIdx === 1 || m.modeIdx === 2) {
    const t1 = performance.now();
    let eps = [], arcs = [], md = [], E = null;
    const sp = spec1(P, om, fx, m.modeIdx, m.fixedDeg);
    try { E = endpoints1D(P, om, fx, sp); arcs = E.runs || []; eps = E.map(r => ({ ...r, alive: true })); } catch (e) { eps = []; }
    post({ type: 'eps', job: m.job, idx: m.idx, eps, arcs, ms: performance.now() - t1 });
    // 最小偏向点 (mindev.js): 弧上离太阳最近的点
    const t2 = performance.now();
    try { md = minDev1D(P, om, fx, sp, eps); } catch (e) { md = []; }
    post({ type: 'mindev', job: m.job, idx: m.idx, md, ms: performance.now() - t2 });
    // 凹凸度 κg (kappa.js): 弧上逐点, 与画线用的折线一一对应
    const t3 = performance.now();
    let kap = [];
    try { kap = E && E.runsS ? kappaArcs(P, om, fx, sp, E.runsS) : []; } catch (e) { kap = []; }
    post({ type: 'kappa', job: m.job, idx: m.idx, arcs: kap, ms: performance.now() - t3 });
  }
  // 有限大小的太阳: 一自由度的弧 (板晶 / Parry) 加粗成带
  const sunR = (m.cfg.sunR || 0) * Math.PI / 180;
  if (sunR > 0 && (m.modeIdx === 1 || m.modeIdx === 2) && sky.length) {
    const t1 = performance.now();
    const roll0 = ((m.fixedDeg % 360) * Math.PI) / 180;
    const pick = m.modeIdx === 1 ? (t => [0, t]) : (t => [t, roll0]), dir = m.modeIdx === 1 ? [0, 1] : [1, 0];
    const runs = bands1(P, om, fx, pick, dir, (u, v) => validAt(P, om, fx, u, v, 0), sunR);
    post({ type: 'band', job: m.job, idx: m.idx, band: [{ name: sky[0].name, runs }], ms: performance.now() - t1 });
  }
}

function runOri(m, P, om, fx) {
  const { job, idx } = m;
  S = { pr: null, om, fx, cfg: m.cfg, mirror: null };
  S.pr = oriStages(P, om, fx, (type, data, ms) => post({ type, job, idx, ms, ...data }));
  // 最小偏向点 (mindev.js): 降成一条线时沿那条线一维找, 否则沿各条边界 / 焦散线找再做环检验
  {
    const t = performance.now(), pr = S.pr;
    let md = [];
    try {
      if (pr.collapsed) { const sp = specCollapsed(P, om, fx); md = sp ? minDev1D(P, om, fx, sp, pr.eps) : []; }
      else if (pr.lines) md = minDev2D(P, om, fx, pr.ori.fams, pr.lines, pr.eps);
    } catch (e) { md = []; }
    post({ type: 'mindev', job, idx, md, ms: performance.now() - t });
  }
  // 凹凸度 κg (kappa.js): 每条边界 / 焦散线逐点; 降成一条线时沿那条线
  {
    const t = performance.now(), pr = S.pr;
    try {
      if (pr.collapsed) { const sp = specCollapsed(P, om, fx); post({ type: 'kappa', job, idx, arcs: sp && pr.arcsS ? kappaArcs(P, om, fx, sp, pr.arcsS) : [], ms: performance.now() - t }); }
      else if (pr.lines) post({ type: 'kappa', job, idx, lines: kappaLines(P, om, fx, pr.ori.fams, pr.lines), ms: performance.now() - t });
    } catch (e) { /* 算不出来就不画 */ }
  }
  // 有限大小的太阳: 每条边界线的半影带 (连线算完以后再算, 不耽误先出图)
  const sunR = (m.cfg.sunR || 0) * Math.PI / 180;
  if (sunR > 0 && S.pr.lines) {
    const t = performance.now();
    const band = bands2(P, om, fx, S.pr.ori.fams, S.pr.lines, sunR);
    post({ type: 'band', job, idx, band, ms: performance.now() - t });
  }
}

/** 取向平面整套: 网格 → 末端点 → 连线, 每完成一段 emit(类型, 数据, 毫秒) 一次. 返回该光路的状态. */
function oriStages(P, om, fx, emit) {
  let t = performance.now();
  const O = computeOri(P, om, fx);
  const collapsed = isCollapsed(P, om, fx);
  const jf = O.fams.find(f => f.kind === 6);
  if (collapsed && jf) O.roots.set(jf.name, { sc: new Float64Array(0), sw: new Float64Array(0), ok: new Uint8Array(0) });
  const pr = { P, faces: P.faces, name: P.name, ori: O, eps: null, collapsed };
  // 分侧着色: 每 ~3 个网格点取一个 (同原窗体 RenderOri 的步长)
  const stepW = Math.max(1, Math.trunc(O.nW / 200)), stepS = Math.max(1, Math.trunc(O.nS / 200));
  const iws = [], iss = [];
  for (let i = 0; i < O.nW; i += stepW) iws.push(i);
  for (let i = 0; i < O.nS; i += stepS) iss.push(i);
  const side = O.fams.map(fm => {
    if (fm.sense === 0) return null;
    const G = O.F.get(fm.name);
    const s = new Uint8Array(iws.length * iss.length);
    for (let a = 0; a < iws.length; a++)
      for (let b = 0; b < iss.length; b++)
        s[a * iss.length + b] = fm.sense * G[iws[a] * O.nS + iss[b]] >= 0 ? 1 : 0;
    return s;
  });
  emit('ori', { ori: {
    fams: O.fams.map(f => ({ name: f.name, kind: f.kind, j: f.j, sense: f.sense })),
    roots: packRoots(P, O, om, fx, true),
    mcX: f32(O.mcX), mcY: f32(O.mcY), collapsed, parallel: !!P.zw,
    side, sideSC: Float32Array.from(iss.map(i => O.SCs[i] * 180 / Math.PI)),
    sideSW: Float32Array.from(iws.map(i => O.SWs[i] * 180 / Math.PI)),
  } }, performance.now() - t);

  t = performance.now();
  pr.eps = computeEps(pr, om, fx);
  const arcs = pr.eps.runs || null;                // 降成一条线时 (ep1.js): 那条线本身, 画到精确末端点
  pr.arcsS = pr.eps.runsS || null;                 // 那条线每点的参数 (凹凸度要用)
  if (collapsed) pr.eps = pr.eps.filter(r => !isCausticEp(r));
  const eps = pr.eps.map(r => ({ kind: r.kind, label: r.label, sc: r.sc, sw: r.sw, D: r.D, az: r.az, el: r.el,
                                 alive: epAlive(P, om, fx, r) }));
  emit('eps', arcs ? { eps, arcs } : { eps }, performance.now() - t);

  t = performance.now();
  const out = [];
  pr.lines = computeLines(pr, om, fx, collapsed && jf ? new Set([jf.name]) : null);
  // 焦散补线 (fl.conn) 与原窗体同款连线一起交给渲染
  for (const [name, fl] of pr.lines)
    out.push({ name, par: [...fl.par, ...fl.conn.par].map(f32), sky: [...fl.sky, ...fl.conn.sky].map(f32) });
  emit('lines', { lines: out }, performance.now() - t);
  return pr;
}

/** 三自由度 (第三个角在区间里): 两张端面各算一遍 2DOF (顺便发给界面画取向空间的顶/底面), 再求外轮廓与末端点 */
function runDof3(m, P, F) {
  const { job, idx } = m;
  const slices = F.ends.map((e, si) => {
    if (!e.face) { post({ type: 'slice', job, idx, si, z: e.z * 180 / Math.PI, face: false }); return { z: e.z, face: false }; }
    const pr = oriStages(P, F.om, e.z, (sub, data, ms) => post({ type: 'slice', job, idx, si, z: e.z * 180 / Math.PI, face: true, sub, ms, ...data }));
    return { z: e.z, face: true, fx: e.z, pr };
  });
  const t = performance.now();
  const A = analyzeDof3(P, F, { slices, skipCaustic: slices.some(s => s.pr && s.pr.collapsed) });
  S3 = { P, F, A, cfg: m.cfg };
  let d3;
  try { d3 = packDof3(A, { P, F }); } catch (e) { d3 = packDof3(A); }   // 外轮廓 + 逐点凹凸度 κg
  post({ type: 'dof3', job, idx, d3, ms: performance.now() - t });
}

function runCompute(m) {
  const t0 = performance.now();
  setConfig(m.cfg);
  const P = new PathCtx(m.faces);
  if (m.dof3) {
    const F = famSpec(m.dof3.kind, m.dof3.lo, m.dof3.hi, m.cfg.zenHalf);
    if (m.part === 'dof3') runDof3(m, P, F);
    else { const mc = mcDof3(P, F, 400000); post({ type: 'sky', job: m.job, idx: m.idx, sky: [], mc: mc.D, ms: performance.now() - t0 }); }
    post({ type: 'done', job: m.job, idx: m.idx, part: m.part, ms: performance.now() - t0 });
    return;
  }
  const { om, fx } = modeParams(m.modeIdx, m.fixedDeg);
  if (m.part === 'ori') runOri(m, P, om, fx); else runSky(m, P, om, fx);
  post({ type: 'done', job: m.job, idx: m.idx, part: m.part, ms: performance.now() - t0 });
}


self.onmessage = e => {
  const m = e.data;
  try {
    if (m.type === 'compute') return runCompute(m);
    if (m.type === 'lift1') {                    // 1DOF 的抬升曲线: 不依赖已算的状态, 天球 Worker 直接算
      setConfig(m.cfg);
      const { om, fx } = modeParams(m.modeIdx, m.fixedDeg);
      const fixedV = m.modeIdx === 2 ? ((m.fixedDeg % 360) + 360) % 360 * Math.PI / 180 : 0;
      return post({ type: 'reply', rid: m.rid, data: computeLift1(new PathCtx(m.faces), om, fx, fixedV) });
    }
    if (m.type === 'ruled1') {                   // 1DOF 的直纹曲面: 扫描角转一圈, 同上不依赖已算的状态
      setConfig(m.cfg);
      const { om, fx } = modeParams(m.modeIdx, m.fixedDeg);
      const fixedV = m.modeIdx === 2 ? ((m.fixedDeg % 360) + 360) % 360 * Math.PI / 180 : 0;
      const P = new PathCtx(m.faces);
      return post({ type: 'reply', rid: m.rid, data: ruled1(P, om, fx, fixedV, (u, v) => validAt(P, om, fx, u, v, 0)) });
    }
    if (m.type === 'space3' || m.type === 'lift3') {    // 三自由度的取向空间 / 抬升: 按需算
      if (!S3) return post({ type: 'reply', rid: m.rid, data: null });
      setConfig(S3.cfg);
      return post({ type: 'reply', rid: m.rid, data: m.type === 'space3' ? spaceData(S3.P, S3.F, S3.A) : liftData(S3.P, S3.F, S3.A) });
    }
    if (!S || !S.pr) return post({ type: 'reply', rid: m.rid, data: null });
    setConfig(S.cfg);
    const { pr, om, fx } = S;
    if (m.type === 'cloud') {
      const fm = pr.ori.fams.find(f => f.name === m.fam);
      post({ type: 'reply', rid: m.rid, data: fm ? sampleCloud(pr.P, fm, om, fx) : null });
    } else if (m.type === 'refine') {
      const d2r = Math.PI / 180;
      const r = orientCompute(pr.P, om, fx, m.x0 * d2r, m.x1 * d2r, m.y0 * d2r, m.y1 * d2r, 601, 601, 80000);
      post({ type: 'reply', rid: m.rid, data: { fams: r.fams.map(f => ({ name: f.name })), roots: packRoots(pr.P, r, om, fx, false) } });
    } else if (m.type === 'mirror') {
      // 左右镜像那一半: 找镜像光路; 它自己就是镜像 / 镜像不在这张图里时不用算
      const mp = mirrorPath(pr.faces, om, fx);
      if (!mp || mp.self) return post({ type: 'reply', rid: m.rid, data: { status: mp ? 'self' : 'none' } });
      const t0 = performance.now(), data = { status: 'ok', faces: mp.faces, name: mp.faces.join('-') };
      S.mirror = oriStages(new PathCtx(mp.faces), om, fx, (type, d) => Object.assign(data, d));
      data.ms = performance.now() - t0;
      post({ type: 'reply', rid: m.rid, data });
    } else if (m.type === 'lift') {
      if (!pr.lines) return post({ type: 'reply', rid: m.rid, data: null });
      post({ type: 'reply', rid: m.rid, data: computeLift(pr.P, om, fx, pr.ori.fams, pr.lines, pr.eps, { ref: m.ref }) });
    } else if (m.type === 'ruled') {           // 2DOF: 某条边界 (连同不成立的延伸部分) 扫出的直纹曲面
      if (!pr.lines || !pr.lines.has(m.fam)) return post({ type: 'reply', rid: m.rid, data: null });
      if (!S.ruledPrep) {                       // 所有边界一起切片、编区域与边界环, 每条光路一次
        const ax = axesMeta(om);
        S.ruledPrep = ruledPrepare(pr.P, om, fx, pr.lines, pr.ori, ax.perX, ax.perY);
      }
      post({ type: 'reply', rid: m.rid, data: ruledFamPieces(S.ruledPrep, m.fam) });
    } else if (m.type === 'iso') {
      if (!pr.lines) return post({ type: 'reply', rid: m.rid, data: null });
      if (pr.collapsed) return post({ type: 'reply', rid: m.rid, data: { status: 'degenerate', curves: [], levels: [] } });
      post({ type: 'reply', rid: m.rid, data: computeIso(pr.P, om, fx, pr.ori.fams, pr.lines, { weight: m.weight, levels: m.levels }) });
    } else if (m.type === 'probe') {
      const sc = m.x * Math.PI / 180, sw = m.y * Math.PI / 180;
      const c = Chain3(sc, sw, om, fx, pr.P);
      let D = [c.Dx, c.Dy, c.Dz];
      const nn = Math.hypot(D[0], D[1], D[2]);
      if (nn > 1e-12) D = D.map(v => v / nn);
      const ok = validAt(pr.P, om, fx, sc, sw, 1e-8);
      const az = Math.atan2(D[1], D[0]) * 180 / Math.PI;
      const el = Math.asin(Math.max(-1, Math.min(1, D[2]))) * 180 / Math.PI;
      // 原始链标量交给界面逐条解释 (照到入射面 / 打到反射面 / 全反射 / 能射出 / 孔径)
      post({ type: 'reply', rid: m.rid, data: {
        name: pr.name, faces: pr.faces, g0: c.g0, qs: Array.from(c.qs), qE: c.qE, partial: S.cfg.partial,
        margin: apMargin(pr.P, om, fx, sc, sw), ok, az, el } });
    }
  } catch (err) {
    if (m.type === 'compute') {
      post({ type: 'error', job: m.job, idx: m.idx, part: m.part, message: String(err && err.message || err) });
      post({ type: 'done', job: m.job, idx: m.idx, part: m.part, ms: 0 });
    } else post({ type: 'reply', rid: m.rid, data: null });
  }
};
