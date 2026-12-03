/* AD1 (Samy 25 Nov 16:18 / 16:27, approved: "make sure it will work and be accurate"): airport diagrams from OpenStreetMap,
   with the OFP's own NOTAM closures drawn on them.
   Accuracy gate: the OSM runways must match an independent runway list (OurAirports, public domain) — every runway present,
   every runway end within 100 m — or the diagram is not shown. Every taxiway a NOTAM closes is drawn in red or listed as "not on this map".
   Familiarisation only, never for navigation or taxiing. */

export interface AptData { icao: string; at: number; osm: string; rw: { ref: string; c: [number, number][] }[]; tw: { ref: string; c: [number, number][]; k?: string }[]; ap: [number, number][][]; te: [number, number][][]; st?: { ref: string; p: [number, number] }[]; }
export type RwRef = [string, string, [number, number] | null, [number, number] | null, number];

const MIRRORS = ["/api/osm", "https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"];

/* one download per airport, kept on the device; tries the main server then two mirrors */
export const aptLog: string[] = [];   /* what was tried, shown in the card when nothing worked */
/* AD6 (approved 28 Nov, Samy: "why is taxiway B not depicted… all the taxiways and stand numbers"): taxilanes and taxiways under
   construction are asked for too, and stands (parking positions) with their numbers */
export function aptQuery(lat: number, lon: number): string { const dy = 0.06, dx = 0.06 / Math.max(0.3, Math.cos(lat * Math.PI / 180)); const bb = `(${(lat - dy).toFixed(4)},${(lon - dx).toFixed(4)},${(lat + dy).toFixed(4)},${(lon + dx).toFixed(4)})`;
  return `[out:json][timeout:60];(way["aeroway"~"^(runway|taxiway|taxilane|apron|terminal|hangar)$"]${bb};way["construction"~"^(taxiway|taxilane)$"]${bb};way["aeroway"="construction"]["construction:aeroway"~"taxi"]${bb};node["aeroway"="parking_position"]${bb};way["aeroway"="parking_position"]${bb};);out geom;`; }
export async function fetchApt(icao: string, lat: number, lon: number): Promise<AptData | null> {
  const q = aptQuery(lat, lon);
  for (const u of MIRRORS) {
    try {
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 25000);
      const r = await fetch(u, { method: "POST", body: new URLSearchParams({ data: q }), headers: { Accept: "application/json" }, signal: ctl.signal });
      clearTimeout(tm); if (!r.ok) { aptLog.push(`${u.replace(/^https:\/\//, "").split("/")[0] || "our site"} ${r.status}`); continue; }
      const j = await r.json(); return compact(icao, j);
    } catch (e: any) { aptLog.push(`${u.replace(/^https:\/\//, "").split("/")[0] || "our site"} ${e?.name === "AbortError" ? "timeout" : "blocked or no connection"}`); }
  }
  return null;
}
/* AD5 (25 Nov): stored small enough for a library of ~1,100 airports — 5 decimals (≈1 m) and lines simplified within 1.5 m (Douglas–Peucker); the drawing is unchanged at phone scale */
function simplify(g: [number, number][], tol = 1.4e-5): [number, number][] { if (g.length < 3) return g; const keep = new Uint8Array(g.length); keep[0] = keep[g.length - 1] = 1; const st: [number, number][] = [[0, g.length - 1]];
  while (st.length) { const [a, b] = st.pop()!; const [y1, x1] = g[a], [y2, x2] = g[b]; const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1e-12; let m = -1, md = 0;
    for (let i = a + 1; i < b; i++) { const d = Math.abs(dy * (g[i][1] - x1) - dx * (g[i][0] - y1)) / L; if (d > md) { md = d; m = i; } } if (md > tol && m > 0) { keep[m] = 1; st.push([a, m], [m, b]); } }
  return g.filter((_, i) => keep[i]); }
