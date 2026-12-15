"""Generate six scaled, group-exploded pie charts of PSE Draft 2027 ISP
Summary slide 40 (electric resource additions) as a standalone HTML page
with inline SVG, hover tooltips, a legend, a table view and dark mode."""
import json
import math
import sys

OUT = sys.argv[1]

# --- data: PSE Draft 2027 ISP Summary, slide 40 (verified visually) ----
GROUPS = [
    ("Demand side resources", "demand", [
        ("Conservation (aMW)", [183, 211, 211, 327, 380, 380]),
        ("Demand response", [296, 424, 424, 409, 532, 532]),
    ]),
    ("Distributed energy resources", "der", [
        ("Net metered solar", [310, 310, 310, 1197, 1197, 1197]),
        ("DER solar", [0, 40, 55, 35, 305, 55]),
        ("DER storage", [25, 5, 10, 58, 118, 238]),
    ]),
    ("Supply side resources", "supply", [
        ("Peaker", [2131, 2314, 2358, 5077, 5141, 5695]),
        ("Wind", [2375, 2275, 2475, 4475, 4275, 4575]),
        ("Storage", [1100, 1000, 1350, 2160, 2030, 2590]),
        ("Solar", [400, 400, 400, 955, 1020, 1475]),
        ("Nuclear", [0, 0, 0, 300, 300, 600]),
        ("Geothermal", [0, 0, 0, 300, 200, 300]),
    ]),
]
TOTALS = [6820, 6979, 7593, 15294, 15499, 17639]
PIES = [("CP1", 2037, 0), ("CP2", 2037, 1), ("CP3", 2037, 2),
        ("CP1", 2050, 3), ("CP2", 2050, 4), ("CP3", 2050, 5)]

# --- colors: one hue family per group, lightness steps within -----------
LIGHT = {
    "supply": ["#0a2e60", "#0f4a96", "#1b64be", "#257de0", "#519ced", "#84b9f3"],
    "der": ["#8f3a10", "#d85f1f", "#f9a06e"],
    "demand": ["#006b56", "#00b894"],
}
DARK = {
    "supply": ["#0f4a96", "#1b64be", "#2b86e6", "#519ced", "#84b9f3", "#b6d5f8"],
    "der": ["#a8471a", "#e76624", "#f9a06e"],
    "demand": ["#00a888", "#5fd4b9"],
}
# label ink inside a fill: white on dark steps, near-black on light steps
INK_DARK_ON = {"#519ced", "#84b9f3", "#f9a06e", "#00b894", "#6aabf1", "#9dc8f7",
               "#5fd4b9", "#338ced", "#e76624", "#00a888"}

# --- geometry -------------------------------------------------------------
W, H = 1180, 900
COLS = [205, 590, 975]
ROWS = [250, 640]
R_MAX = 158.0
T_MAX = max(TOTALS)
EXPLODE = 11  # px offset of each group away from the center
GAP = 2       # surface-color gap between slices


def polar(cx, cy, r, ang):
    """ang in radians, 0 = 12 o'clock, clockwise."""
    return cx + r * math.sin(ang), cy - r * math.cos(ang)


def slice_path(cx, cy, r, a0, a1):
    x0, y0 = polar(cx, cy, r, a0)
    x1, y1 = polar(cx, cy, r, a1)
    large = 1 if (a1 - a0) > math.pi else 0
    if a1 - a0 >= 2 * math.pi - 1e-9:
        xm, ym = polar(cx, cy, r, a0 + math.pi)
        return (f"M{cx:.1f},{cy:.1f} L{x0:.1f},{y0:.1f} A{r:.1f},{r:.1f} 0 0 1 {xm:.1f},{ym:.1f} "
                f"A{r:.1f},{r:.1f} 0 0 1 {x0:.1f},{y0:.1f} Z")
    return (f"M{cx:.1f},{cy:.1f} L{x0:.1f},{y0:.1f} "
            f"A{r:.1f},{r:.1f} 0 {large} 1 {x1:.1f},{y1:.1f} Z")


def fmt(n):
    return f"{n:,}"


