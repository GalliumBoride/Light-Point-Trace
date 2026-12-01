// 最小偏向点: 弧上离太阳最近的点 — 偏向角 δ = ∠(太阳, 出射方向) 在光路成立的取向里取局部最小的地方.
//
// 解决什么问题: 一片弧 (或一条弧) 有多靠近太阳、最靠近的是哪一点、那一点是焦散 (亮边)、边界还是两条边的拐角.
// 经典的「最小偏向角」(22° 晕 = 60° 棱镜) 是晶体可以任意取向时的值; 晶体的取向受限时 (柱晶、板晶…) 弧离太阳往往更远,
// 例如板晶 3-5 (幻日) 在太阳 20° 时是 24.58°.
//
// 工具: δ 只取决于天空方向 D, 所以在取向平面里, 成立区域上 δ 的局部最小只可能落在
//   (1) 焦散上 (那里 D 对取向的映射退化, 焦散的像与以太阳为心的圆相切), (2) 边界上 (区域在远离太阳的一侧), (3) 两条边界的拐角.
// 做法 (纯一维): 沿每条成立的边界线 / 焦散线找 δ 的局部最小, 沿线 (投回 F = 0) 黄金分割精修; 末端点 (拐角) 也当候选.
// 每个候选在取向平面里画两圈小环 (半径 3e-4、3e-3 rad, 各 64 个方向): 环上成立的取向 δ 都不更小才算 — 这就排除了
// 「区域在太阳一侧」的边界点. 一自由度的弧: 沿那个角找 δ(s) 的局部最小, 往太阳方向收尾的末端也算.

import { LP, famValue, skyD, validAt } from './lp.js';

const R2D = 180 / Math.PI;
const unit = d => { const n = Math.hypot(d[0], d[1], d[2]) || 1; return [d[0] / n, d[1] / n, d[2] / n]; };
const devOf = D => { const A = LP.A3, c = (D[0] * A[0] + D[1] * A[1] + D[2] * A[2]) / (Math.hypot(D[0], D[1], D[2]) || 1); return Math.acos(Math.max(-1, Math.min(1, c))); };
const azEl = D => ({ az: Math.atan2(D[1], D[0]) * R2D, el: Math.asin(Math.max(-1, Math.min(1, D[2]))) * R2D });
const gr = (Math.sqrt(5) - 1) / 2;

function golden(f, a, b, it = 60) {
  let x1 = b - gr * (b - a), x2 = a + gr * (b - a), f1 = f(x1), f2 = f(x2);
  for (let k = 0; k < it && Math.abs(b - a) > 1e-15; k++) {
    if (f1 < f2) { b = x2; x2 = x1; f2 = f1; x1 = b - gr * (b - a); f1 = f(x1); }
    else { a = x1; x1 = x2; f1 = f2; x2 = a + gr * (b - a); f2 = f(x2); }
  }
  return f1 < f2 ? [x1, f1] : [x2, f2];
}

function record(P, om, fx, u, v, at, extra = {}) {
  const D = unit(skyD(P, om, fx, u, v)), d = devOf(D);
  return { kind: 'mindev', label: '最小偏向', at, d: d * R2D, sc: u * R2D, sw: v * R2D, D, ...azEl(D), ...extra };
}

/** 去重 (天上同一点), 标出全局最小 */
function finish(out) {
  const keep = [];
  for (const r of out.sort((a, b) => a.d - b.d)) if (!keep.some(q => Math.hypot(q.D[0] - r.D[0], q.D[1] - r.D[1], q.D[2] - r.D[2]) < 1e-7)) keep.push(r);
  if (keep.length) keep[0].global = true;
  return keep;
}

/** 环检验: (u, v) 周围成立的取向, δ 都不比 d0 小 (容差 1e-9 rad) */
function isLocalMin(P, om, fx, u, v, d0) {
  for (const rho of [3e-4, 3e-3])
    for (let k = 0; k < 64; k++) {
      const a = 2 * Math.PI * (k + 0.5) / 64, x = u + rho * Math.cos(a), y = v + rho * Math.sin(a);
      if (!validAt(P, om, fx, x, y, 0)) continue;
      if (devOf(skyD(P, om, fx, x, y)) < d0 - 1e-9) return false;
    }
  return true;
}

/**
 * 二自由度: lines = Map(族名 → {par, sky, conn}), fams = 族定义, eps = 末端点 (拐角候选).
 * 返回 [{ kind: 'mindev', at: 'caustic'|'boundary'|'corner', fam, d (度), sc, sw, D, az, el, global? }]
 */