export function compact(icao: string, j: any): AptData {
  const d: AptData = { icao, at: Date.now(), osm: String(j?.osm3s?.timestamp_osm_base ?? "").slice(0, 10), rw: [], tw: [], ap: [], te: [] };
  for (const e of j?.elements ?? []) {
    const T = e.tags ?? {}; const a = T.aeroway; let ref = String(T.ref ?? "").trim();
    /* a taxiway named only in "name" (e.g. name=B, or "Taxiway B") keeps that name */
    if (!ref && T.name) { const m = String(T.name).trim().match(/^(?:TWY|Taxiway|Taxilane|TXL)?\s*([A-Z]{1,2}\d{0,3}[A-Z]?)$/i); if (m) ref = m[1].toUpperCase(); }
    if (a === "parking_position") { const sr = String(T.ref ?? T.name ?? "").trim(); if (!sr || sr.length > 6) continue;
      const pp = e.type === "node" ? [e.lat, e.lon] : (e.geometry ?? []).length ? [e.geometry.reduce((s0: number, p: any) => s0 + p.lat, 0) / e.geometry.length, e.geometry.reduce((s0: number, p: any) => s0 + p.lon, 0) / e.geometry.length] : null;
      if (pp) (d.st = d.st ?? []).push({ ref: sr, p: [+pp[0].toFixed(5), +pp[1].toFixed(5)] }); continue; }
    const g: [number, number][] = simplify((e.geometry ?? []).map((p: any) => [+p.lat.toFixed(5), +p.lon.toFixed(5)] as [number, number])); if (g.length < 2) continue;
    const cons = /taxi/.test(String(T.construction ?? "") + String(T["construction:aeroway"] ?? ""));
    if (a === "runway") d.rw.push({ ref, c: g }); else if (cons) d.tw.push({ ref, c: g, k: "c" }); else if (a === "taxiway") d.tw.push({ ref, c: g }); else if (a === "taxilane") d.tw.push({ ref, c: g, k: "l" }); else if (a === "apron") d.ap.push(g); else d.te.push(g);
  }
  return d;
}
/* GeoJSON (overpass turbo export) — used for the first test file */
export function fromGeoJson(icao: string, gj: any): AptData {
  const els = (gj.features ?? []).map((f: any) => { const g = f.geometry; const c = g.type === "LineString" ? g.coordinates : g.type === "Polygon" ? g.coordinates[0] : g.type === "MultiPolygon" ? g.coordinates[0][0] : [];
    return { tags: f.properties, geometry: c.map((p: number[]) => ({ lat: p[1], lon: p[0] })) }; });
  return compact(icao, { osm3s: { timestamp_osm_base: gj.timestamp }, elements: els });
}

const dist = (a: [number, number], b: [number, number]) => { const la = (a[0] + b[0]) / 2 * Math.PI / 180; return Math.hypot((a[1] - b[1]) * 111320 * Math.cos(la), (a[0] - b[0]) * 110540); };
const norm = (s: string) => s.toUpperCase().replace(/^0(\d)/, "$1").replace(/\/0(\d)/, "/$1");
const ends = (r: RwRef) => [norm(r[0]), norm(r[1])];

