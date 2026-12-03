/* PilotPerform Brief — airport diagram pack builder (approved 28 Nov 2026).
   Downloads each airport from OpenStreetMap (Overpass), keeps only airports whose runways pass the same check the app uses
   (every runway in the independent OurAirports list present, every runway end within 100 m), and writes:
     packs/<name>.json.gz          the pack the app installs (format "ppbrief-airports" v1)
     packs/<name>_report.md        every airport: in or left out, and why; taxiway / named taxiway / stand counts
     packs/packs.json              the list the app reads
   Map data only: no OFP, no NOTAM, no company data is ever read or written here.
   Usage: npx tsx build.ts <bank|large|all> [--only OTHH,OMDB] [--mock dir]   */
import { compact, checkApt, aptQuery, fromOsmApi, type AptData, type RwRef } from "./aptmap.ts";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";

const set = process.argv[2] ?? "bank";
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const bank = JSON.parse(readFileSync("airport_bank.json", "utf8"));
const pos: Record<string, [number, number, string]> = JSON.parse(readFileSync("positions.json", "utf8"));
const rwRef: Record<string, RwRef[]> = JSON.parse(readFileSync("runways_ref.json", "utf8"));
let list: string[] = set === "bank" ? [...bank.tier1, ...bank.tier2] : set === "large" ? bank.large : [...bank.tier1, ...bank.tier2, ...bank.large];
list = [...new Set(list)];   /* R8 (30 Nov): bank order kept — tier 1 (our own airports, OTHH first) before alternates; was alphabetical */ if (arg("--only")) list = arg("--only")!.split(",").map((x) => x.trim().toUpperCase());
const mock = arg("--mock"); const REPO = process.env.GITHUB_REPOSITORY ?? ""; const BRANCH = process.env.PACK_BRANCH ?? "main";
const MIRRORS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://overpass.private.coffee/api/interpreter"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/* R8 (30 Nov, run 29 Nov: every server rested after 4 airports, then 137 airports marked "all map servers resting" in 20 s and the run ended after 7 min):
   large airports get 180 s instead of 60 s, and when every server is resting the run WAITS for the first one to come back instead of skipping the airport */
const Q = (lat: number, lon: number) => aptQuery(lat, lon).replace("[timeout:60]", "[timeout:180]"); const TMO = 200000;
async function waitServer() { while (!usable().length) { const t = Math.min(...MIRRORS.map((u) => down[u] ?? 0)) - Date.now(); if (Date.now() - T0 > 255 * 60000) return; console.log(`all map servers resting — waiting ${Math.ceil(t / 60000)} min`); await sleep(Math.max(5000, t + 1000)); } }

async function slot() { try { const t = await (await fetch("https://overpass-api.de/api/status")).text(); if (/slots? available now/.test(t)) return;
  const w = [...t.matchAll(/in (\d+) seconds/g)].map((m) => +m[1]); if (w.length) await sleep(Math.min(...w) * 1000 + 500); } catch { /* status page not reachable: go on */ } }
/* R7 (Samy 28 Nov 21:32, after run 6: 55 timeouts, 100 airports never reached): one try per server per airport (was two rounds),
   and a server that times out 3 times in a row is rested for 20 minutes — no more ≈6 minutes lost on each failed airport */
const T0 = Date.now();
const down: Record<string, number> = {}, strikes: Record<string, number> = {};
const usable = () => MIRRORS.filter((u) => !(down[u] && Date.now() < down[u]));
function hit(u: string, ok: boolean) { if (ok) { strikes[u] = 0; return; } strikes[u] = (strikes[u] ?? 0) + 1; if (strikes[u] >= 3) { down[u] = Date.now() + 20 * 60000; strikes[u] = 0; console.log(`${new URL(u).host}: 3 failures in a row, rested for 20 min`); } }
/* R9 (Samy 30 Nov "continue"; run of 30 Nov: 38 airports in, OTHH and WADD left out — 84 Overpass timeouts/errors and 61 "all servers resting"):
   when the Overpass servers fail, the airport is downloaded from the main OpenStreetMap API instead (GET map.json for the same box,
   limit 50,000 nodes — a dense box answers HTTP 400 and stays left out). Ways and nodes are turned into the same "out geom" elements,
   with the same tag filter as the Overpass query, so compact() and the runway check are unchanged. One request at a time, 2 s apart. */
