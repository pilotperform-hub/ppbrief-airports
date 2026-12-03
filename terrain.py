# TR1 (Samy 3 Dec 22:50, approved): terrain around each airport of runways_ref.json, from the public AWS Terrain Tiles
# (terrarium PNG, zoom 10, ~150 m grid; SRTM/GMTED sources); every grid cell within the radius is checked (no sampling). For each airport: elevation at the runway mid-point and, in 8 sectors
# (N, NE, E, SE, S, SW, W, NW), the highest terrain within 25 NM and its distance. Not an operational source (not the chart MSA).
import json, math, io, sys, urllib.request, concurrent.futures as cf
import numpy as np
from PIL import Image
from scipy.ndimage import median_filter
Z = 10; R_NM = 25.0
def tile_xy(lat, lon):
    n = 2 ** Z; x = (lon + 180) / 360 * n; y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n; return x, y
CACHE = {}
def fetch(t):
    x, y = t; url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{Z}/{x}/{y}.png"
    for k in range(3):
        try:
            b = urllib.request.urlopen(url, timeout=30).read(); a = np.asarray(Image.open(io.BytesIO(b)).convert("RGB")).astype(np.float64)
            e = (a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256) - 32768; e = median_filter(e, size=3, mode="nearest")   # isolated spikes in the tiles (OTHH 2,234 ft, VHHH 7,674 ft) removed
            return t, np.clip(e, -500, 9000).astype(np.int16)
        except Exception as e: err = e
    return t, None
def main():
    ref = json.load(open("runways_ref.json")); apts = {}
    for icao, rws in ref.items():
        pts = [p for r in rws for p in (r[2], r[3]) if p]
        if pts: apts[icao] = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
    dlat = R_NM / 60; n = 2 ** Z
    def box(lat, lon):
        dlon = dlat / max(0.2, math.cos(math.radians(lat)))
        x0, y0 = tile_xy(min(84, lat + dlat), lon - dlon); x1, y1 = tile_xy(max(-84, lat - dlat), lon + dlon)
        return [(txr, ty) for ty in range(int(y0), int(y1) + 1) for txr in range(int(math.floor(x0)), int(math.floor(x1)) + 1)]
    def elev(lat, lon):
        x, y = tile_xy(lat, lon); a = CACHE.get((int(x) % n, int(y)))
        if a is None: return None
        return float(a[min(255, int((y - int(y)) * 256)), min(255, int((x - int(x)) * 256))])
    out = {}; skipped = []
    def process(icao):
        lat, lon = apts[icao]; e0 = elev(lat, lon); best = [(-1e9, 0.0)] * 8
        if e0 is None or abs(lat) > 84: skipped.append(icao); return   # listed in the file, never guessed
        for txr, ty in box(lat, lon):
            a = CACHE.get((txr % n, ty))
            if a is None: raise SystemExit(f"tile {txr % n},{ty} missing for {icao}: no partial terrain is published")
            px = txr + (np.arange(256) + 0.5) / 256; py = ty + (np.arange(256) + 0.5) / 256
            lo = px / n * 360 - 180; la = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * py / n))))
            LA, LO = np.meshgrid(la, lo, indexing="ij")
            dy = (LA - lat) * 60; dx = (LO - lon) * 60 * math.cos(math.radians(lat)); d = np.hypot(dx, dy)
            m = (d <= R_NM) & (d >= 0.5)
            if not m.any(): continue
            sec = ((((np.degrees(np.arctan2(dx, dy)) + 360) % 360) + 22.5) % 360 // 45).astype(int)
            for k in range(8):
                mk = m & (sec == k)
                if mk.any():
                    i = int(np.argmax(np.where(mk, a, -32768))); v = float(a.flat[i])
                    if v > best[k][0]: best[k] = (v, float(d.flat[i]))
        out[icao] = [round(e0 * 3.28084), [round(b[0] * 3.28084) if b[0] > -1e8 else None for b in best], [round(b[1], 1) for b in best]]
    order = sorted(apts, key=lambda k: (int(tile_xy(*apts[k])[1]) // 4, int(tile_xy(*apts[k])[0]) // 4))   # neighbours together
    print("airports", len(apts), flush=True); ex = cf.ThreadPoolExecutor(32)
    for b0 in range(0, len(order), 150):
        batch = order[b0:b0 + 150]; need = {(t[0] % n, t[1]) for k in batch for t in box(*apts[k])}
        for k in [k for k in CACHE if k not in need]: del CACHE[k]   # memory: only this batch's tiles
        for t, a in ex.map(fetch, sorted(need - set(CACHE))): CACHE[t] = a
        for icao in batch: process(icao)
        print("batch", b0, "tiles", len(need), flush=True)
    json.dump({"src": "AWS Terrain Tiles (terrarium z10, ~150 m grid, every cell within the radius) — public elevation model, not the chart MSA", "radius_nm": R_NM,
               "sectors": ["N", "NE", "E", "SE", "S", "SW", "W", "NW"], "skipped": skipped, "apt": out}, open("terrain_25nm.json", "w"), separators=(",", ":"))
    print("done", len(out), "skipped", skipped)
    for k in ("VHHH", "OTHH", "LXGB", "DAAG", "LOWI", "EGLL"): print("check", k, out.get(k))
if __name__ == "__main__": main()