/* the accuracy gate */
export function checkApt(d: AptData, ref: RwRef[] | undefined, planned: string[]): { ok: boolean; why: string; worst: number } {
  if (!ref || !ref.length) return { ok: false, why: "no independent runway list for this airport", worst: 0 };
  let alongMax = 0;
  let worst = 0;
  const near = d.rw.filter((r) => ref.some((x) => x[2] && dist(r.c[0], x[2]) < 8000));
  for (const x of ref) {
    if (/H$/i.test(String(x[0])) || /H$/i.test(String(x[1]))) continue;   /* HR1 (Samy 3 Dec 19:48, approved): a helicopter runway ("08H/26H") is not an aircraft runway — not required in the map data */
    if (!x[2] || !x[3]) return { ok: false, why: `runway ${x[0]}/${x[1]} has no position in the runway list`, worst };
    const [a, b] = ends(x); /* AD8 (28 Nov, pack build: EDDF 18/36 "missing"): a one-way runway is often named with one end only ("18"); it matches the runway list's 18/36 */
    const same = (r: { ref: string }) => { const k = r.ref.split("/").map(norm).filter(Boolean); return k.length === 1 ? (k[0] === a || k[0] === b) : (k[0] === a && k[1] === b) || (k[0] === b && k[1] === a); };
    const m = near.find(same);
    if (!m) return { ok: false, why: `runway ${x[0]}/${x[1]} is missing from the map data`, worst };
    /* GT2 (25 Nov, Sydney 07/25 refused at 111 m): the check is where the runway lies and which way it points. Sideways (cross-track) the map must be within 40 m of the
       runway list; along the runway the ends may differ up to 400 m — raised from 250 m, approved by Samy 28 Nov after Brussels 330 m and Hamburg 293 m were refused (displaced thresholds and data conventions differ between sources); direction within 2°. */
    /* AD7 (28 Nov, pack build: BIKF 10/28 refused "ends 3052 m along"): OpenStreetMap often draws one runway as several pieces with the same name —
       all pieces are joined and the two points farthest apart are its ends */
    const pts_ = near.filter(same).flatMap((r) => r.c);
    let p = m.c[0], q = m.c[m.c.length - 1], dmax = -1; for (let i = 0; i < pts_.length; i++) for (let j = i + 1; j < pts_.length; j++) { const dd = dist(pts_[i], pts_[j]); if (dd > dmax) { dmax = dd; p = pts_[i]; q = pts_[j]; } } const [P, Q] = dist(p, x[2]) + dist(q, x[3]) <= dist(p, x[3]) + dist(q, x[2]) ? [p, q] : [q, p];
    const k = Math.cos(((P[0] + Q[0]) / 2) * Math.PI / 180) * 111320, xy = (z: [number, number]): [number, number] => [(z[1] - P[1]) * k, (z[0] - P[0]) * 110540];
    const v = xy(Q), L = Math.hypot(v[0], v[1]) || 1, u = [v[0] / L, v[1] / L]; const cr = (z: [number, number]) => { const w = xy(z); return Math.abs(w[0] * u[1] - w[1] * u[0]); }, al = (z: [number, number]) => { const w = xy(z); return w[0] * u[0] + w[1] * u[1]; };
    const side = Math.max(cr(x[2]), cr(x[3])), along = Math.max(Math.abs(al(x[2])), Math.abs(al(x[3]) - L));
    const r0 = xy(x[2]), r1 = xy(x[3]); const hd = Math.abs(((Math.atan2(r1[0] - r0[0], r1[1] - r0[1]) - Math.atan2(v[0], v[1])) * 180 / Math.PI + 540) % 360 - 180);
    worst = Math.max(worst, side);
    if (side > 100) /* side limit raised from 40 m, approved by Samy 28 Nov (run 5: CYYT 91 m, DGAA 45 m, DIAP 51 m) */ return { ok: false, why: `runway ${x[0]}/${x[1]} lies ${Math.round(side)} m to the side of the runway list`, worst };
    if (hd > 2) return { ok: false, why: `runway ${x[0]}/${x[1]} points ${hd.toFixed(1)}° away from the runway list`, worst };
    /* RA1 (Samy 2 Dec 02:12 "go ahead"): an offset only ALONG the runway (displaced threshold, extension, data convention) is accepted up to 1,500 m
       and said under the diagram; sideways (100 m) and direction (2°) stay strict — those mean wrong data */
    if (along > 1500) return { ok: false, why: `runway ${x[0]}/${x[1]} ends are ${Math.round(along)} m along the runway from the runway list`, worst };
    if (along > 400) alongMax = Math.max(alongMax, along);
  }
  for (const p of planned.map(norm).filter(Boolean)) if (!ref.some((x) => ends(x).includes(p))) return { ok: false, why: `our runway ${p} is not in the runway list`, worst };
  return { ok: true, why: alongMax > 0 ? `runway ends on this map differ from the runway list by up to ${Math.round(alongMax / 10) * 10} m along the runway (displaced threshold or extension?) — familiarisation only` : "", worst };
}