export function minDev2D(P, om, fx, fams, lines, eps = []) {
  const out = [];
  for (const fm of fams) {
    const fl = lines.get(fm.name); if (!fl) continue;
    const F = (u, v) => famValue(fm, P, om, fx, u, v);
    // 投回 F = 0 (沿梯度的牛顿)
    const proj = (u, v) => {
      for (let it = 0; it < 8; it++) {
        const f = F(u, v), h = 1e-7, fu = (F(u + h, v) - F(u - h, v)) / (2 * h), fv = (F(u, v + h) - F(u, v - h)) / (2 * h), g2 = fu * fu + fv * fv;
        if (!Number.isFinite(f) || !(g2 > 0)) return null;
        u -= f * fu / g2; v -= f * fv / g2;
        if (Math.abs(f) < 1e-14) break;
      }
      return [u, v];
    };
    const all = [...fl.par.map((p, k) => [p, fl.sky[k]]), ...(fl.conn ? fl.conn.par.map((p, k) => [p, fl.conn.sky[k]]) : [])];
    for (const [par, sky] of all) {
      const n = par.length / 2, d = new Float64Array(n);
      for (let i = 0; i < n; i++) d[i] = sky[4 * i + 3] > 0.5 ? devOf([sky[4 * i], sky[4 * i + 1], sky[4 * i + 2]]) : NaN;
      for (let i = 1; i + 1 < n; i++) {
        if (!(d[i - 1] - d[i] > 1e-12 && d[i + 1] - d[i] > 1e-12)) continue;   // 真下凹; 像整段压成一点时 δ 只剩舍入噪声, 不算
        // 沿折线 i−1 → i → i+1 (参数 t ∈ [−1, 1]) 黄金分割, 每一点投回 F = 0
        const at = t => {
          const j = t < 0 ? i - 1 : i + 1, s = Math.abs(t);
          const q = proj(par[2 * i] + s * (par[2 * j] - par[2 * i]), par[2 * i + 1] + s * (par[2 * j + 1] - par[2 * i + 1]));
          return q && validAt(P, om, fx, q[0], q[1], 1e-9) ? q : null;
        };
        const [t, dv] = golden(t => { const q = at(t); return q ? devOf(skyD(P, om, fx, q[0], q[1])) : Infinity; }, -1, 1);
        const q = Number.isFinite(dv) ? at(t) : null;
        if (!q || !isLocalMin(P, om, fx, q[0], q[1], dv)) continue;
        out.push(record(P, om, fx, q[0], q[1], fm.kind === 6 ? 'caustic' : 'boundary', { fam: fm.name }));
      }
    }
  }
  // 拐角 (末端点): 本身就是精确点, 只做环检验
  for (const e of eps) {
    if (!(e.kind === 'end' || e.kind === 'aper' || e.kind === 'cross')) continue;
    const u = e.sc / R2D, v = e.sw / R2D, dv = devOf(e.D);
    if (isLocalMin(P, om, fx, u, v, dv)) out.push({ ...record(P, om, fx, u, v, 'corner'), D: e.D, ...azEl(e.D), d: dv * R2D });
  }
  return finish(out);
}

/**
 * 一自由度 (或降成一条线): spec 同 ep1.js; eps = endpoints1D 的结果 (末端点精确位置).
 * 返回 [{ kind: 'mindev', at: 'interior'|'turn'|'end', d, sc, sw, D, az, el, global? }]
 */
export function minDev1D(P, om, fx, spec, eps = [], N = 7200) {
  const S = i => spec.s0 + (spec.s1 - spec.s0) * i / N;
  const pts = [], d = new Float64Array(N + 1);
  for (let i = 0; i <= N; i++) { const p = spec.pick(S(i)); pts.push(p); d[i] = p ? devOf(skyD(P, om, fx, p[0], p[1])) : NaN; }
  const out = [], per = !!spec.periodic;
  const idx = i => (per ? ((i % N) + N) % N : i);
  // 整条压成一点: 不算 (那是汇聚点)
  let spread = 0, d0 = NaN;
  for (let i = 0; i <= N; i++) if (Number.isFinite(d[i])) { if (Number.isNaN(d0)) d0 = d[i]; spread = Math.max(spread, Math.abs(d[i] - d0)); }
  if (!(spread > 1e-10)) return [];
  for (let i = per ? 0 : 1; i < (per ? N : N); i++) {
    const a = d[idx(i - 1)], b = d[idx(i)], c = d[idx(i + 1)];
    if (!(a - b > 1e-12 && c - b > 1e-12)) continue;
    const [s, dv] = golden(s => { const p = spec.pick(s); return p ? devOf(skyD(P, om, fx, p[0], p[1])) : Infinity; }, S(i - 1), S(i + 1));
    const p = Number.isFinite(dv) ? spec.pick(s) : null;
    if (!p) continue;
    const r = record(P, om, fx, p[0], p[1], 'interior');
    if (eps.some(e => e.kind === 'turn' && Math.hypot(e.D[0] - r.D[0], e.D[1] - r.D[1], e.D[2] - r.D[2]) < 1e-6)) r.at = 'turn';
    out.push(r);
  }
  // 往太阳方向收尾的末端
  for (let i = 0; i < N; i++) {
    const A = pts[i], B = pts[i + 1];
    if (!!A === !!B) continue;
    const iIn = A ? i : i + 1, iIn2 = A ? i - 1 : i + 2, dIn = d[iIn], dIn2 = d[idx(iIn2)];
    const Din = unit(skyD(P, om, fx, pts[iIn][0], pts[iIn][1]));
    let best = null, bd = Infinity;
    for (const e of eps) {
      if (!(e.kind === 'end' || e.kind === 'aper')) continue;
      const g = Math.hypot(e.D[0] - Din[0], e.D[1] - Din[1], e.D[2] - Din[2]);
      if (g < bd) { bd = g; best = e; }
    }
    if (!best || bd > 0.05) continue;
    const de = devOf(best.D);
    if (de < dIn && !(dIn2 < dIn)) out.push({ ...record(P, om, fx, best.sc / R2D, best.sw / R2D, 'end'), D: best.D, ...azEl(best.D), d: de * R2D });
  }
  return finish(out);
}
