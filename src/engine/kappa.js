// 弧的凹凸度: 天球上的测地曲率 κ_g, 以及按太阳定向的 κ_solar (> 0 = 弯向太阳 / suncave, < 0 = 背着太阳 / sunvex).
// 同 C# KgAnalysisForm: κ_g = det(H, H', H'') / |H'|³ (与参数化无关); κ_solar = κ_g × sign(左法向 · 太阳切向), 与走向无关.
// 单位: 1/弧度. 以太阳为心、半径 ρ 的小圆 κ_solar = cot ρ (22° 晕 ≈ +2.5); 大圆 = 0.
//
// 怎么算 (纯几何, 逐点):
//   二自由度的边界 / 焦散线 F(u, v) = 0: 沿切向 (⊥∇F) 取 ±δ 两点, 沿该点法向投回 F = 0 (切向坐标保持 ±δ, 所以参数等距),
//     三点的天空方向中心差分得 H', H''. δ 按「天上挪 0.01°」取 (由局部天空速度定), 太大会抹平, 太小会被舍入噪声淹没.
//   出射临界线上用光滑延拓 D̃ = P − qE·u_E (线上 D̃ = D; D 本身跨过这条线有平方根折点).
//   一自由度的弧: 沿转动的角 s 同样取 ±h (天上挪 0.01°).

import { LP, K, famValue, chain3, newC3, orientOf } from './lp.js';

const TARGET = 1.7e-4;          // 模板在天上的半宽 (弧度) ≈ 0.01°

const _E = new Float64Array(9);
/** 天空单位方向; smooth = 出射临界用 D̃ */
function skyAt(P, om, fx, u, v, c, smooth) {
  chain3(u, v, om, fx, P, c);
  let x = c.Dx, y = c.Dy, z = c.Dz;
  if (smooth && !P.zw && P.faces.length > 1) {
    const e = orientOf(om, fx, u, v, _E), cf = P.coef, j = 3 * (P.faces.length - 1);
    const ux = cf[j] * e[0] + cf[j + 1] * e[3] + cf[j + 2] * e[6], uy = cf[j] * e[1] + cf[j + 1] * e[4] + cf[j + 2] * e[7], uz = cf[j] * e[2] + cf[j + 1] * e[5] + cf[j + 2] * e[8];
    const s = Math.sqrt(Math.max(c.qE * c.qE - K, 0));
    x += s * ux; y += s * uy; z += s * uz;
  }
  const n = Math.hypot(x, y, z) || 1;
  return [x / n, y / n, z / n];
}

/** 模板两半朝同一个方向走 (跨过像的折回 / 尖点时反向, 那里曲率没有定义) */
const sameWay = (H0, Hp, Hm) => (Hp[0] - H0[0]) * (H0[0] - Hm[0]) + (Hp[1] - H0[1]) * (H0[1] - Hm[1]) + (Hp[2] - H0[2]) * (H0[2] - Hm[2]) > 0;

/** 三点模板 (参数等距 ±d) → { kg, ks, hp } 或 null */
export function kappaStencil(H0, Hp, Hm, d) {
  const S = LP.A3;
  const dx = (Hp[0] - Hm[0]) / (2 * d), dy = (Hp[1] - Hm[1]) / (2 * d), dz = (Hp[2] - Hm[2]) / (2 * d);
  const ddx = (Hp[0] - 2 * H0[0] + Hm[0]) / (d * d), ddy = (Hp[1] - 2 * H0[1] + Hm[1]) / (d * d), ddz = (Hp[2] - 2 * H0[2] + Hm[2]) / (d * d);
  const hp = Math.hypot(dx, dy, dz);
  if (!(hp > 1e-12)) return null;
  const crx = dy * ddz - dz * ddy, cry = dz * ddx - dx * ddz, crz = dx * ddy - dy * ddx;
  const kg = (crx * H0[0] + cry * H0[1] + crz * H0[2]) / (hp * hp * hp);
  if (!Number.isFinite(kg)) return null;
  const tx = dx / hp, ty = dy / hp, tz = dz / hp;
  const lnx = H0[1] * tz - H0[2] * ty, lny = H0[2] * tx - H0[0] * tz, lnz = H0[0] * ty - H0[1] * tx;
  const sdh = S[0] * H0[0] + S[1] * H0[1] + S[2] * H0[2];
  const stx = S[0] - sdh * H0[0], sty = S[1] - sdh * H0[1], stz = S[2] - sdh * H0[2], sN = Math.hypot(stx, sty, stz);
  const ks = sN > 1e-10 ? kg * Math.sign(lnx * stx + lny * sty + lnz * stz) : kg;
  return { kg, ks, hp };
}

