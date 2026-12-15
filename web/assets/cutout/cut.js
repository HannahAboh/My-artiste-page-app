// Makes a cut-out of the person in a photo (transparent background), in the artist's own browser.
// The page lays it over the same photo so ABOUT ME can sit behind their head.
// Uses Google's MediaPipe image segmenter (Apache 2.0, @mediapipe/tasks-vision 1.2.3) and its
// selfie_multiclass_256x256 model, both kept in this folder so nothing loads from other sites.
export async function makeCutout(img, { base = "/assets/cutout/", model = "selfie_multiclass_256x256.tflite" } = {}) {
  const { FilesetResolver, ImageSegmenter } = await import(base + "vision_bundle.mjs");
  const fs = await FilesetResolver.forVisionTasks(base.replace(/\/$/, ""));
  const seg = await ImageSegmenter.createFromOptions(fs, { baseOptions: { modelAssetPath: base + model }, runningMode: "IMAGE", outputConfidenceMasks: true, outputCategoryMask: false });
  const W = img.naturalWidth, H = img.naturalHeight;
  const res = seg.segment(img);
  const bg = res.confidenceMasks[0]; const mw = bg.width, mh = bg.height; const conf = bg.getAsFloat32Array();
  // mask canvas at model size, alpha = person confidence
  const mc = document.createElement("canvas"); mc.width = mw; mc.height = mh;
  const md = mc.getContext("2d").createImageData(mw, mh);
  // keep only the main person: the biggest connected area, plus any area at least a fifth of its size
  const on = new Uint8Array(mw * mh), lab = new Int32Array(mw * mh); for (let i = 0; i < on.length; i++) on[i] = conf[i] < 0.5 ? 1 : 0;
  const sizes = [0]; const stack = [];
  for (let i = 0; i < on.length; i++) if (on[i] && !lab[i]) {
    const id = sizes.length; let n = 0; stack.push(i); lab[i] = id;
    while (stack.length) { const j = stack.pop(); n++; const x = j % mw, y = (j / mw) | 0;
      for (const k of [x > 0 ? j - 1 : -1, x < mw - 1 ? j + 1 : -1, y > 0 ? j - mw : -1, y < mh - 1 ? j + mw : -1]) if (k >= 0 && on[k] && !lab[k]) { lab[k] = id; stack.push(k); } }
    sizes.push(n);
  }
  const big = Math.max(0, ...sizes);
  // grow the kept areas by 2 pixels so soft edges near them survive
  const keep = new Uint8Array(mw * mh); for (let i = 0; i < keep.length; i++) keep[i] = lab[i] && sizes[lab[i]] >= big / 5 ? 1 : 0;
  for (let r = 0; r < 2; r++) { const k2 = keep.slice(); for (let i = 0; i < keep.length; i++) if (!keep[i]) { const x = i % mw; if ((x > 0 && keep[i-1]) || (x < mw-1 && keep[i+1]) || keep[i-mw] || keep[i+mw]) k2[i] = 1; } keep.set(k2); }
  let person = 0;
  for (let i = 0; i < mw * mh; i++) { const a = keep[i] ? 1 - conf[i] : 0; const v = Math.max(0, Math.min(1, (a - 0.35) / 0.3)); md.data[i*4+3] = v * 255; person += v; }
  mc.getContext("2d").putImageData(md, 0, 0);
  // where the face is (the model's "face skin" class, inside the kept person), as shares of the photo's width and
  // height, so the page can frame the photo around the face on every screen shape (Joshua, 15 Dec)
  let face = null;
  const fm = res.confidenceMasks[3];
  if (fm && fm.width === mw) {
    const fc = fm.getAsFloat32Array(); let x0 = mw, y0 = mh, x1 = -1, y1 = -1, n = 0;
    for (let i = 0; i < mw * mh; i++) if (keep[i] && fc[i] > .5) { const x = i % mw, y = (i / mw) | 0; n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (n > mw * mh * .002) face = { x: +(x0 / mw).toFixed(4), y: +(y0 / mh).toFixed(4), w: +((x1 - x0 + 1) / mw).toFixed(4), h: +((y1 - y0 + 1) / mh).toFixed(4) };
  }
  res.close && res.close(); seg.close();
  const out = document.createElement("canvas"); out.width = W; out.height = H;
  const c = out.getContext("2d"); c.imageSmoothingQuality = "high";
  c.drawImage(mc, 0, 0, W, H);          // soft upscaled mask
  c.globalCompositeOperation = "source-in"; c.drawImage(img, 0, 0, W, H);
  return { canvas: out, share: person / (mw * mh), face }; // share = how much of the photo is the person; face = the face box, or null
}