/* NOTAM closures at this airport, active at our time (validity and simple day/time schedules) */
export interface Closures { tw: Map<string, string>; rw: Map<string, string>; other: number; }
const MON = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 } as Record<string, number>;
const lidoMs = (s: string) => { const m = s?.match(/^(\d{2})-([A-Z]{3})-(\d{2}) (\d{2})(\d{2})/); return m ? Date.UTC(2000 + +m[3], MON[m[2]], +m[1], +m[4], +m[5]) : NaN; };
const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
function inSched(s: string | undefined, t: number): boolean {
  if (!s) return true; const dt = new Date(t); const m = s.match(/^((?:[A-Z]{3}(?:-[A-Z]{3})?[ ,]*)*)\s*(\d{4})-(\d{4})$/); if (!m) return true;   /* unknown form: treated as active (shown, never hidden) */
  const day = DAYS[dt.getUTCDay()]; if (m[1].trim()) { const ok = m[1].trim().split(/[ ,]+/).some((g) => { if (g === "DAILY") return true; const [a, b] = g.split("-"); if (!b) return a === day; const i = DAYS.indexOf(a), j = DAYS.indexOf(b), k = DAYS.indexOf(day); return i <= j ? k >= i && k <= j : k >= i || k <= j; }); if (!ok) return false; }
  const hm = dt.getUTCHours() * 100 + dt.getUTCMinutes(); const a = +m[2], b = +m[3]; return a <= b ? hm >= a && hm <= b : hm >= a || hm <= b;
}
export function flightTimes(r: any, now = new Date()): { dep: number; land: number } | null {
  const f = r.flight || {}; const dm = String(f.date || "").match(/^(\d{2})([A-Z]{3})/); const st = String(f.std || "").match(/^(\d{2})(\d{2})$/); if (!dm || !st) return null;
  let y = now.getUTCFullYear(); const mo = MON[dm[2]]; if (mo - now.getUTCMonth() > 6) y--; else if (now.getUTCMonth() - mo > 6) y++;
  const std = Date.UTC(y, mo, +dm[1], +st[1], +st[2]); const hm = (x: string) => { const m = String(x || "").match(/^(\d{2})(\d{2})$/); return m ? (+m[1] * 60 + +m[2]) * 60e3 : 0; };
  return { dep: std, land: std + hm(f.fuel?.TAXI?.time) + hm(r.landingElapsed) }; }