/** 二自由度: 边界 / 焦散线 F = 0 上一点的 κ (取不到返回 null) */
export function kappaOnLine(fm, P, om, fx, u, v, c = newC3(P)) {
  const smooth = fm.kind === 3, F = (a, b) => famValue(fm, P, om, fx, a, b);
  const grad = (a, b) => { const e = 1e-6; return [(F(a + e, b) - F(a - e, b)) / (2 * e), (F(a, b + e) - F(a, b - e)) / (2 * e)]; };
  // 先把这一点精确投回 F = 0: 连线上的点只二分了 20 次, 离线 ~1e-8, 对 0.01° 宽的模板做二阶差分会放大成零点几的 κ 误差
  let [gu, gv] = grad(u, v);
  for (let it = 0; it < 10; it++) {
    const f = F(u, v), g2 = gu * gu + gv * gv;
    if (!Number.isFinite(f) || !(g2 > 0)) return null;
    if (Math.abs(f) < 1e-16 * Math.sqrt(g2)) break;
    u -= f * gu / g2; v -= f * gv / g2;
    if (it === 1) [gu, gv] = grad(u, v);
  }
  [gu, gv] = grad(u, v);
  const g2 = gu * gu + gv * gv;
  if (!(g2 > 0) || !Number.isFinite(g2)) return null;
  const gn = Math.sqrt(g2), tu = -gv / gn, tv = gu / gn, nu = gu / gn, nv = gv / gn;
  if (!(Math.abs(F(u, v)) < 1e-12 * gn)) return null;
  const H0 = skyAt(P, om, fx, u, v, c, smooth);
  // 沿切向走 d, 再沿 (u, v) 处的法向解 F = 0 (牛顿起步 + 割线法, 解到 |F|/|∇F| < 1e-14): 切向坐标正好是 ±d, 模板等距
  const onLine = d => {
    const x = u + d * tu, y = v + d * tv, G = l => F(x + l * nu, y + l * nv);
    let a = 0, fa = G(0);
    if (!Number.isFinite(fa)) return null;
    let b = -fa / gn, fb = G(b);
    for (let it = 0; it < 25 && Number.isFinite(fb) && Math.abs(fb) > 1e-16 * gn && fb !== fa; it++) {
      const z = b - fb * (b - a) / (fb - fa);
      a = b; fa = fb; b = z; fb = G(b);
    }
    return Number.isFinite(fb) && Math.abs(fb) < 1e-13 * gn ? skyAt(P, om, fx, x + b * nu, y + b * nv, c, smooth) : null;
  };
  // 模板宽度: 天上挪约 0.01°
  const p1 = onLine(1e-5);
  if (!p1) return null;
  const speed = Math.hypot(p1[0] - H0[0], p1[1] - H0[1], p1[2] - H0[2]) / 1e-5;
  if (!(speed > 1e-4)) return null;                                    // 线的像几乎不动 (整段压成一点): 曲率没有定义
  const d = Math.min(0.02, Math.max(1e-6, TARGET / speed));
  const Hp = onLine(d), Hm = onLine(-d);
  return Hp && Hm && sameWay(H0, Hp, Hm) ? kappaStencil(H0, Hp, Hm, d) : null;
}

/**
 * 二自由度: 每个族每条折线逐点的 κ_solar (Float32Array, 与该折线的点一一对应; 不成立的点 / 算不了的点 NaN).
 * lines = Map(族名 → {par, sky, conn}); 顺序同界面收到的 [...par, ...conn.par].
 */
