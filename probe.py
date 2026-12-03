# Probe (4 Dec): where is each sector maximum, what is around it, and do zoom 9 / 11 tiles agree (artefact check).
import json, math, io, sys, urllib.request
import numpy as np
from PIL import Image
from scipy.ndimage import median_filter
def tile(z, x, y):
    b = urllib.request.urlopen(f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png", timeout=30).read()
    a = np.asarray(Image.open(io.BytesIO(b)).convert("RGB")).astype(np.float64); return (a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256) - 32768
def at(z, lat, lon, k=2):
    n = 2 ** z; x = (lon + 180) / 360 * n; y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    a = tile(z, int(x), int(y)); i, j = int((y - int(y)) * 256), int((x - int(x)) * 256)
    return a[max(0, i - k):i + k + 1, max(0, j - k):j + k + 1]
ref = json.load(open("runways_ref.json")); T = json.load(open("terrain_25nm.json")); S = T["sectors"]
for icao in sys.argv[1:]:
    rws = ref[icao]; pts = [p for r in rws for p in (r[2], r[3]) if p]; lat = sum(p[0] for p in pts) / len(pts); lon = sum(p[1] for p in pts) / len(pts)
    e0, hi, ds = T["apt"][icao]
    for k in range(8):
        if hi[k] is None or hi[k] - e0 < 2700: continue
        b = math.radians(k * 45); d = ds[k]; la = lat + d / 60 * math.cos(b); lo = lon + d / 60 * math.sin(b) / math.cos(math.radians(lat))
        print(f"{icao} {S[k]} table {hi[k]} ft at {d} NM ≈ {la:.3f},{lo:.3f}")
        for z in (9, 10, 11, 12):
            try: a = at(z, la, lo, 3) * 3.28084; print(f"   z{z}: max {a.max():.0f} ft, median {np.median(a):.0f} ft, raw 3x3 center {np.round(a[2:5,2:5]).astype(int).tolist()}")
            except Exception as e: print("   z", z, e)
