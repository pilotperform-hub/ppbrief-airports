/* PilotPerform Brief — airport diagram pack builder (approved 28 Nov 2026).
   Downloads each airport from OpenStreetMap (Overpass), keeps only airports whose runways pass the same check the app uses
   (every runway in the independent OurAirports list present, every runway end within 100 m), and writes:
     packs/<name>.json.gz          the pack the app installs (format "ppbrief-airports" v1)
     packs/<name>_report.md        every airport: in or left out, and why; taxiway / named taxiway / stand counts
     packs/packs.json              the list the app reads
   Map data only: no OFP, no NOTAM, no company data is ever read or written here.
   Usage: npx tsx build.ts <bank|large|all> [--only OTHH,OMDB] [--mock dir]   */
import { compact, checkApt, aptQuery, type AptData, type RwRef } from "./aptmap.ts";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { gzipSync } from "node:zlib";

const set = process.argv[2] ?? "bank";
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const bank = JSON.parse(readFileSync("airport_bank.json", "utf8"));
const pos: Record<string, [number, number, string]> = JSON.parse(readFileSync("positions.json", "utf8"));
const rwRef: Record<string, RwRef[]> = JSON.parse(readFileSync("runways_ref.json", "utf8"));
let list: string[] = set === "bank" ? [...bank.tier1, ...bank.tier2] : set === "large" ? bank.large : [...bank.tier1, ...bank.tier2, ...bank.large];
list = [...new Set(list)].sort(); if (arg("--only")) list = arg("--only")!.split(",").map((x) => x.trim().toUpperCase());
const mock = arg("--mock"); const REPO = process.env.GITHUB_REPOSITORY ?? ""; const BRANCH = process.env.PACK_BRANCH ?? "main";
const MIRRORS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://overpass.private.coffee/api/interpreter"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function slot() { try { const t = await (await fetch("https://overpass-api.de/api/status")).text(); if (/slots? available now/.test(t)) return;
  const w = [...t.matchAll(/in (\d+) seconds/g)].map((m) => +m[1]); if (w.length) await sleep(Math.min(...w) * 1000 + 500); } catch { /* status page not reachable: go on */ } }
async function get(icao: string, lat: number, lon: number): Promise<{ j: any; why: string }> {
  if (mock) { const f = `${mock}/${icao}.json`; return existsSync(f) ? { j: JSON.parse(readFileSync(f, "utf8")), why: "" } : { j: null, why: "no mock file" }; }
  let why = "";
  for (let round = 0; round < 2; round++) for (const u of MIRRORS) { if (u.includes("overpass-api.de")) await slot();
    try { const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 90000);
      const r = await fetch(u, { method: "POST", body: new URLSearchParams({ data: aptQuery(lat, lon) }), headers: { Accept: "application/json", "User-Agent": "ppbrief-airport-pack/1 (open data pack; github.com/" + REPO + ")" }, signal: ctl.signal });
      clearTimeout(tm); if (r.ok) return { j: await r.json(), why: "" }; why = `${new URL(u).host} HTTP ${r.status}`; if (r.status === 429 || r.status >= 500) await sleep(5000);
    } catch (e: any) { why = `${new URL(u).host} ${e?.name === "AbortError" ? "timeout" : "error"}`; await sleep(5000); } }
  return { j: null, why };
}

const made = new Date().toISOString(); const day = made.slice(0, 10); const out: AptData[] = []; const rows: string[] = []; let fail = 0, miss = 0;
for (const [n, c] of list.entries()) {
  const p = pos[c]; if (!p) { rows.push(`| ${c} | — | left out | not in the airport position list | | | |`); miss++; continue; }
  const { j, why } = await get(c, p[0], p[1]);
  if (!j) { rows.push(`| ${c} | ${p[2]} | left out | download failed (${why}) | | | |`); miss++; console.log(`${n + 1}/${list.length} ${c} not downloaded — ${why}`); continue; }
  const d = compact(c, j); const ck = checkApt(d, rwRef[c], []);
  const tw = d.tw.length, named = new Set(d.tw.filter((t) => t.ref).map((t) => t.ref)).size, st = d.st?.length ?? 0;
  if (!ck.ok) { rows.push(`| ${c} | ${p[2]} | left out | runway check: ${ck.why} | ${tw} | ${named} | ${st} |`); fail++; }
  else { out.push(d); rows.push(`| ${c} | ${p[2]} | in | runways checked, largest difference ${Math.round(ck.worst)} m | ${tw} | ${named} | ${st} |`); }
  console.log(`${n + 1}/${list.length} ${c} ${ck.ok ? "in" : "out — " + ck.why}`);
  if (!mock) await sleep(1000);   // polite to the public Overpass servers
}
mkdirSync("packs", { recursive: true });
const name = `ppbrief_airports_${set}`; const osm = out.map((a) => a.osm).filter(Boolean).sort()[0] ?? "";
const gz = gzipSync(JSON.stringify({ format: "ppbrief-airports", v: 1, made, app: "pack-builder", count: out.length, set,
  attribution: "Map data © OpenStreetMap contributors, available under the Open Database Licence (ODbL) — openstreetmap.org/copyright", airports: out }), { level: 9 });
writeFileSync(`packs/${name}.json.gz`, gz); const mb = Math.round(gz.length / 104857.6) / 10;
writeFileSync(`packs/${name}_report.md`, [`# Airport pack "${set}" — ${day}`, "", `Built ${made} · ${out.length} airports in · ${fail} left out by the runway check · ${miss} not downloaded · ${mb} MB`, "",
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