/* R10 (Samy 30 Nov 20:05, approved): run of 30 Nov (R9): the API answered HTTP 400 "box too dense" for almost every airport (limit 50,000 nodes).
   A dense box is now split into 4 quarters, again and again down to 1/64 of the box; the pieces are joined (each node and way once) and turned
   into the same "out geom" elements. One request at a time, 2 s apart; at most 64 requests per airport. */
/* R11 (Samy 30 Nov 22:33 "make it work"; run of 30 Nov R10: 77 airports, 65 failed on HTTP 429 "too many requests"): a 429 is not a failure —
   the build waits as long as the server asks (Retry-After, else 60 s, at most 5 min) and tries the same piece again, up to 4 times; after each 429
   the spacing between requests grows (2 s -> up to 10 s) for the rest of the run, so the server is not asked faster than it allows. */
let osmGap = 2000;
async function osmTile(s0: number, w0: number, n0: number, e0: number, tries = 0): Promise<{ j: any; st: number; why: string }> {
  const r0 = await osmTile1(s0, w0, n0, e0);
  if (r0.st === 429 && tries < 4) { const wait = Math.min(300, Math.max(60, (r0 as any).retry ?? 60)) * 1000; osmGap = Math.min(10000, osmGap + 2000); console.log(`OSM API 429: waiting ${wait / 1000} s, then every ${osmGap / 1000} s`); await sleep(wait); return osmTile(s0, w0, n0, e0, tries + 1); }
  return r0; }
async function osmTile1(s0: number, w0: number, n0: number, e0: number): Promise<{ j: any; st: number; why: string; retry?: number }> {
  try { await sleep(osmGap); const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 120000);
    const r = await fetch(`https://api.openstreetmap.org/api/0.6/map.json?bbox=${w0.toFixed(5)},${s0.toFixed(5)},${e0.toFixed(5)},${n0.toFixed(5)}`, { headers: { Accept: "application/json", "User-Agent": "ppbrief-airport-pack/1 (open data pack; github.com/" + REPO + ")" }, signal: ctl.signal }); clearTimeout(tm);
    if (!r.ok) { const body = (await r.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 160); if (r.status === 400) console.log(`OSM API 400 body: ${body}`);   /* R12 (1 Dec): log what the server actually says — "too dense" was assumed */
      return { j: null, st: r.status, why: `OSM API HTTP ${r.status}${r.status === 400 ? ` (${body || "no reason given"})` : r.status === 429 ? " (too many requests)" : ""}`, retry: +(r.headers.get("retry-after") ?? "") || undefined }; } return { j: await r.json(), st: 200, why: "" };
  } catch (e: any) { return { j: null, st: 0, why: `OSM API ${e?.name === "AbortError" ? "timeout" : "error"}` }; } }
/* R13 (Samy 2 Dec 02:12 "go ahead"; SBBR and LPPT "still at 1/64"): the fixed 13 km square takes in the city next to the airport, so even 1/64
   pieces were over 50,000 points. The OSM API box is now the runways' own extent (runway list) plus about 2 km; splitting may go to 1/256. */
function rwBox(icao: string): number[] | null { const ps = (rwRef[icao] ?? []).flatMap((x: any) => [x[2], x[3]]).filter((p: any) => Array.isArray(p) && p.length === 2);
  if (!ps.length) return null; const la = ps.map((p: any) => p[0]), lo = ps.map((p: any) => p[1]); const mla = (Math.min(...la) + Math.max(...la)) / 2, dy = 0.018, dx = 0.018 / Math.max(0.3, Math.cos(mla * Math.PI / 180));
  return [Math.min(...la) - dy, Math.min(...lo) - dx, Math.max(...la) + dy, Math.max(...lo) + dx]; }
