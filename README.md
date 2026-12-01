# Light-Point Halo Tracer

**English** · [中文](README.zh-CN.md)

Type a light path through a hexagonal ice crystal, for example `3-1-5`. The tracer shows where that path puts a halo arc in the sky. It also computes the arc's exact boundaries, its brightest edge and the points where it ends. Everything is solved in closed form or by root-finding; nothing is estimated from ray-tracing samples.

**Try it online: <https://galliumboride.github.io/Light-Point-Trace/>**

The whole tool is one HTML file. You can also download [`dist/LightPointTrace.html`](dist/LightPointTrace.html) and double-click it. It runs offline in any modern browser on Windows, macOS, Linux or a tablet.

![Sky view: upper and lower tangent arcs](docs/screenshot-sky.png)
![Sphere view: the same arcs on the celestial sphere seen from outside](docs/screenshot-sphere.png)
![3D lift view of the same arcs](docs/screenshot-3d.png)

## What it shows

- **Arcs in the sky.** The tool samples random crystal orientations (Monte Carlo) to show where the light can go. On top of that cloud it draws the exact edges:
  - **Boundaries**: one validity condition is exactly critical, for example the sun grazing the entry face.
  - **The caustic**: many orientations pile their light onto the same direction, which gives the bright rim you see in photos.