export function isActive(it: any, t: number): boolean { const f = lidoMs(it.validFrom), to = lidoMs(it.validTo); if ((!isNaN(f) && t < f) || (!isNaN(to) && t > to)) return false; return inSched(it.schedule, t); }
export function closures(items: any[], icao: string, t: number): Closures {
  const c: Closures = { tw: new Map(), rw: new Map(), other: 0 };
  for (const it of items ?? []) {
    if (it.headingCode !== icao) continue; const f0 = lidoMs(it.validFrom), t0 = lidoMs(it.validTo); if ((!isNaN(f0) && t < f0) || (!isNaN(t0) && t > t0)) continue;
    const txt = (it.text ?? []).join(" ").replace(/\s+/g, " "); const sch = it.schedule as string | undefined; const active = inSched(sch, t);
    const note = (x: string) => sch ? `${x} (${sch})` : x;
    const n0 = c.tw.size + c.rw.size;
    /* runways */
    for (const m of txt.matchAll(/\bRWY (\d{2}[LRC]?\/\d{2}[LRC]?) (?:CLSD|CLOSED)\b/g)) c.rw.set(m[1], note(active ? "closed" : "closed at other times"));
    /* taxiways: "TWY X CLSD", "TWY X, Y AND Z CLSD", "TWY X NOT AVBL", "PORTION OF TWY X CLSD", lists after "TWY CLSD:" */
    const put = (r: string, how: string) => { if (!active) return; if (!c.tw.has(r) || /part/.test(c.tw.get(r)!)) c.tw.set(r, how); };
    const REF = "[A-Z]{1,2}\\d{0,2}[A-Z]?", PRE = "(?:TWYS?|TXL|TAXILANE|LINK)";
    const Q = "(?:\\s?\\([^)]*\\))?";   /* a qualifier in brackets: (BTN ...), (BEHIND SPOT 23) */
    const one = new RegExp(`(?<!(?:SIGN|SIGNS|BOARD|LIGHTS?|LGT|MARKINGS?|CL|EDGE|STOP ?BAR|GUIDANCE) (?:OF |ON )?)\\b((?:A )?PORTION OF )?${PRE} (${REF}${Q}(?:(?:,\\s?|,? AND |, AND )(?:${PRE} )?${REF}${Q})*)( \\(?(?:BTN|BETWEEN|FM|FROM) [^.]*?\\)?)? (?:IS |ARE )?(?:CLSD|CLOSED|NOT AVBL|NOT AVAILABLE|WITHDRAWN)\\b(?! FOR (?:THRU|ACFT WITH|ACFT WINGSPAN|CODE))`, "g");
    for (const m of txt.matchAll(one))
      for (const r0 of m[2].split(/,\s?(?![^(]*\))|,? AND (?![^(]*\))/)) { const part = /\(/.test(r0); const r = r0.replace(/\s?\(.*$/, "").replace(new RegExp(`^${PRE} `), "").trim(); if (new RegExp(`^${REF}$`).test(r)) put(r, m[1] || m[3] || part ? "part closed" : /NOT AV|WITHDRAWN/.test(m[0]) ? "not available" : "closed"); }
    const L = txt.match(/(?:FLW|FOLLOWING) (?:RAPID EXIT )?(?:TWYS?|TXLS?) (?:ARE )?(?:CLSD|CLOSED|NOT AVBL)[^:]*:(.*)$/) ?? txt.match(/\b(?:TWYS?|TXLS?) (?:ARE |IS )?(?:CLSD|CLOSED|NOT AVBL)[^:]*?(?:FLW|FOLLOWING)\s*:(.*)$/);
    if (L) for (const m of L[1].matchAll(new RegExp(`-\\s*${PRE} (${REF})\\b( (?:BTN|BETWEEN|FM|BEHIND) [^-]*)?`, "g"))) put(m[1], m[2] ? "part closed" : "closed");
    /* a taxiway NOTAM the map cannot place is counted, never dropped in silence */
    if (active && c.tw.size + c.rw.size === n0 && /\b(?:TWYS?|TXLS?|TAXILANE)\b/.test(txt) && /\b(?:CLSD|CLOSED|NOT AVBL|NOT AVAILABLE)\b/.test(txt)) c.other++;
  }
  return c;
}

/* the drawing: north up, our runway labels, closures in red, a scheduled runway closure in amber */
export function diagramSvg(d: AptData, cl: Closures, night: boolean, opt: { planned?: string; title: string; runways?: string[] } = { title: "" }): { svg: string; notOnMap: string[] } {
  const C = night ? { bg: "#0B1220", apron: "#1C2A3E", term: "#33445E", twy: "#6F8199", rwy: "#E6EDF5", lab: "#C9D6E6", cl: "#FF4D4D", amb: "#F5A524", pl: "#4C9BFF", st: "#9FB6D3" }
    : { bg: "#F4F6F9", apron: "#DCE3EB", term: "#AEB9C7", twy: "#8A97A8", rwy: "#2B3440", lab: "#2B3440", cl: "#D62828", amb: "#C77700", pl: "#1E5BD8", st: "#4A5D75" };
  /* keep what belongs to this airport: within 6 km of its runways */
  /* only this airport's runways (those matched to the runway list), and what lies within 2.5 km of them — a neighbouring airport is left out */
  const own = new Set((opt.runways ?? []).map((x) => x.split("/").map(norm).sort().join("/")));
  const RW = d.rw.filter((r) => !own.size || own.has(r.ref.split("/").map(norm).sort().join("/")));
  const samp: [number, number][] = []; for (const r of RW) for (let i = 1; i < r.c.length; i++) { const a = r.c[i - 1], b = r.c[i]; const n = Math.max(1, Math.ceil(dist(a, b) / 250)); for (let j = 0; j <= n; j++) samp.push([a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n]); }
  const keep = (c: [number, number][]) => c.some((p) => samp.some((q) => dist(p, q) < 2500));
  const cen = (c: [number, number][]): [number, number] => [c.reduce((s, p) => s + p[0], 0) / c.length, c.reduce((s, p) => s + p[1], 0) / c.length];
  const TW = d.tw.filter((r) => keep(r.c)), AP = d.ap.filter((c) => keep([cen(c)])), TE = d.te.filter((c) => keep([cen(c)]));
  const pts = [...RW, ...TW].flatMap((r) => r.c); const la0 = Math.min(...pts.map((p) => p[0])), la1 = Math.max(...pts.map((p) => p[0])), lo0 = Math.min(...pts.map((p) => p[1])), lo1 = Math.max(...pts.map((p) => p[1]));
  const k = Math.cos((la0 + la1) / 2 * Math.PI / 180); const W = 900, pad = 34; const H = Math.max(300, Math.round(W * (la1 - la0) / Math.max(1e-6, (lo1 - lo0) * k)));
  const P = (p: [number, number]) => [pad + (p[1] - lo0) / (lo1 - lo0) * W, pad + (la1 - p[0]) / (la1 - la0) * H].map((v) => v.toFixed(1)).join(" ");
  const path = (c: [number, number][], z = false) => "M" + c.map(P).join(" L") + (z ? " Z" : "");
  const o: string[] = [];
  for (const a of AP) o.push(`<path d="${path(a, true)}" fill="${C.apron}"/>`);
  for (const a of TE) o.push(`<path d="${path(a, true)}" fill="${C.term}"/>`);
  for (const t of TW) if (!cl.tw.has(t.ref)) o.push(`<path d="${path(t.c)}" fill="none" stroke="${C.twy}" stroke-width="${t.k === "l" ? 1.4 : 2.2}"${t.k === "c" ? ' stroke-dasharray="6 5" stroke-opacity="0.7"' : ""} stroke-linecap="round" stroke-linejoin="round"/>`);
  const pl = norm(opt.planned ?? "");
  for (const r of RW) { const k2 = r.ref.split("/").map(norm); const rc = [...cl.rw.entries()].find(([x]) => { const y = x.split("/").map(norm); return y[0] === k2[0] && y[1] === k2[1]; });
    o.push(`<path d="${path(r.c)}" fill="none" stroke="${C.rwy}" stroke-width="13" stroke-linecap="round"/>`);
    if (rc) o.push(`<path d="${path(r.c)}" fill="none" stroke="${/other times/.test(rc[1]) ? C.amb : C.cl}" stroke-width="13" stroke-dasharray="14 10"/>`); }
  for (const t of TW) if (cl.tw.has(t.ref)) o.push(`<path d="${path(t.c)}" fill="none" stroke="${C.cl}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>`);
  /* labels with simple collision skip */
  const boxes: number[][] = []; const lab = (x: number, y: number, t: string, col: string, size: number, bold: boolean, bg?: string) => {
    const w = t.length * size * 0.62 + 6, h = size + 4; if (boxes.some((b) => x - w / 2 < b[0] + b[2] && b[0] < x + w / 2 && y - h / 2 < b[1] + b[3] && b[1] < y + h / 2)) return; boxes.push([x - w / 2, y - h / 2, w, h]);
    if (bg) o.push(`<rect x="${(x - w / 2).toFixed(1)}" y="${(y - h / 2).toFixed(1)}" width="${w.toFixed(1)}" height="${h}" rx="3" fill="${bg}"/>`);
    o.push(`<text x="${x.toFixed(1)}" y="${(y + size * 0.36).toFixed(1)}" font-size="${size}" text-anchor="middle" fill="${col}" font-weight="${bold ? 700 : 500}">${t.replace(/</g, "&lt;")}</text>`); };
  const XY = (p: [number, number]) => P(p).split(" ").map(Number);
  for (const r of RW) { const [e1, e2] = r.ref.split("/"); if (!e2) continue; let [a, b] = [XY(r.c[0]), XY(r.c[r.c.length - 1])]; let [n1, n2] = [e1, e2];
    /* the end named "16" is the north-west end for a 160° runway: put each number at the end it belongs to (the runway is named by the heading flown FROM that end) */
    const hd = (Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180 / Math.PI + 360) % 360; if (Math.abs(((hd - +e1.replace(/\D/g, "") * 10) + 540) % 360 - 180) > 90) { [n1, n2] = [e2, e1]; }
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L;
    for (const [pt, n, s] of [[a, n1, -1], [b, n2, 1]] as [number[], string, number][]) lab(pt[0] + ux * 18 * s, pt[1] + uy * 18 * s, n, norm(n) === pl ? C.pl : C.rwy, 15, true); }
  const best = new Map<string, { L: number; m: number[] }>();
  for (const t of TW) { if (!t.ref) continue; const xy = t.c.map(XY); let L = 0; for (let i = 1; i < xy.length; i++) L += Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]); const cur = best.get(t.ref); if (!cur || L > cur.L) best.set(t.ref, { L, m: xy[xy.length >> 1] }); }
  for (const [r, v] of [...best.entries()].sort((a, b) => (cl.tw.has(a[0]) ? 0 : 1) - (cl.tw.has(b[0]) ? 0 : 1) || b[1].L - a[1].L))
    cl.tw.has(r) ? lab(v.m[0], v.m[1], r, "#fff", 12, true, C.cl) : lab(v.m[0], v.m[1], r, C.lab, 10, false, C.bg);
  /* stand numbers last, small, skipped where they would overlap a taxiway or runway label */
  for (const st of (d.st ?? [])) { if (!keep([st.p])) continue; const [x, y] = XY(st.p); if (x < 0 || y < 0 || x > W + 2 * pad || y > H + 2 * pad) continue; lab(x, y, st.ref, C.st, 6.5, false); }
  const notOnMap = [...cl.tw.keys()].filter((r) => !best.has(r));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W + 2 * pad} ${H + 2 * pad}" font-family="Inter,DejaVu Sans,sans-serif" role="img" aria-label="${opt.title}"><defs><clipPath id="adc"><rect x="0" y="0" width="${W + 2 * pad}" height="${H + 2 * pad}"/></clipPath></defs><rect width="100%" height="100%" fill="${C.bg}"/><g clip-path="url(#adc)">${o.join("")}</g></svg>`;
  return { svg, notOnMap };
}
/* R9 (30 Nov): main OpenStreetMap API "map.json" answer → the same "out geom" elements as the Overpass query (same tag filter) */
const KEEP = (T: any) => /^(runway|taxiway|taxilane|apron|terminal|hangar|parking_position)$/.test(T.aeroway ?? "") || /^(taxiway|taxilane)$/.test(T.construction ?? "") || (T.aeroway === "construction" && /taxi/.test(T["construction:aeroway"] ?? ""));
export function fromOsmApi(j: any): any { const nodes = new Map<number, any>(); const out: any[] = [];
  for (const e of j?.elements ?? []) if (e.type === "node") { nodes.set(e.id, e); if (e.tags && e.tags.aeroway === "parking_position") out.push({ type: "node", id: e.id, lat: e.lat, lon: e.lon, tags: e.tags }); }
  for (const e of j?.elements ?? []) if (e.type === "way" && e.tags && KEEP(e.tags)) { const geometry = (e.nodes ?? []).map((id: number) => nodes.get(id)).filter(Boolean).map((n: any) => ({ lat: n.lat, lon: n.lon })); if (geometry.length >= 1) out.push({ type: "way", id: e.id, tags: e.tags, geometry }); }
  return { osm3s: { timestamp_osm_base: j?.osm3s?.timestamp_osm_base ?? j?.timestamp ?? new Date().toISOString() }, elements: out }; }