async function osmApi(lat: number, lon: number, icao = ""): Promise<{ j: any; why: string }> { const [s0, w0, n0, e0] = rwBox(icao) ?? boxOf(lat, lon);
  const seen = new Set<string>(); const els: any[] = []; let n = 0, ts = "";
  const grab = async (s: number, w: number, nn: number, e: number, depth: number): Promise<string> => {
    if (++n > 340) return "OSM API: more than 340 pieces needed";
    const t = await osmTile(s, w, nn, e);
    if (t.j) { ts = ts || t.j.osm3s?.timestamp_osm_base || t.j.timestamp || ""; for (const x of t.j.elements ?? []) { const k = `${x.type}${x.id}`; if (!seen.has(k)) { seen.add(k); els.push(x); } } return ""; }
    if (t.st !== 400 || depth >= 4) return t.why + (t.st === 400 ? " — still at 1/256" : "");
    const my = (s + nn) / 2, mx = (w + e) / 2;
    for (const [a, b, c, d] of [[s, w, my, mx], [s, mx, my, e], [my, w, nn, mx], [my, mx, nn, e]]) { const why = await grab(a, b, c, d, depth + 1); if (why) return why; }
    return ""; };
  const why = await grab(s0, w0, n0, e0, 0); if (why) return { j: null, why };
  console.log(`OSM API: ${n} request(s), ${els.length} elements`);
  return { j: fromOsmApi({ elements: els, osm3s: { timestamp_osm_base: ts } }), why: "" }; }
async function get(icao: string, lat: number, lon: number): Promise<{ j: any; why: string }> { const a = await getOverpass(icao, lat, lon); if (a.j || mock) return a; const b = await osmApi(lat, lon, icao); return b.j ? b : { j: null, why: `${a.why}; ${b.why}` }; }
async function getOverpass(icao: string, lat: number, lon: number): Promise<{ j: any; why: string }> {
  if (mock) { const f = `${mock}/${icao}.json`; return existsSync(f) ? { j: JSON.parse(readFileSync(f, "utf8")), why: "" } : { j: null, why: "no mock file" }; }
  let why = "all map servers resting";   /* R9: no waiting for a resting server — the OSM API is tried instead */
  for (const u of usable()) { if (u.includes("overpass-api.de")) await slot();
    try { const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), TMO);
      const r = await fetch(u, { method: "POST", body: new URLSearchParams({ data: Q(lat, lon) }), headers: { Accept: "application/json", "User-Agent": "ppbrief-airport-pack/1 (open data pack; github.com/" + REPO + ")" }, signal: ctl.signal });
      clearTimeout(tm); if (r.ok) { const j = await r.json(); hit(u, true); return { j, why: "" }; } why = `${new URL(u).host} HTTP ${r.status}`; hit(u, false); if (r.status === 429 || r.status >= 500) await sleep(5000);
    } catch (e: any) { why = `${new URL(u).host} ${e?.name === "AbortError" ? "timeout" : "error"}`; hit(u, false); await sleep(3000); } }
  return { j: null, why };
}

/* Batches (28 Nov, run #4 took ≈3 min per airport): 8 airports per request to the map server, split back by each airport's box;
   an airport whose batch fails is tried alone */