svg = []
table_rows = []
slice_meta = []  # for tooltips
sid = 0
for (cp, year, k) in PIES:
    total = TOTALS[k]
    r = R_MAX * math.sqrt(total / T_MAX)
    cx = COLS[k % 3]
    cy = ROWS[k // 3]
    ang = 0.0
    svg.append(f'<g class="pie" aria-label="{cp} {year}: {fmt(total)} MW of additions">')
    svg.append(f'<text class="pie-title" x="{cx}" y="{cy - r - EXPLODE - 26}" text-anchor="middle">'
               f'{cp} · {year}</text>')
    svg.append(f'<text class="pie-total" x="{cx}" y="{cy - r - EXPLODE - 8}" text-anchor="middle">'
               f'{fmt(total)} MW</text>')
    for (gname, gkey, items) in GROUPS:
        gtotal = sum(v[k] for _, v in items)
        if gtotal == 0:
            continue
        g0 = ang
        g1 = ang + 2 * math.pi * gtotal / total
        gmid = (g0 + g1) / 2
        ox, oy = EXPLODE * math.sin(gmid), -EXPLODE * math.cos(gmid)
        gcx, gcy = cx + ox, cy + oy
        svg.append(f'<g class="group group-{gkey}" transform="translate({ox:.2f},{oy:.2f})">')
        for i, (name, vals) in enumerate(items):
            v = vals[k]
            if v == 0:
                continue
            a0 = ang
            a1 = ang + 2 * math.pi * v / total
            share = v / total
            light = LIGHT[gkey][i]
            dark = DARK[gkey][i]
            svg.append(
                f'<path class="slice" data-i="{sid}" d="{slice_path(cx, cy, r, a0, a1)}" '
                f'style="--fill-l:{light};--fill-d:{dark}" tabindex="0">'
                f'<title>{name}: {fmt(v)} MW, {share * 100:.1f}% of {cp} {year}</title></path>')
            # direct label only where it fits comfortably
            arc_px = (a1 - a0) * r * 0.62
            if share >= 0.085 and arc_px >= 52 and r >= 80:
                lx, ly = polar(cx, cy, r * 0.62, (a0 + a1) / 2)
                ink = "ink-dark" if light in INK_DARK_ON else "ink-light"
                dark_ink = "ink-dark" if dark in INK_DARK_ON else "ink-light"
                svg.append(
                    f'<text class="slice-label {ink}" data-dark-ink="{dark_ink}" x="{lx:.1f}" y="{ly:.1f}" '
                    f'text-anchor="middle">'
                    f'<tspan x="{lx:.1f}" dy="-0.25em">{name.replace(" (aMW)", "")}</tspan>'
                    f'<tspan x="{lx:.1f}" dy="1.15em">{fmt(v)}</tspan></text>')
            slice_meta.append({"name": name, "group": gname, "mw": v, "share": share,
                               "pie": f"{cp} {year}"})
            sid += 1
            ang = a1
        svg.append('</g>')
    svg.append('</g>')

# table
header = "<tr><th>Resource</th>" + "".join(
    f"<th>{cp} {year}</th>" for (cp, year, _) in PIES) + "</tr>"
body = []
for (gname, gkey, items) in GROUPS:
    body.append(f'<tr class="grp"><th colspan="7">{gname}</th></tr>')
    for (name, vals) in items:
        body.append(f"<tr><td>{name}</td>" + "".join(f"<td>{fmt(v)}</td>" for v in vals) + "</tr>")
body.append('<tr class="tot"><td>Total</td>' + "".join(f"<td>{fmt(v)}</td>" for v in TOTALS) + "</tr>")

legend = []
for (gname, gkey, items) in GROUPS:
    legend.append(f'<div class="lg-group"><div class="lg-head">{gname}</div>')
    for i, (name, _) in enumerate(items):
        legend.append(
            f'<div class="lg-item"><span class="sw" style="--fill-l:{LIGHT[gkey][i]};--fill-d:{DARK[gkey][i]}"></span>{name}</div>')
    legend.append('</div>')

html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PSE Draft 2027 ISP: electric resource additions by candidate portfolio</title>
<style>
.viz-root {{
  color-scheme: light;
  --surface-1: #ffffff; --page: #f9f9f9;
  --text-primary: #191919; --text-secondary: #666666;
  --border: rgba(11,11,11,0.10); --hair: #e7e7e7;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--text-primary); background: var(--surface-1);
  max-width: 1180px; margin: 0 auto; padding: 24px 20px 32px;
}}
@media (prefers-color-scheme: dark) {{
  :root:where(:not([data-theme="light"])) .viz-root {{
    color-scheme: dark; --surface-1: #191919; --page: #0b0b0b;
    --text-primary: #efefef; --text-secondary: #9c9c9c;
    --border: rgba(255,255,255,0.10); --hair: #303030;
  }}
  :root:where(:not([data-theme="light"])) .slice,
  :root:where(:not([data-theme="light"])) .sw {{ fill: var(--fill-d); background: var(--fill-d); }}
}}
:root[data-theme="dark"] .viz-root {{
  color-scheme: dark; --surface-1: #191919; --page: #0b0b0b;
  --text-primary: #efefef; --text-secondary: #9c9c9c;
  --border: rgba(255,255,255,0.10); --hair: #303030;
}}
:root[data-theme="dark"] .slice, :root[data-theme="dark"] .sw {{ fill: var(--fill-d); background: var(--fill-d); }}
body {{ margin: 0; background: var(--page, #f9f9f9); }}
h1 {{ font-size: 20px; font-weight: 600; margin: 0 0 4px; }}
.sub {{ color: var(--text-secondary); font-size: 14px; margin: 0 0 16px; max-width: 900px; }}
.row {{ display: flex; gap: 16px; align-items: center; margin-bottom: 8px; flex-wrap: wrap; }}
button {{ font: inherit; font-size: 13px; padding: 6px 12px; border: 1px solid var(--border);
  background: var(--surface-1); color: var(--text-primary); border-radius: 6px; cursor: pointer; }}
svg {{ width: 100%; height: auto; display: block; }}
.slice {{ fill: var(--fill-l); stroke: var(--surface-1); stroke-width: {GAP}px; stroke-linejoin: round;
  transition: opacity .12s; cursor: default; outline: none; }}
.slice:hover, .slice:focus-visible {{ opacity: .85; }}
.pie-title {{ font-size: 15px; font-weight: 600; fill: var(--text-primary); }}
.pie-total {{ font-size: 13px; fill: var(--text-secondary); }}
.slice-label {{ font-size: 12px; pointer-events: none; }}
.slice-label tspan:last-child {{ font-variant-numeric: tabular-nums; }}
.ink-light {{ fill: #ffffff; }} .ink-dark {{ fill: #0b0b0b; }}
.legend {{ display: flex; gap: 32px; flex-wrap: wrap; margin-top: 8px; font-size: 13px; }}
.lg-head {{ color: var(--text-secondary); font-weight: 600; margin-bottom: 4px; }}
.lg-item {{ display: flex; align-items: center; gap: 8px; margin: 2px 0; }}
.sw {{ width: 12px; height: 12px; border-radius: 3px; background: var(--fill-l); display: inline-block; }}
.note {{ color: var(--text-secondary); font-size: 12px; margin-top: 14px; }}
#tip {{ position: fixed; pointer-events: none; background: var(--text-primary); color: var(--surface-1);
  font-size: 12px; padding: 6px 9px; border-radius: 6px; display: none; z-index: 10; line-height: 1.35; }}
table {{ border-collapse: collapse; font-size: 13px; margin-top: 12px; width: 100%; }}
th, td {{ padding: 5px 10px; border-bottom: 1px solid var(--hair); text-align: right; }}
th:first-child, td:first-child {{ text-align: left; }}
tr.grp th {{ text-align: left; color: var(--text-secondary); padding-top: 12px; }}
tr.tot td {{ font-weight: 600; }}
td {{ font-variant-numeric: tabular-nums; }}
.hidden {{ display: none; }}
</style>
</head>
<body>
<div class="viz-root">
  <h1>PSE Draft 2027 ISP: electric resource additions by candidate portfolio</h1>
  <p class="sub">Cumulative additions through 2037 and 2050 for the three candidate portfolios. Each pie's area is
  proportional to its total. The three resource groups are pulled apart so they can be read as groups; slices
  within a group share a hue. Hover or focus a slice for its value and share.</p>
  <div class="row">
    <button id="toggle" aria-pressed="false">Show table</button>
    <button id="theme">Dark mode</button>
  </div>
  <div id="chart">
    <svg viewBox="0 0 {W} {H}" role="img" aria-labelledby="t">
      <title id="t">Six pie charts of resource additions, scaled to total MW, for CP1, CP2 and CP3 in 2037 and 2050</title>
      {''.join(svg)}
    </svg>
    <div class="legend">{''.join(legend)}</div>
  </div>
  <div id="table" class="hidden">
    <table><thead>{header}</thead><tbody>{''.join(body)}</tbody></table>
  </div>
  <p class="note">Values in nameplate MW, except conservation in average MW (aMW), as PSE reports them; PSE sums the two.
  Combined cycle is a row in PSE's table and is zero in every portfolio. Source: PSE, Draft 2027 Integrated System Plan
  Summary, Dec. 14, 2026, slide 40.</p>
  <div id="tip" role="tooltip"></div>
</div>
<script>
const META = {json.dumps(slice_meta)};
const tip = document.getElementById('tip');
function show(e) {{
  const m = META[+e.target.dataset.i];
  tip.innerHTML = `<b>${{m.name}}</b> · ${{m.pie}}<br>${{m.mw.toLocaleString()}} MW · ${{(m.share*100).toFixed(1)}}%<br><span style="opacity:.75">${{m.group}}</span>`;
  tip.style.display = 'block';
  move(e);
}}
function move(e) {{
  const x = (e.clientX ?? 0) + 14, y = (e.clientY ?? 0) + 14;
  tip.style.left = Math.min(x, window.innerWidth - tip.offsetWidth - 8) + 'px';
  tip.style.top = Math.min(y, window.innerHeight - tip.offsetHeight - 8) + 'px';
}}
function hide() {{ tip.style.display = 'none'; }}
document.querySelectorAll('.slice').forEach(p => {{
  p.addEventListener('mouseenter', show); p.addEventListener('mousemove', move);
  p.addEventListener('mouseleave', hide);
  p.addEventListener('focus', ev => {{ const b = p.getBoundingClientRect(); show({{target: p, clientX: b.x + b.width/2, clientY: b.y + b.height/2}}); }});
  p.addEventListener('blur', hide);
}});
const tg = document.getElementById('toggle');
tg.addEventListener('click', () => {{
  const on = tg.getAttribute('aria-pressed') !== 'true';
  tg.setAttribute('aria-pressed', on);
  tg.textContent = on ? 'Show chart' : 'Show table';
  document.getElementById('table').classList.toggle('hidden', !on);
  document.getElementById('chart').classList.toggle('hidden', on);
}});
const th = document.getElementById('theme');
function applyInk() {{
  const dark = document.documentElement.dataset.theme === 'dark' ||
    (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelectorAll('.slice-label').forEach(t => {{
    const d = t.dataset.darkInk, l = t.dataset.lightInk || (t.dataset.lightInk = t.classList.contains('ink-dark') ? 'ink-dark' : 'ink-light');
    t.classList.remove('ink-dark', 'ink-light'); t.classList.add(dark ? d : l);
  }});
  th.textContent = dark ? 'Light mode' : 'Dark mode';
}}
th.addEventListener('click', () => {{
  const cur = document.documentElement.dataset.theme;
  const dark = cur ? cur === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'light' : 'dark';
  applyInk();
}});
if (location.hash === '#dark' || location.hash === '#light') document.documentElement.dataset.theme = location.hash.slice(1);
applyInk();
</script>
</body>
</html>
"""
open(OUT, "w", encoding="utf-8").write(html)
print("wrote", OUT, "slices:", sid)
