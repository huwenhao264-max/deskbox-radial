// Compare against the local machine's own stock icons, not a hardcoded
// "white pixels" heuristic. Ignore the shortcut overlay in the lower left.
function pixels(nativeImage, data) {
  try {
    if (typeof data !== 'string' || !data.startsWith('data:image/png;base64,')) return null;
    const img = nativeImage.createFromDataURL(data);
    if (img.isEmpty()) return null;
    const px = img.resize({ width: 24, height: 24, quality: 'best' }).toBitmap({scaleFactor: 1});
    if (px.length !== 24 * 24 * 4) return null;
    let alpha = 0;
    for (let i = 3; i < px.length; i += 4) alpha += px[i];
    return alpha > 255 * 3 ? px : null;
  } catch { return null; }
}

function matches(a, b) {
  let diff = 0, n = 0, strong = 0;
  for (let y = 0; y < 24; y++) {
    for (let x = 0; x < 24; x++) {
      if (y >= 14 && x < 10) continue;
      const i = (y * 24 + x) * 4;
      if (a[i+3] < 10 && b[i+3] < 10) continue;
      for (let j = 0; j < 4; j++) {
        const d = Math.abs(a[i+j] - b[i+j]);
        diff += d;
        if (d > 72) ++strong;
        ++n;
      }
    }
  }
  return n > 0 && diff / n < 13 && strong / n < 0.05;
}

function makeInspector(nativeImage, stock) {
  const references = stock.map(s => pixels(nativeImage, s)).filter(Boolean);
  return (data, filterGeneric = true) => {
    const px = pixels(nativeImage, data);
    if (!px) return false;
    if (filterGeneric && references.some(ref => matches(px, ref))) return false;
    return true;
  };
}
module.exports = { makeInspector, matches };