function inner(q: string) { return q.slice(q.indexOf("(") + 1, q.lastIndexOf(");out geom;")); }
function boxOf(lat: number, lon: number) { const dy = 0.06, dx = 0.06 / Math.max(0.3, Math.cos(lat * Math.PI / 180)); return [lat - dy, lon - dx, lat + dy, lon + dx]; }
const pre: Record<string, any> = {}; let batchFails = 0;   /* run 6 (28 Nov): after two failed batches, airports are fetched one by one (run 5: ≈13 min lost per failed batch) */
async function batch(codes: string[]) {
  const ok = codes.filter((c) => pos[c]); if (!ok.length || mock || batchFails >= 2) return;
  const q = `[out:json][timeout:180];(${ok.map((c) => inner(aptQuery(pos[c][0], pos[c][1]))).join("")});out geom;`;
  for (const u of MIRRORS) {
    try { if (u.includes("overpass-api.de")) await slot();
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), TMO);
      const r = await fetch(u, { method: "POST", body: new URLSearchParams({ data: q }), headers: { Accept: "application/json" }, signal: ctl.signal }); clearTimeout(tm);
      if (!r.ok) { await sleep(5000); continue; }
      const j = await r.json();
      for (const c of ok) { const [a, b, cc, d] = boxOf(pos[c][0], pos[c][1]);
        const inb = (la: number, lo: number) => la >= a && la <= cc && lo >= b && lo <= d;
        pre[c] = { osm3s: j.osm3s, elements: (j.elements ?? []).filter((e: any) => e.type === "node" ? inb(e.lat, e.lon) : (e.geometry ?? []).some((g: any) => inb(g.lat, g.lon))) }; }
      batchFails = 0; return;
    } catch { await sleep(5000); } }
  batchFails++;
}
const made = new Date().toISOString(); const day = made.slice(0, 10); const out: AptData[] = []; const rows: string[] = []; let fail = 0, miss = 0;
/* R7: each run keeps what the last pack already has (if it still passes today's runway check) and only downloads the rest;
   an airport left out by the runway check is tried again after 30 days (the map or the runway list may have been corrected) */
const name = `ppbrief_airports_${set}`; const prevF = `packs/${name}.json.gz`;
const prev: any = (() => { try { return existsSync(prevF) && !arg("--fresh") ? JSON.parse(gunzipSync(readFileSync(prevF)).toString("utf8")) : null; } catch { return null; } })();
const checked: Record<string, { r: "in" | "out"; why: string; day: string }> = { ...(prev?.checked ?? {}) };
const kept: Record<string, AptData> = {}; let keptN = 0;
for (const a of (prev?.airports ?? []) as AptData[]) { const c = (a as any).icao ?? (a as any).id; if (!c || !list.includes(c)) continue; const ck = checkApt(a, rwRef[c], []); if (ck.ok) { kept[c] = a; checked[c] = { r: "in", why: `runways checked, largest difference ${Math.round(ck.worst)} m`, day: checked[c]?.day ?? day }; } }
/* RA1b (2 Dec): a refusal is kept 30 days only under the same runway check; when the check changes (CHECK_V), every refused airport is tried again */
const CHECK_V = "HR1";   /* HR1 (3 Dec): helicopter runways no longer required — every refused airport is tried again */
const recentOut = (c: string) => checked[c]?.r === "out" && (checked[c] as any).v === CHECK_V && (Date.parse(day) - Date.parse(checked[c].day)) < 30 * 86400000;
list = [...list.filter((c) => !kept[c] && !recentOut(c)), ...list.filter((c) => kept[c] || recentOut(c))];   // new work first
let stopped = 0;
for (const [n, c] of list.entries()) {
  if (!mock && Date.now() - T0 > 260 * 60000 && !kept[c] && !recentOut(c)) { stopped++; rows.push(`| ${c} | ${pos[c]?.[2] ?? "—"} | left out | not reached (time limit), next run | | | |`); continue; }   // publish what is done before the job's 5-hour limit
  const p = pos[c]; if (!p) { rows.push(`| ${c} | — | left out | not in the airport position list | | | |`); miss++; continue; }
  if (kept[c]) { const d = kept[c]; out.push(d); keptN++; rows.push(`| ${c} | ${p[2]} | in | ${checked[c].why} (kept from ${checked[c].day}) | ${d.tw.length} | ${new Set(d.tw.filter((t) => t.ref).map((t) => t.ref)).size} | ${d.st?.length ?? 0} |`); continue; }
  if (recentOut(c)) { rows.push(`| ${c} | ${p[2]} | left out | runway check (${checked[c].day}): ${checked[c].why} | | | |`); fail++; continue; }
  if (n % 8 === 0) await batch(list.slice(n, n + 8).filter((x) => !kept[x] && !recentOut(x)));
  const { j, why } = pre[c] ? { j: pre[c], why: "" } : await get(c, p[0], p[1]); delete pre[c];
  if (!j) { rows.push(`| ${c} | ${p[2]} | left out | download failed (${why}) | | | |`); miss++; console.log(`${n + 1}/${list.length} ${c} not downloaded — ${why}`); continue; }
  const d = compact(c, j); const ck = checkApt(d, rwRef[c], []);
  const tw = d.tw.length, named = new Set(d.tw.filter((t) => t.ref).map((t) => t.ref)).size, st = d.st?.length ?? 0;
  if (!ck.ok) { rows.push(`| ${c} | ${p[2]} | left out | runway check: ${ck.why} | ${tw} | ${named} | ${st} |`); fail++; checked[c] = { r: "out", why: ck.why, day, v: CHECK_V } as any; }
  else { out.push(d); checked[c] = { r: "in", why: `runways checked, largest difference ${Math.round(ck.worst)} m`, day }; rows.push(`| ${c} | ${p[2]} | in | runways checked, largest difference ${Math.round(ck.worst)} m | ${tw} | ${named} | ${st} |`); }
  console.log(`${n + 1}/${list.length} ${c} ${ck.ok ? "in" : "out — " + ck.why}`);
  if (!mock) await sleep(1000);   // polite to the public Overpass servers
}
mkdirSync("packs", { recursive: true });
const osm = out.map((a) => a.osm).filter(Boolean).sort()[0] ?? "";
const gz = gzipSync(JSON.stringify({ format: "ppbrief-airports", v: 1, made, app: "pack-builder", count: out.length, set, checked,
  attribution: "Map data © OpenStreetMap contributors, available under the Open Database Licence (ODbL) — openstreetmap.org/copyright", airports: out }), { level: 9 });