export function kappaLines(P, om, fx, fams, lines) {
  const c = newC3(P), out = [];
  for (const fm of fams) {
    const fl = lines.get(fm.name); if (!fl) continue;
    const all = [...fl.par.map((p, k) => [p, fl.sky[k]]), ...(fl.conn ? fl.conn.par.map((p, k) => [p, fl.conn.sky[k]]) : [])];
    const ks = all.map(([par, sky]) => {
      const n = par.length / 2, a = new Float32Array(n).fill(NaN);
      for (let i = 0; i < n; i++) {
        if (!(sky[4 * i + 3] > 0.5)) continue;
        const r = kappaOnLine(fm, P, om, fx, par[2 * i], par[2 * i + 1], c);
        if (r) a[i] = r.ks;
      }
      return a;
    });
    out.push({ name: fm.name, ks });
  }
  return out;
}

/** 一自由度 (或降成一条线): spec 同 ep1.js; sList = 每条折线逐点的参数 s. 返回逐点 κ_solar */
export function kappaArcs(P, om, fx, spec, sList) {
  const c = newC3(P);
  const D = s => { const p = spec.pick(s); if (!p) return null; chain3(p[0], p[1], om, fx, P, c); const n = Math.hypot(c.Dx, c.Dy, c.Dz) || 1; return [c.Dx / n, c.Dy / n, c.Dz / n]; };
  return sList.map(ss => {
    const a = new Float32Array(ss.length).fill(NaN);
    for (let i = 0; i < ss.length; i++) {
      const s = ss[i], H0 = D(s);
      if (!H0 || !Number.isFinite(s)) continue;
      let h = 1e-7, H1 = D(s + h);
      if (!H1) { h = -h; H1 = D(s + h); }
      if (!H1) continue;
      const speed = Math.hypot(H1[0] - H0[0], H1[1] - H0[1], H1[2] - H0[2]) / Math.abs(h);
      if (!(speed > 1e-4)) continue;
      const d = Math.min(0.02, Math.max(1e-7, TARGET / speed)), Hp = D(s + d), Hm = D(s - d);
      if (!Hp || !Hm || !sameWay(H0, Hp, Hm)) continue;
      const r = kappaStencil(H0, Hp, Hm, d);
      if (r) a[i] = r.ks;
    }
    return a;
  });
}

/**
 * 一组折线 (天空 xyz 或 xyz+标记) + 逐点 κ_solar → 统计: 弧长、∫κ ds、κ 范围、凹向太阳的比例、分类.
 * stride = 每点几个数 (3 或 4; 4 时第 4 个是成立标记).
 */
export function kappaStats(polys, ksList, stride) {
  let len = 0, integ = 0, cave = 0, lo = Infinity, hi = -Infinity;
  polys.forEach((p, k) => {
    const ks = ksList[k], n = p.length / stride;
    for (let i = 0; i < n; i++) {
      const v = ks[i];
      if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      if (i === 0) continue;
      if (stride === 4 && !(p[4 * i + 3] > 0.5 && p[4 * i - 1] > 0.5)) continue;
      const a = ks[i - 1];
      if (!Number.isFinite(v) || !Number.isFinite(a)) continue;
      const j = stride * i, q = stride * (i - 1);
      const ds = 2 * Math.asin(Math.min(1, 0.5 * Math.hypot(p[j] - p[q], p[j + 1] - p[q + 1], p[j + 2] - p[q + 2])));   // 弦长公式 (Float32 下 acos(点积) 在 1 附近失准)
      if (!(ds < 0.1)) continue;                                        // 跨缝 / 断开
      len += ds; integ += 0.5 * (a + v) * ds; if (a + v > 0) cave += ds;
    }
  });
  if (!(len > 0)) return null;
  // 范围用 2%–98% 分位 (尖点处曲率本来就发散, 不让一两个点撑大范围); 分类看全体
  const all = ksList.flatMap(a => [...a].filter(Number.isFinite)).sort((a, b) => a - b);
  const q = f => all[Math.min(all.length - 1, Math.max(0, Math.round(f * (all.length - 1))))];
  const cls = lo >= 0 ? 'cave' : hi <= 0 ? 'vex' : integ > 0 ? 'mostlyCave' : 'mostlyVex';
  return { len, integ, lo: q(0.02), hi: q(0.98), cavePct: 100 * cave / len, cls };
}
