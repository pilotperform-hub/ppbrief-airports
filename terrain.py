# TR1 (Samy 3 Dec 22:50, approved): terrain around each airport of runways_ref.json, from the public AWS Terrain Tiles
# (terrarium PNG, zoom 9, ~300 m grid; SRTM/GMTED sources). For each airport: elevation at the runway mid-point and, in 8 sectors
# (N, NE, E, SE, S, SW, W, NW), the highest terrain within 25 NM and its distance. Not an operational source (not the chart MSA).
import json, math, io, sys, urllib.request, concurrent.futures as cf
import numpy as np
from PIL import Image
Z = 9; R_NM = 25.0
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
        for a in (lat - dlat, lat + dlat):
            for o in (lon - dlon, lon + dlon):
                x, y = tile_xy(max(-84, min(84, a)), o); need.add((int(x) % 2 ** Z, int(y)))
        x, y = tile_xy(lat, lon); need.add((int(x) % 2 ** Z, int(y)))
    print("airports", len(apts), "tiles", len(need), flush=True)
    with cf.ThreadPoolExecutor(32) as ex:
        for t, a in ex.map(fetch, sorted(need)): CACHE[t] = a
    def elev(lat, lon):
        x, y = tile_xy(lat, lon); tx, ty = int(x) % 2 ** Z, int(y); a = CACHE.get((tx, ty))
        if a is None: return None
        px = min(255, int((x - int(x)) * 256)); py = min(255, int((y - int(y)) * 256)); return float(a[py, px])
    out = {}; miss = 0
    for icao, (lat, lon) in apts.items():
        e0 = elev(lat, lon)
        if e0 is None: miss += 1; continue
        best = [(-1e9, 0.0)] * 8
        for d in np.arange(1.0, R_NM + 0.01, 0.5):
            for brg in range(0, 360, 3):
                la = lat + d / 60 * math.cos(math.radians(brg)); lo = lon + d / 60 * math.sin(math.radians(brg)) / max(0.05, math.cos(math.radians(lat)))
                e = elev(la, lo)
                if e is None: continue
                s = int(((brg + 22.5) % 360) // 45)
                if e > best[s][0]: best[s] = (e, d)
        out[icao] = [round(e0 * 3.28084), [round(b[0] * 3.28084) if b[0] > -1e8 else None for b in best], [round(b[1], 1) for b in best]]
    json.dump({"src": "AWS Terrain Tiles (terrarium z9, ~300 m grid) — public elevation model, not the chart MSA", "radius_nm": R_NM,
               "sectors": ["N", "NE", "E", "SE", "S", "SW", "W", "NW"], "apt": out}, open("terrain_25nm.json", "w"), separators=(",", ":"))
    print("done", len(out), "missing", miss)
if __name__ == "__main__": main()