writeFileSync(`packs/${name}.json.gz`, gz); const mb = Math.round(gz.length / 104857.6) / 10;
writeFileSync(`packs/${name}_report.md`, [`# Airport pack "${set}" — ${day}`, "", `Built ${made} · ${out.length} airports in (${keptN} kept from earlier runs) · ${fail} left out by the runway check · ${miss} not downloaded · ${stopped} not reached (time limit) · ${mb} MB`, "",
  "Map data © OpenStreetMap contributors (ODbL). Familiarisation only, never for navigation or taxiing.", "",
  "An airport is in only when every runway of the independent OurAirports list is present and every runway end is within 100 m.",
  "Taxiways a NOTAM closes but the map does not have are flagged by the app for each flight (\"not on this map\").", "",
  "| ICAO | Name | Pack | Why | Taxiway lines | Named taxiways | Stands |", "|---|---|---|---|---|---|---|", ...rows, ""].join("\n"));
const lp = "packs/packs.json"; const L: any[] = existsSync(lp) ? JSON.parse(readFileSync(lp, "utf8")).filter((x: any) => x.file !== `${name}.json.gz`) : [];
L.push({ file: `${name}.json.gz`, label: set === "bank" ? "bank + alternates" : set === "large" ? "large airports" : "all airports", count: out.length, mb, made: day,
  ...(REPO ? { url: `https://raw.githubusercontent.com/${REPO}/${BRANCH}/packs/${name}.json.gz` } : {}) });
writeFileSync(lp, JSON.stringify(L, null, 1));
console.log(`pack ${name}: ${out.length} in, ${fail} failed the runway check, ${miss} not downloaded, ${mb} MB`);
if (!out.length) process.exit(1);
if (stopped) console.log(`time limit: ${stopped} airports left for the next run`);
