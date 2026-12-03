# TR1 (Samy 3 Dec 22:50, approved): terrain around each airport of runways_ref.json, from the public AWS Terrain Tiles
# (terrarium PNG, zoom 10, ~150 m grid; SRTM/GMTED sources); every grid cell within the radius is checked (no sampling). For each airport: elevation at the runway mid-point and, in 8 sectors
# (N, NE, E, SE, S, SW, W, NW), the highest terrain within 25 NM and its distance. Not an operational source (not the chart MSA).
import json, math, io, sys, urllib.request, concurrent.futures as cf
import numpy as np
from PIL import Image
Z = 10; R_NM = 25.0
def tile_xy(lat, lon):
    n = 2 ** Z; x = (lon + 180) / 360 * n; y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n; return x, y
CACHE = {}
def fetch(t):
    x, y = t; url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{Z}/{x}/{y}.png"
    for k in range(3):
        try:
            b = urllib.request.urlopen(url, timeout=30).read(); a = np.asarray(Image.open(io.BytesIO(b)).convert("RGB")).astype(np.float64)
            return t, (a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256) - 32768
        except Exception as e: err = e
    return t, None
def main():
    ref = json.load(open("runways_ref.json")); apts = {}
    for icao, rws in ref.items():
        pts = [p for r in rws for p in (r[2], r[3]) if p]
        if pts: apts[icao] = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
    need = set(); dlat = R_NM / 60
    for lat, lon in apts.values():
        dlon = dlat / max(0.2, math.cos(math.radians(lat)))
        x0, y0 = tile_xy(min(84, lat + dlat), lon - dlon); x1, y1 = tile_xy(max(-84, lat - dlat), lon + dlon)
        for ty in range(int(y0), int(y1) + 1):
            for tx in range(int(math.floor(x0)), int(math.floor(x1)) + 1): need.add((tx % 2 ** Z, ty))   # every tile of the box, not only its corners
    print("airports", len(apts), "tiles", len(need), flush=True)
    with cf.ThreadPoolExecutor(32) as ex:
        for t, a in ex.map(fetch, sorted(need)): CACHE[t] = a
    def elev(lat, lon):
        x, y = tile_xy(lat, lon); tx, ty = int(x) % 2 ** Z, int(y); a = CACHE.get((tx, ty))
        if a is None: return None
        px = min(255, int((x - int(x)) * 256)); py = min(255, int((y - int(y)) * 256)); return float(a[py, px])
    out = {}; miss = 0; n = 2 ** Z
    for icao, (lat, lon) in apts.items():
        e0 = elev(lat, lon)
        if e0 is None: miss += 1; continue
        dlon = dlat / max(0.2, math.cos(math.radians(lat)))
        x0, y0 = tile_xy(min(84, lat + dlat), lon - dlon); x1, y1 = tile_xy(max(-84, lat - dlat), lon + dlon)
        best = [(-1e9, 0.0)] * 8
        for ty in range(int(y0), int(y1) + 1):
            for txr in range(int(math.floor(x0)), int(math.floor(x1)) + 1):
                a = CACHE.get((txr % n, ty))
                if a is None: raise SystemExit(f"tile {txr % n},{ty} missing for {icao}: no partial terrain is published")
                px = (txr + (np.arange(256) + 0.5) / 256); py = (ty + (np.arange(256) + 0.5) / 256)
                lo = px / n * 360 - 180; la = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * py / n))))
                LA, LO = np.meshgrid(la, lo, indexing="ij")
                dy = (LA - lat) * 60; dx = (LO - lon) * 60 * math.cos(math.radians(lat)); d = np.hypot(dx, dy)
                m = (d <= R_NM) & (d >= 0.5)
                if not m.any(): continue
                brg = (np.degrees(np.arctan2(dx, dy)) + 360) % 360; sec = (((brg + 22.5) % 360) // 45).astype(int)
                for k in range(8):
                    mk = m & (sec == k)
                    if mk.any():
                        i = np.argmax(np.where(mk, a, -1e9)); v = a.flat[i]
                        if v > best[k][0]: best[k] = (float(v), float(d.flat[i]))
        out[icao] = [round(e0 * 3.28084), [round(b[0] * 3.28084) if b[0] > -1e8 else None for b in best], [round(b[1], 1) for b in best]]
    json.dump({"src": "AWS Terrain Tiles (terrarium z10, ~150 m grid, every cell within the radius) — public elevation model, not the chart MSA", "radius_nm": R_NM,
               "sectors": ["N", "NE", "E", "SE", "S", "SW", "W", "NW"], "apt": out}, open("terrain_25nm.json", "w"), separators=(",", ":"))
    print("done", len(out), "missing", miss)
if __name__ == "__main__": main()