- **Endpoints.** These are where an arc really ends (●), folds back (▲), forms a cusp in the sky (✱), crosses a blue edge (×) or is cut off by a finite crystal (◆). Each one comes from a closed-form intersection: a quartic in one variable. One-angle arcs (Plate, Parry) and two-angle paths that collapse to a line get their own 1-D endpoints: walking the one angle that moves the light, the arc stops where a boundary is crossed (bisected, then the boundary equation solved to 1e-16), turns back where its direction in the sky reverses (the sundog's sharp inner edge at minimum deviation), or is a single focus point (Parry 3); the arc line is drawn right up to its ends, which matters at exit-critical ends where the sky point moves like a square root.
- **Minimum-deviation points** (⌖). Where each arc comes closest to the Sun, with a dashed circle around the Sun through the closest one (δmin). The deviation depends only on the sky direction, so over the region where the path works its local minima can only lie on a caustic (touching a circle around the Sun), on a boundary with the region on the far side, or at a corner: each working boundary and caustic line is searched (golden section along the line), then two small rings in the orientation plane confirm no nearby working orientation comes closer. Column tangent arcs touch the 22° halo at 21.84°; Plate sundogs come no closer than 23.07° at a 20° Sun. They can be switched off in Layers.
- **Convexity κg.** The geodesic curvature of every arc on the sky, signed toward the Sun (positive = suncave, negative = sunvex): κg = det(H, H′, H″)/|H′|³ from a three-point stencil along each boundary, caustic or one-angle arc (projected back onto the line, step sized to about 0.01° on the sky, smooth continuation on exit-critical lines, folds left out). A card lists each line's class (suncave or sunvex everywhere, or mostly), κ range and suncave share, plus ∫κ ds for one-angle arcs; Layers → Convexity colours paints the lines from blue to red with κ = 0 inflections marked. Checks: sundog arc κ = +tan h, circumzenithal arc κ = −cot(90° − e).
- **Ruled surface** (sphere view, as in the author's “Ruled Surface Analysis” form). Each orientation gives a straight line: the light point inside the crystal moving along the exit-face normal, from the n-sphere to the celestial sphere. As the orientation changes, these lines sweep a ruled surface whose intersection with the sphere is the arc. For plates and Parry it is the surface of one full turn; for columns and Lowitz you tick which boundaries to sweep. Valid parts are blue and the formal extension is red, with adjustable opacity. The extension arc is drawn faintly on the sphere. Pieces are grouped by valid region and by edge (R k.j), and each extension goes with the edge it continues, so they can be shown or hidden one at a time.
- **Sphere.** The whole celestial sphere seen from outside: the observer at the center, the horizon plane cutting it in half, and the Sun, point cloud, lines and endpoints drawn on the sphere. Orbit around it to see each arc's true shape and where it sits relative to the Sun and the horizon.
- **Orientation plane.** This is the same information drawn as a map of crystal orientations. Click any point and the panel lists, step by step, which condition fails for that orientation. Both angles wrap around, so the map can also be shown as a torus (Flat | Torus switch): once around the big ring is α, once around the tube is roll or ζ, and curves that break at the edges of the flat map join up. With ζ limited to 0–180° (Lowitz) only half the tube is drawn. Lines, points and endpoints sit on the torus at their exact coordinates (not a flat picture wrapped around it). The individual sample points along the lines are hidden by default; Layers → "Sample points on the lines" shows them.
- **3D lift.** The valid region of the orientation plane is lifted above the sky. Each orientation sits directly above the point where it sends the light, and its height is the second orientation angle. The height zero can be the crease, the patch mean, or a normalized height: the distance to the nearest crease in the orientation plane, purple side up, so the crease always lies flat (useful for Lowitz, where ζ climbs from 0 to 180° along the arc). The surface stands vertical and folds back at the caustic; its shadow on the ground is the arc. This works for any path. One-angle modes (plate, Parry) give a lifted curve instead of a surface. The ground can be the flat fisheye sky map or the celestial sphere itself, with the surface lifted radially.
- **Three degrees of freedom (third angle over a range).** Column ζ, plate tilt or Lowitz roll can take a whole range of values (wobbling crystals). The arc spreads into a patch whose edge has only two kinds of piece: the 2DOF boundaries and caustics at the two ends of the range, and arcs centered on the sun whose radii are critical deviation angles fixed by the light path. The app tests a point on each side of every candidate piece, asking whether this crystal population sends light there (1-D tracing along an equal-deviation curve, no grid), and draws the true outline with its 3DOF endpoints (tangent joins, corners, end-slice endpoints). The orientation plane becomes a 3D orientation space (a box whose top and bottom faces are the end orientation planes, with exact boundary surfaces and arc preimages inside), and the 3D lift becomes a stack with height = third angle.
- **Equal-intensity lines** (turn on in Layers). Lines joining sky points of equal brightness, labeled with the value (share of crystals per steradian). The intensity is the sum over every orientation landing on the point, Σ w/|J| / 4π², with J the light-point Jacobian and w either "projected area × Fresnel" (entry-face area facing the sun times the transmission/reflection at each face, all from the normal momenta) or geometric density only. No random crystals and no pixel counting: each line is traced point by point along "intensity = value", and ends on a caustic where the intensity jumps. Column prism-wedge paths take a few seconds; Lowitz 3-5 and pyramid paths need a one-dimensional solve and take ten or more. Two-angle orientations only (Column, Lowitz).
- **Mirror fill-in.** Mirroring the sky left to right brings in the orientations and light path that produce the mirror half. These are drawn in the orientation plane too, for example 3-1-5 ↔ 3-2-5.
- **Arc name.** As you type a path (basal and prism faces), the right panel names the arc for all four orientations, from the 336-arc table. It shows in three steps where the name comes from: move the internal mirrors to the end, let the wedge angle pick the family, then see what the faces and the combined mirror are in that orientation (horizontal, vertical or tilted). It also lists the other paths that draw the same halo; click one to switch to it.

You can choose:
- **Orientation**: column crystals (fixed c-axis tilt), plates, Parry, Lowitz. For Lowitz, ζ can make a full turn (0–360°) or only a half turn (0–180°); a half turn cuts the region off where the crystal lies flat, and that cut gets its own boundary curve and endpoints.
- **Sun elevation**: −90° to 90°.
- **Blue edge** (allow partial reflection).
- **Refractive index** (default 1.31).
- **External reflection**: a path of a single face (e.g. `3`) means light bounces off the outside of that face and never enters the crystal; the sky point is the Sun's mirror image in the face, and the path works wherever the face is lit. Parry 3 and Plate 1 give the subsun (a single point, or a disk of the Sun's radius with Sun size on), Plate 3 the external-reflection part of the parhelic circle; Column 3 spreads over the whole sky with a focus point at the subsun. With plates wobbling (third angle over a range), Plate 1 gives the sun pillar with its exact outline: when an end slice collapses to a single curve (rolling a crystal does not move its basal face), that curve itself joins the outline candidates. The arc-name card says which faces are horizontal, vertical or tilted in each orientation.
- **Sun size** (angular radius, default 0 = a point Sun). Above 0, every boundary in the Sky view becomes a penumbra band: no light outside it, the whole solar disk inside it. The half-width is r·|g|, where g is how fast the boundary moves sideways when the Sun moves (on caustics this is the envelope theorem; the azimuthal part is exact because the halo turns rigidly about the zenith). Each band edge is then refined exactly by searching the rim of the solar disk for the Sun position that pushes the boundary furthest, solving only near that point. Checked against re-running the whole engine at 36 points around the rim. Sundogs come out exactly one Sun diameter tall; the circumzenithal arc is sharper than the Sun (|g| ≈ 0.86 at 20°) until it smears out near 32°.
- **Pyramid faces**: by apex angle or Miller index. The crystal picker can show a pyramidal crystal, so faces 13–18 / 23–28 can be clicked into the path.
- **Real crystal size**: finite prism, aperture boundaries. With the pyramid crystal picked, truncated pyramids of adjustable height (h↑ / h↓) are added above and below the prism, and every face sequence (entry or exit through pyramid or basal faces too) is clipped by an exact linear program on the entry face.
- **Sky camera**: six projections; view direction and field of view can be typed in the left panel.

A built-in glossary explains every term in plain language first, symbols last. A step-by-step tutorial opens on the first visit (Tutorial in the top bar replays it). The interface is available in English (default) and Chinese.

## How it works

The method is called the *light-point method*. A ray direction is drawn as a point on a sphere: radius 1 in air, radius n in ice (1.31 by default).
- **Refraction** moves the point along the face normal from one sphere to the other.
- **Internal reflection** mirrors the point in the face.

A light path is then just a short chain of translations and mirror images. Whether it works for a given orientation comes down to the signs of a few scalars: g₀, q_k and q_E. The arc's boundaries are where those scalars reach their critical values, so they can be traced exactly. The caustic is the fold line of the map from orientation to sky direction, where the Jacobian J = (∂ᵤD × ∂ᵥD)·D is zero.

Some paths, such as column 3-5-6-8, squash every valid orientation onto one line in the sky (J ≡ 0). The tool detects this and does not trace a caustic, which would only be rounding noise.

*Parallel paths* are paths whose exit face, once the reflections are unfolded, is parallel to the entry face, for example 3-6, 3-5-7 and 3-1-5-7. In these the two refractions cancel, so the sky direction is just the sun in the combined mirror, D = L·S, whatever the refractive index. The tool computes D and J for them directly from this formula. Often a whole stretch of orientations lands on a single sky point there (the anthelion for column 3-1-5-7); such points are marked as focus points (◎).

The engine (`src/engine/`) is a line-by-line JavaScript port of the author's C# engine. It was cross-checked on 14 test cases covering:
- column and Lowitz orientations;
- partial reflection;
- pyramid paths;
- multiple paths at once;
- real-crystal apertures.

The orientation-plane grids match exactly. Roots, endpoints and connected lines agree to about 1e-13. The Monte Carlo clouds match point for point, because the .NET random generator was ported too.

## Build from source

```bash
npm install
```

```bash
npm run build
```

This writes `dist/LightPointTrace.html`, a single file with the CSS, JavaScript, Web Worker and three.js inlined, and a copy at `docs/index.html` for GitHub Pages. `npm run watch` rebuilds on every change, and `npm run serve` starts a local preview at <http://127.0.0.1:5178>.

```
src/engine/   light-point engine: chains, Jacobian, families, orientation plane, sky tracing, endpoints,
              aperture (real crystal), 3D lift mesh (lift.js), mirror paths (mirror.js), J ≡ 0 detection (collapse.js),
              endpoint tidy-up for parallel paths and focus points (parallel.js), arc names (classify.js + arcnames.js),
              3DOF outline and endpoints (dof3.js)
src/worker.js computation worker (each path runs in two workers in parallel: sky, and orientation plane → endpoints → lines)
src/app/      interface: main.js, render.js (sky / orientation plane), view3d.js (3D lift, three.js),
              sphere3d.js (celestial sphere), torus3d.js (orientation plane as a torus), dof3view.js (3DOF orientation space and lift), terms.js + glossary.js, i18n.js + locales/ (zh-CN source, en)
tools/        serve.mjs (local preview), check-locales.mjs (checks every locale against zh-CN)
```

To add a language, copy `src/app/locales/zh-CN.js`, translate it and register it in `src/app/i18n.js`. Then run `npm run check-locales`; it checks keys, `{placeholders}`, HTML tags and array lengths.

## License

[MIT](LICENSE)
