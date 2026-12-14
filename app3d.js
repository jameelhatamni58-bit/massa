/* MASSA: file loading and the small 3D viewer used by the prototype screens. */
(function () {
  'use strict';
  const E = window.MASSAEngine;
  let rhinoP = null;
  function loadScript(src) { return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('lib')); document.head.appendChild(s); }); }
  function rhino() { if (!rhinoP) rhinoP = loadScript('https://cdn.jsdelivr.net/npm/rhino3dm@8.17.0/rhino3dm.js').then(() => window.rhino3dm()).catch(() => { rhinoP = null; throw new Error('lib'); }); return rhinoP; }

  /* read a model from an ArrayBuffer; resolves {model} or rejects with a code */
  async function load(name, buf) {
    const ext = (name.split('.').pop() || '').toLowerCase();
    const libs = { fflate: window.fflate };
    if (ext === '3dm') libs.rhino = await rhino();
    await new Promise((r) => setTimeout(r, 30));
    return E.parse(name, buf, libs);
  }

  /* ---------- viewer ---------- */
  let V = null; // {renderer, scene, cam, group, key, el, rx, ry, dist}
  function ensure() {
    if (V) return V;
    const THREE = window.THREE, renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(35, 1, 0.01, 1e7);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a949e, 0.95));
    const dl = new THREE.DirectionalLight(0xffffff, 0.55); dl.position.set(1, 2, 1.5); scene.add(dl);
    const group = new THREE.Group(); group.rotation.x = -Math.PI / 2; scene.add(group);
    V = { THREE, renderer, scene, cam, group, key: '', rx: -0.55, ry: 0.75, dist: 1, r: 1, ocam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 1e7), tx: 0, tz: 0, oz: 1, nptr: 0, multi: false };
    const c = renderer.domElement; c.style.touchAction = 'none'; c.style.display = 'block'; c.style.width = '100%'; c.style.height = '100%';
    /* navigation like Rhino: right-drag rotates, Shift + right-drag pans, Ctrl + right-drag zooms, wheel zooms toward the cursor.
       left-drag also rotates (for touchpads); in the Top (plan) view rotation is off and the left button draws.
       touch: one finger rotates (draws in plan), two fingers pan and zoom */
    let st = null, pinch = null; const pts = new Map(); V.tgt = new THREE.Vector3();
    const ndc = (x, y) => { const r = c.getBoundingClientRect(); return new THREE.Vector2((x - r.left) / r.width * 2 - 1, -(y - r.top) / r.height * 2 + 1); };
    const hitAt = (x, y) => { const rc = new THREE.Raycaster(); rc.setFromCamera(ndc(x, y), V.top ? V.ocam : V.cam); const h = new THREE.Vector3();
      if (V.top) return rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), h) ? h : null;
      const hit = rc.intersectObjects(V.group.children.filter((o) => o.isMesh && o.visible), false)[0]; if (hit) return hit.point;
      const n = V.cam.getWorldDirection(new THREE.Vector3()); return rc.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, V.tgt), h) ? h : null; };
    const grabTop = (h0, x, y) => { const h = hitAt(x, y); if (h0 && h) { V.tx += h0.x - h.x; V.tz += h0.z - h.z; } };
    const panBy = (dx, dy) => { if (V.top) return; const h = c.clientHeight || 300, wpp = 2 * V.dist * Math.tan(V.cam.fov * Math.PI / 360) / h;
      const right = new THREE.Vector3().setFromMatrixColumn(V.cam.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(V.cam.matrixWorld, 1);
      V.tgt.addScaledVector(right, -dx * wpp).addScaledVector(up, dy * wpp); };
    const zoomAt = (f, x, y) => {
      if (V.top) { const h0 = hitAt(x, y); V.oz = Math.max(V.r * 0.0005, Math.min(V.r * 20, V.oz * f)); setCam(); grabTop(h0, x, y); drawSoon(); return; }
      const p = x === undefined ? null : hitAt(x, y), nd = Math.max(V.r * 0.002, Math.min(V.r * 12, V.dist * f));
      if (p) V.tgt.lerp(p, 1 - nd / V.dist); V.dist = nd; drawSoon(); };
    V.zoomAt = zoomAt;
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (e) => { pts.set(e.pointerId, [e.clientX, e.clientY]); V.nptr = pts.size; if (pts.size === 1) V.multi = false; c.setPointerCapture(e.pointerId);
      const mode = e.pointerType !== 'mouse' ? (V.top ? null : 'rot') : e.button === 1 || (e.button === 2 && (e.shiftKey || V.top)) ? 'pan' : e.button === 2 && (e.ctrlKey || e.metaKey) ? 'zoom' : V.top ? null : 'rot';
      st = mode ? { mode, x: e.clientX, y: e.clientY, rx: V.rx, ry: V.ry, h: V.top ? hitAt(e.clientX, e.clientY) : null, d: V.dist } : null;
      if (pts.size === 2) { V.multi = true; st = null; const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), dist: V.dist, oz: V.oz, mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2, h: V.top ? hitAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) : null }; } });
    c.addEventListener('pointermove', (e) => { if (!pts.has(e.pointerId)) return; const prev = pts.get(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pinch && pts.size === 2) { const [a, b] = [...pts.values()], dd = Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])), mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
        if (V.top) { V.oz = Math.max(V.r * 0.0005, Math.min(V.r * 20, pinch.oz * pinch.d / dd)); setCam(); grabTop(pinch.h, mx, my); drawSoon(); return; }
        V.dist = Math.max(V.r * 0.002, Math.min(V.r * 12, pinch.dist * pinch.d / dd)); panBy(mx - pinch.mx, my - pinch.my); pinch.mx = mx; pinch.my = my; drawSoon(); return; }
      if (!st) return;
      if (st.mode === 'pan') { if (V.top) grabTop(st.h, e.clientX, e.clientY); else panBy(e.clientX - prev[0], e.clientY - prev[1]); drawSoon(); return; }
      if (st.mode === 'zoom') { V.dist = Math.max(V.r * 0.002, Math.min(V.r * 12, st.d * Math.exp((e.clientY - st.y) * 0.01))); drawSoon(); return; }
      V.ry = st.ry + (e.clientX - st.x) * 0.01; V.rx = Math.max(-1.55, Math.min(0.35, st.rx + (e.clientY - st.y) * 0.01)); drawSoon(); });
    const up = (e) => { pts.delete(e.pointerId); V.nptr = pts.size; if (pts.size < 2) pinch = null; if (!pts.size) st = null; };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e.deltaY > 0 ? 1.15 : 1 / 1.15, e.clientX, e.clientY); }, { passive: false });
    /* zoom buttons, shared by every view */
    const zb = document.createElement('div'); zb.className = 'm3z'; zb.setAttribute('role', 'group'); zb.setAttribute('aria-label', 'תצוגה');
    zb.innerHTML = '<button type="button" data-z="in" aria-label="הגדלה">+</button><button type="button" data-z="out" aria-label="הקטנה">−</button><button type="button" data-z="fit" aria-label="כל המודל" title="כל המודל">⤢</button>';
    zb.addEventListener('click', (e) => { const b = e.target.closest('[data-z]'); if (!b) return; e.stopPropagation(); const z = b.dataset.z; if (z === 'fit') fitView(); else zoomBy(z === 'in' ? 1 / 1.4 : 1.4); });
    V.zb = zb;
    if (!document.getElementById('m3css')) { const st2 = document.createElement('style'); st2.id = 'm3css';
      st2.textContent = '.m3z{position:absolute;top:8px;inset-inline-end:8px;display:flex;flex-direction:column;gap:4px;z-index:2}.m3z button{width:34px;height:34px;border-radius:8px;border:1px solid #c9d1d9;background:#fffffff0;font:600 18px/1 inherit;color:#1B2530;box-shadow:0 1px 3px #0002;cursor:pointer;padding:0}.m3z button:focus-visible{outline:3px solid #7FB0E6}';
      document.head.appendChild(st2); }
    return V;
  }

  /* fit the camera to where most of the model is, so a stray far object does not shrink the view */
  function robustFit(arrays, THREE) { const xs = [], ys = [], zs = []; let total = 0; arrays.forEach((a) => { total += a.length / 3; });
    const step = Math.max(1, Math.floor(total / 60000)); let k = 0;
    arrays.forEach((a) => { for (let i = 0; i < a.length; i += 3) { if ((k++ % step) === 0) { xs.push(a[i]); ys.push(a[i + 1]); zs.push(a[i + 2]); } } });
    if (!xs.length) return null; const q = (arr, f) => { const s = arr.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.floor(f * (s.length - 1))))]; };
    const lo = new THREE.Vector3(q(xs, 0.01), q(ys, 0.01), q(zs, 0.01)), hi = new THREE.Vector3(q(xs, 0.99), q(ys, 0.99), q(zs, 0.99));
    const b = new THREE.Box3(lo, hi); return { c: b.getCenter(new THREE.Vector3()), s: b.getSize(new THREE.Vector3()) }; }
  let raf = 0; function drawSoon() { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; draw(); }); }
  function draw() { if (!V || !V.el) return; const { cam, renderer, scene } = V, w = V.el.clientWidth || 300, h = V.el.clientHeight || 180;
    renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix();
    const d = V.dist; if (V.top) { setCam(); renderer.render(scene, V.ocam); return; } else { cam.up.set(0, 1, 0); const T = V.tgt || new V.THREE.Vector3(); cam.position.set(T.x + Math.sin(V.ry) * Math.cos(V.rx) * d, T.y - Math.sin(V.rx) * d, T.z + Math.cos(V.ry) * Math.cos(V.rx) * d); } cam.near = Math.max(V.r * 1e-4, d * 0.002); cam.far = d * 50 + V.r * 20; cam.updateProjectionMatrix(); cam.lookAt(V.tgt || new V.THREE.Vector3()); renderer.render(scene, cam); }

  /* top view: a parallel (plan) camera, like Rhino's Top viewport */
  function setCam() { if (!V || !V.el) return; const o = V.ocam, w = V.el.clientWidth || 300, h = V.el.clientHeight || 180, a = w / h;
    o.left = -V.oz * a; o.right = V.oz * a; o.top = V.oz; o.bottom = -V.oz; o.near = 0.01; o.far = V.r * 200; o.up.set(0, 0, -1); o.position.set(V.tx, V.r * 50, V.tz + 1e-6); o.lookAt(V.tx, 0, V.tz); o.updateProjectionMatrix(); o.updateMatrixWorld(); }
  function fitTop(rect) { if (!V || !B || !B.ext) return; const w = V.el ? V.el.clientWidth || 300 : 300, h = V.el ? V.el.clientHeight || 180 : 180;
    const e = rect ? { cx: (rect[0] + rect[2]) / 2 - B.c.x, cz: -((rect[1] + rect[3]) / 2 - B.c.y), w: rect[2] - rect[0], d: rect[3] - rect[1] } : B.ext;
    V.tx = e.cx; V.tz = e.cz; V.oz = Math.max(e.d / 2, e.w / 2 / (w / h)) * 1.12 || 1; draw(); }
  function zoomBy(f) { if (!V || !V.el || !V.zoomAt) return; if (V.top) { const r = V.renderer.domElement.getBoundingClientRect(); V.zoomAt(f, r.left + r.width / 2, r.top + r.height / 2); } else V.zoomAt(f); }
  function fitView() { if (!V) return; if (V.top) { fitTop(V.fitRect); return; } V.tgt.set(0, 0, 0); V.dist = V.r * 2.1; V.rx = -0.55; V.ry = 0.75; draw(); }
  /* plan colours by height band: ground, low, middle, high, highest. clear steps read like a figure-ground plan */
  const PLAN = [[0.965, 0.968, 0.972], [0.78, 0.81, 0.85], [0.55, 0.6, 0.66], [0.33, 0.38, 0.45], [0.15, 0.19, 0.24]];
  /* highlight of picked details (model units), drawn over the model in blue */
  function setHL(tris) { const v = V; if (!v) return; const THREE = v.THREE; if (v.hl) { v.group.remove(v.hl); v.hl.geometry.dispose(); v.hl.material.dispose(); v.hl = null; }
    if (tris && tris.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(tris, 3)); const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x1E62C0, side: THREE.DoubleSide, transparent: true, opacity: 0.85, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, depthTest: true }));
      if (v.offC) m.position.set(-v.offC.x, -v.offC.y, -v.offC.z); v.hl = m; v.group.add(m); } draw(); }
  const SHADES = [0xd9dee3, 0xbfc7cf, 0xe8e2d6, 0xc9d3c4, 0xd6cfe0, 0xcfd9de];
  /* mount the viewer into el; layers: model.layers; sel: indices; ov: {seg: Float32Array mm, pts: [[x,y,z]] mm, f: units->mm} */
  function mount(el, model, sel, ov) {
    if (!el || !window.THREE) return; const v = ensure(), THREE = v.THREE;
    const key = model.layers.length + '|' + (model.cropK || '') + '|' + sel.join(',') + '|' + (ov ? (ov.key || '') + ov.f + ':' + (ov.seg ? ov.seg.length : 0) + ':' + (ov.pts ? ov.pts.length : 0) : '-');
    if (key !== v.key) {
      v.key = key; if (B && B.rectObj) v.scene.remove(B.rectObj); if (B && B.polyObj) v.scene.remove(B.polyObj); B = null; v.top = false; while (v.group.children.length) { const o = v.group.children.pop(); o.geometry && o.geometry.dispose(); o.material && o.material.dispose(); }
      const box = new THREE.Box3();
      sel.forEach((i, n) => { const l = model.layers[i]; if (!l) return; const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(l.tris, 3)); g.computeVertexNormals(); g.computeBoundingBox(); box.union(g.boundingBox);
        const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: SHADES[n % SHADES.length], side: THREE.DoubleSide, flatShading: true })); m.userData.layer = i; v.group.add(m);
        const eg = new THREE.EdgesGeometry(g, 30); if (eg.attributes.position.count < 400000) v.group.add(new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x1b2530, transparent: true, opacity: 0.35 }))); else eg.dispose(); });
      if (ov && ov.f) { const k = 1 / ov.f;
        if (ov.seg && ov.seg.length) { const a = new Float32Array(ov.seg.length); for (let i = 0; i < a.length; i++) a[i] = ov.seg[i] * k; const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(a, 3)); v.group.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xF26B38, linewidth: 2 }))); }
        if (ov.pts && ov.pts.length) { const a = new Float32Array(ov.pts.length * 3); ov.pts.forEach((p, i) => { a[i * 3] = p[0] * k; a[i * 3 + 1] = p[1] * k; a[i * 3 + 2] = p[2] * k; }); const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(a, 3)); v.group.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0xF26B38, size: 5, sizeAttenuation: false }))); } }
      let bedR = 0; if (ov && ov.f && ov.bed) { const k = 1 / ov.f, w = ov.bed.w * k, cx = ov.bed.cx * k, cy = ov.bed.cy * k, z = ov.bed.z * k, t = w * 0.015;
        const pg = new THREE.BoxGeometry(w, w, t); pg.translate(cx, cy, z - t / 2 - w * 0.002); v.group.add(new THREE.Mesh(pg, new THREE.MeshLambertMaterial({ color: 0x3a3f45 })));
        const h = w / 2, L = [cx - h, cy - h, cx + h, cy - h, cx + h, cy - h, cx + h, cy + h, cx + h, cy + h, cx - h, cy + h, cx - h, cy + h, cx - h, cy - h].flatMap((q, i) => i % 2 ? [q, z - w * 0.001] : [q]);
        const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(L, 3)); v.group.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x9aa3ad })));
        for (let i = 1; i < 8; i++) { const q = cx - h + w * i / 8, q2 = cy - h + w * i / 8, G = new THREE.BufferGeometry(); G.setAttribute('position', new THREE.Float32BufferAttribute([q, cy - h, z - w * 0.001, q, cy + h, z - w * 0.001, cx - h, q2, z - w * 0.001, cx + h, q2, z - w * 0.001], 3)); v.group.add(new THREE.LineSegments(G, new THREE.LineBasicMaterial({ color: 0x4d545c }))); }
        bedR = w * 0.75; }
      if (box.isEmpty()) box.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
      const rf = robustFit(sel.map((i) => model.layers[i] && model.layers[i].tris).filter(Boolean), THREE), c = rf ? rf.c : box.getCenter(new THREE.Vector3()), s = rf ? rf.s : box.getSize(new THREE.Vector3()); v.group.position.set(0, 0, 0); v.group.children.forEach((o) => o.position.set(-c.x, -c.y, -c.z));
      v.r = Math.max(s.x, s.y, s.z, bedR) || 1; v.dist = v.r * 2.1; v.tgt.set(0, 0, 0); v.offC = c.clone(); v.hl = null;
    }
    v.pickCb = (ov && ov.onPick) || null; if (ov && ov.hl !== undefined) setHL(ov.hl);
    if (!v.mPickBound) { v.mPickBound = true; const cv = v.renderer.domElement; let d0 = null;
      cv.addEventListener('pointerdown', (e) => { d0 = [e.clientX, e.clientY]; });
      cv.addEventListener('pointerup', (e) => { if (!v.pickCb || v.top || (B && v.key[0] === 'B') || !d0 || e.button !== 0 || v.multi || Math.hypot(e.clientX - d0[0], e.clientY - d0[1]) > 6) return;
        const r = cv.getBoundingClientRect(), p = new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), rc = new THREE.Raycaster(); rc.setFromCamera(p, v.cam);
        const hit = rc.intersectObjects(v.group.children.filter((o) => o.isMesh && o.userData.layer !== undefined), false)[0]; v.pickCb(hit ? { layer: hit.object.userData.layer, face: hit.faceIndex } : null); }); }
    v.el = el; el.innerHTML = ''; if (getComputedStyle(el).position === 'static') el.style.position = 'relative'; el.appendChild(v.renderer.domElement); if (!el.dataset.noz) el.appendChild(v.zb); draw();
  }

  /* ---------- bodies view: one mesh per body, own colour and texture, tap to pick ---------- */
  const TEXC = {};
  /* surface looks close to what the slicer makes: rough and concrete are Fuzzy Skin (a bumpy surface in the model's own colour),
     stone is PLA Marble (the colour with dark and light flecks). each returns a colour map (or null) and a bump map */
  /* Fuzzy Skin settings per texture, in print millimetres (as in Bambu Studio): th = thickness (how deep), pd = point distance (how far apart) */
  let FZ = { rough: { th: 0.1, pd: 0.2 }, concrete: { th: 0.25, pd: 0.4 } }; const TEXK = [];
  function setFz(o) { if (o) ['rough', 'concrete'].forEach((k) => { if (o[k]) FZ[k] = { th: +o[k].th, pd: +o[k].pd }; }); if (B) applyLook(); }
  /* height field of a Fuzzy Skin wall: the nozzle walks each 0.2 mm layer and jumps in or out by up to th at random points about pd apart */
  const FZF = {};
  function fzField(kind) { const f = FZ[kind], key = kind + '|' + f.th + '|' + f.pd; if (FZF[key]) return FZF[key];
    const n = 512, PX = n / 20, LAY = 100, LH = n / LAY, H = new Float32Array(n * n), amp = Math.min(1, f.th / 0.5); let seed = kind === 'concrete' ? 5 : 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let r = 0; r < LAY; r++) { const xs = [0], hs = [rnd() * 2 - 1]; let x = 0; while (true) { x += f.pd * PX * (0.6 + rnd() * 0.8); if (x >= n - 1) break; xs.push(x); hs.push(rnd() * 2 - 1); } xs.push(n); hs.push(hs[0]);
      let j = 0; for (let px = 0; px < n; px++) { while (xs[j + 1] < px) j++; const t = (px - xs[j]) / (xs[j + 1] - xs[j] || 1), off = hs[j] + (hs[j + 1] - hs[j]) * t;
        for (let y = Math.round(r * LH); y < Math.round((r + 1) * LH); y++) { const ph = (y - r * LH) / LH; H[y * n + px] = off * amp + 0.18 * Math.sin(ph * Math.PI) + (rnd() - 0.5) * 0.06; } } }
    const pores = kind === 'concrete' ? Array.from({ length: 60 }, () => [rnd() * n, rnd() * n, 0.6 + rnd() * 1.1]) : [];
    const keys = Object.keys(FZF); if (keys.length > 10) delete FZF[keys[0]]; return (FZF[key] = { H, pores, n }); }
  /* close-up sample of the wall, drawn flat with light from the top left: what the texture looks like up close */
  function fzSwatch(kind, cv, hex) { if (!FZ[kind] || !cv) return; const F = fzField(kind), H = F.H, n = F.n, g = cv.getContext('2d'), W = cv.width, Hh = cv.height, im = g.createImageData(W, Hh), d = im.data;
    const c = parseInt((hex || '#f5f5f2').slice(1), 16), cr = c >> 16 & 255, cg = c >> 8 & 255, cb = c & 255, sx = 307 / W, sy = 115 / Hh, K = 3.2;
    const at = (x, y) => H[((y % n) + n) % n * n + (((x % n) + n) % n)];
    for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) { const X = Math.floor(x * sx), Y = Math.floor(y * sy), dx = (at(X + 1, Y) - at(X - 1, Y)) * K, dy = (at(X, Y + 1) - at(X, Y - 1)) * K;
      const L = Math.hypot(dx, dy, 1), sh = Math.max(0.35, Math.min(1.15, 0.72 + 0.5 * ((-dx * -0.5 + -dy * -0.6 + 0.62) / L - 0.62))), i = (y * W + x) * 4; d[i] = cr * sh; d[i + 1] = cg * sh; d[i + 2] = cb * sh; d[i + 3] = 255; }
    g.putImageData(im, 0, 0); g.fillStyle = 'rgba(40,40,40,.55)'; F.pores.forEach((q) => { const x = q[0] / sx, y = q[1] / sy; if (x < W && y < Hh) { g.beginPath(); g.arc(x, y, q[2] / sx * 1.2, 0, 7); g.fill(); } }); }
  /* one texture tile = 20 mm of the printed model (opts.cell gives the tile size in model units), so layer lines and bumps keep their real size */
  function texCanvas(kind) {
    const f = FZ[kind], key = kind + (f ? '|' + f.th + '|' + f.pd : ''); if (TEXC[key]) return TEXC[key]; const THREE = window.THREE, n = 512, PX = n / 20;
    const mk = (draw) => { const c = document.createElement('canvas'); c.width = c.height = n; const g = c.getContext('2d'); draw(g); const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; return t; };
    let seed = kind === 'stone' ? 11 : kind === 'concrete' ? 5 : 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const noise = (g, cells, lo, hi, sz) => { g.fillStyle = '#808080'; g.fillRect(0, 0, n, n); for (let i = 0; i < cells; i++) { const v = lo + rnd() * (hi - lo) | 0, w = sz[0] + rnd() * (sz[1] - sz[0]); g.fillStyle = `rgb(${v},${v},${v})`; g.beginPath(); g.arc(rnd() * n, rnd() * n, w, 0, 7); g.fill(); } };
    let out;
    if (f) {
      const F = fzField(kind), H = F.H, pores = F.pores;
      out = {
        map: mk((g) => { const im = g.createImageData(n, n), d = im.data; for (let i = 0; i < n * n; i++) { const v = Math.max(0, Math.min(255, 245 + H[i] * 6)); d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255; } g.putImageData(im, 0, 0);
          if (kind === 'concrete') { for (let i = 0; i < 60; i++) { const v = 236 + rnd() * 16 | 0; g.fillStyle = `rgba(${v},${v},${v},.16)`; g.beginPath(); g.arc(rnd() * n, rnd() * n, 18 + rnd() * 60, 0, 7); g.fill(); }
            pores.forEach((q) => { g.fillStyle = 'rgba(80,80,80,.6)'; g.beginPath(); g.arc(q[0], q[1], q[2], 0, 7); g.fill(); }); } }),
        bump: mk((g) => { const im = g.createImageData(n, n), d = im.data; for (let i = 0; i < n * n; i++) { const v = Math.max(0, Math.min(255, 128 + H[i] * 16)); d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255; } g.putImageData(im, 0, 0);
          pores.forEach((q) => { g.fillStyle = '#202020'; g.beginPath(); g.arc(q[0], q[1], q[2], 0, 7); g.fill(); }); }), bs: 0.3, walls: true };
    }
    else out = {
      map: mk((g) => { g.fillStyle = '#ffffff'; g.fillRect(0, 0, n, n); g.fillStyle = '#ececec'; for (let i = 0; i < 40; i++) { g.globalAlpha = 0.25; g.beginPath(); g.arc(rnd() * n, rnd() * n, 20 + rnd() * 50, 0, 7); g.fill(); } g.globalAlpha = 1; for (let i = 0; i < 2200; i++) { const r = rnd(), v = r < 0.6 ? 15 + rnd() * 50 | 0 : r < 0.88 ? 110 + rnd() * 60 | 0 : 250; g.fillStyle = `rgba(${v},${v},${v},${0.7 + rnd() * 0.3})`; g.beginPath(); g.ellipse(rnd() * n, rnd() * n, 1.2 + rnd() * 3.6, 0.8 + rnd() * 2.4, rnd() * 3, 0, 7); g.fill(); } }),
      bump: mk((g) => noise(g, 9000, 95, 165, [1, 3])), bs: 0.6 };
    TEXC[key] = out; TEXK.push(key); if (TEXK.length > 10) { const old = TEXK.shift(), o = TEXC[old]; if (o) { o.map && o.map.dispose(); o.bump && o.bump.dispose(); } delete TEXC[old]; }
    return out;
  }
  /* 1 on walls, 0 on roofs and floors (per triangle). used to keep roofs smoother than walls for concrete */
  function wallAttr(tris) { const n = tris.length / 3, w = new Float32Array(n);
    for (let f = 0; f < n; f += 3) { const i = f * 3, ux = tris[i + 3] - tris[i], uy = tris[i + 4] - tris[i + 1], uz = tris[i + 5] - tris[i + 2], vx = tris[i + 6] - tris[i], vy = tris[i + 7] - tris[i + 1], vz = tris[i + 8] - tris[i + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, L = Math.hypot(nx, ny, nz) || 1, k = Math.abs(nz) / L < 0.7 ? 1 : 0; w[f] = w[f + 1] = w[f + 2] = k; }
    return w; }
  function wallMat(THREE) { const WK = { value: 0 }, m = new THREE.MeshPhongMaterial({ side: THREE.DoubleSide, flatShading: true, shininess: 4, specular: 0x101010 }); m.userData.WK = WK;
    m.onBeforeCompile = (sh) => { sh.uniforms.wallK = WK;
      sh.vertexShader = 'attribute float wall;\nvarying float vWall;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvWall = wall;');
      sh.fragmentShader = 'uniform float wallK;\nvarying float vWall;\n' + sh.fragmentShader.replace(/bumpScale \*/g, '(bumpScale * mix(1.0, mix(0.08, 1.0, vWall), wallK)) *')
        .replace('#include <map_fragment>', '#include <map_fragment>\n diffuseColor.rgb = mix(diffuseColor.rgb, diffuse, (1.0 - vWall) * 0.85 * wallK);'); };
    return m; }
  /* box-projected uvs, so a texture keeps the same size on every face */
  function boxUV(tris, cell) { const n = tris.length / 3, uv = new Float32Array(n * 2);
    for (let f = 0; f < n; f += 3) { const i = f * 3, ux = tris[i + 3] - tris[i], uy = tris[i + 4] - tris[i + 1], uz = tris[i + 5] - tris[i + 2], vx = tris[i + 6] - tris[i], vy = tris[i + 7] - tris[i + 1], vz = tris[i + 8] - tris[i + 2];
      const nx = Math.abs(uy * vz - uz * vy), ny = Math.abs(uz * vx - ux * vz), nz = Math.abs(ux * vy - uy * vx), ax = nx >= ny && nx >= nz ? 0 : ny >= nz ? 1 : 2;
      for (let k = 0; k < 3; k++) { const x = tris[i + k * 3], y = tris[i + k * 3 + 1], z = tris[i + k * 3 + 2]; const a = ax === 0 ? [y, z] : ax === 1 ? [x, z] : [x, y]; uv[(f + k) * 2] = a[0] / cell; uv[(f + k) * 2 + 1] = a[1] / cell; } }
    return uv; }

  function showRect() { const v = V, THREE = v.THREE; if (B.rectObj) { v.scene.remove(B.rectObj); B.rectObj.traverse((o) => { o.geometry && o.geometry.dispose(); }); B.rectObj = null; }
    if (!B.rect) return; const [x0, y0, x1, y1] = B.rect, h = (B.zTop || 0) + 0.002 * v.r, P = (x, y) => new THREE.Vector3(x - B.c.x, h, -(y - B.c.y));
    const g = new THREE.Group(), pts = [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1), P(x0, y0)];
    g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color: 0xD35400, dashSize: v.r * 0.03, gapSize: v.r * 0.02 })));
    g.children[0].computeLineDistances();
    const fg = new THREE.BufferGeometry().setFromPoints([pts[0], pts[1], pts[2], pts[0], pts[2], pts[3]]); g.add(new THREE.Mesh(fg, new THREE.MeshBasicMaterial({ color: 0xD35400, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthTest: false })));
    v.scene.add(g); B.rectObj = g; }

  /* polygon (line-by-line) boundary: points in model units, snapped to model corners */
  function snapPts() { if (B.snap) return B.snap; const out = [], seen = new Set(); let n = 0;
    for (const m of B.meshes) { const a = m.g.attributes.position.array; for (let i = 0; i < a.length; i += 3) { const k = Math.round(a[i] * 1000) + ',' + Math.round(a[i + 1] * 1000); if (seen.has(k)) continue; seen.add(k); out.push([a[i], a[i + 1]]); if (++n > 40000) break; } }
    B.snap = out; return out; }
  function snapTo(m, prev) { const tol = (V.r || 1) * 0.02; let best = null, bd = tol;
    for (const p of snapPts()) { const d = Math.hypot(p[0] - m[0], p[1] - m[1]); if (d < bd) { bd = d; best = p; } }
    if (best) return { p: best.slice(), kind: 'corner' };
    if (prev) { const dx = m[0] - prev[0], dy = m[1] - prev[1], ang = Math.atan2(dy, dx), step = Math.PI / 4, q = Math.round(ang / step) * step;
      if (Math.abs(ang - q) < 0.06) { const L = Math.hypot(dx, dy); return { p: [prev[0] + Math.cos(q) * L, prev[1] + Math.sin(q) * L], kind: 'angle' }; } }
    return { p: m, kind: 'free' }; }
  function showPoly(cursor) { const v = V, THREE = v.THREE; if (B.polyObj) { v.scene.remove(B.polyObj); B.polyObj.traverse((o) => { o.geometry && o.geometry.dispose(); }); B.polyObj = null; }
    const sh = B.shape; if (!sh || !sh.pts || (!sh.pts.length && !cursor)) { draw(); return; }
    const h = (B.zTop || 0) + 0.003 * v.r, P = (q) => new THREE.Vector3(q[0] - B.c.x, h, -(q[1] - B.c.y)), g = new THREE.Group();
    const pts = sh.pts.map(P); if (!sh.closed && cursor && sh.pts.length) pts.push(P(cursor.p));
    if (pts.length > 1) { const lp = sh.closed ? pts.concat([pts[0]]) : pts; g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(lp), new THREE.LineBasicMaterial({ color: 0xD35400, depthTest: false }))); }
    if (sh.closed && sh.pts.length >= 3) { const v2 = sh.pts.map((q) => new THREE.Vector2(q[0], q[1])), tri = THREE.ShapeUtils.triangulateShape(v2, []), pos = [];
      tri.forEach((t) => t.forEach((i) => { const w = P(sh.pts[i]); pos.push(w.x, w.y, w.z); })); const fg = new THREE.BufferGeometry(); fg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.add(new THREE.Mesh(fg, new THREE.MeshBasicMaterial({ color: 0xD35400, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthTest: false }))); }
    const dots = sh.pts.map(P); if (cursor && !sh.closed) dots.push(P(cursor.p));
    const dg = new THREE.BufferGeometry().setFromPoints(dots); g.add(new THREE.Points(dg, new THREE.PointsMaterial({ color: 0xD35400, size: 8, sizeAttenuation: false, depthTest: false })));
    if (cursor && cursor.kind === 'corner' && !sh.closed) { const rg = new THREE.BufferGeometry().setFromPoints([P(cursor.p)]); g.add(new THREE.Points(rg, new THREE.PointsMaterial({ color: 0x1E62C0, size: 16, sizeAttenuation: false, depthTest: false, transparent: true, opacity: 0.6 }))); }
    g.renderOrder = 10; v.scene.add(g); B.polyObj = g; draw(); }
  const rectEq = (a, b) => (!a && !b) || (a && b && a.every((x, i) => x === b[i]));
  let B = null; // {key, meshes:[{id, mesh, edges}], onPick}
  function mountBodies(el, bodies, look, sel, onPick, key, opts) {
    opts = opts || {};
    if (!el || !window.THREE) return; const v = ensure(), THREE = v.THREE, selSet = new Set(sel);
    if (!B || B.key !== key || v.key !== 'B' + key) {
      if (B && B.rectObj) v.scene.remove(B.rectObj); if (B && B.polyObj) v.scene.remove(B.polyObj);
      v.key = 'B' + key; while (v.group.children.length) { const o = v.group.children.pop(); o.geometry && o.geometry.dispose(); o.material && o.material.dispose(); }
      const box = new THREE.Box3(); B = { key, meshes: [], onPick, hover: null };
      bodies.forEach((b) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(b.tris, 3)); g.computeVertexNormals(); g.computeBoundingBox(); box.union(g.boundingBox); B.meshes.push({ id: b.id, g }); });
      const s0 = box.getSize(new THREE.Vector3()), cell = opts.cell || Math.max(s0.x, s0.y, s0.z) / 10 || 1;
      B.plan = !!opts.plan; let zl = 0, zh = 1;
      if (B.plan) { const zs = []; let tot = 0; B.meshes.forEach((m) => { tot += m.g.attributes.position.count; }); const st = Math.max(1, Math.floor(tot / 50000));
        B.meshes.forEach((m) => { const a = m.g.attributes.position.array; for (let i = 2; i < a.length; i += 3 * st) zs.push(a[i]); }); zs.sort((x, y) => x - y);
        zl = zs[Math.floor(zs.length * 0.03)] || 0; zh = zs[Math.floor(zs.length * 0.97)] || 1; if (zh - zl < 1e-9) zh = zl + 1; }
      B.meshes.forEach((m) => { m.g.setAttribute('uv', new THREE.BufferAttribute(boxUV(m.g.attributes.position.array, cell), 2)); m.g.setAttribute('wall', new THREE.BufferAttribute(wallAttr(m.g.attributes.position.array), 1));
        if (B.plan) { const a = m.g.attributes.position.array, col = new Float32Array(a.length); for (let i = 0; i < a.length; i += 9) { const z = Math.max(a[i + 2], a[i + 5], a[i + 8]), t = Math.max(0, Math.min(1, (z - zl) / (zh - zl))), band = t < 0.06 ? 0 : t < 0.22 ? 1 : t < 0.45 ? 2 : t < 0.7 ? 3 : 4, C = PLAN[band];
            for (let j = 0; j < 9; j += 3) { col[i + j] = C[0]; col[i + j + 1] = C[1]; col[i + j + 2] = C[2]; } } m.g.setAttribute('color', new THREE.BufferAttribute(col, 3)); }
        m.mesh = new THREE.Mesh(m.g, B.plan ? new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }) : wallMat(THREE)); m.mesh.userData.id = m.id; v.group.add(m.mesh);
        if (!opts.noEdges) { const eg = new THREE.EdgesGeometry(m.g, 30); m.edges = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x1b2530, transparent: true, opacity: 0.35 })); v.group.add(m.edges); } });
      const rf = opts.fitAll ? null : robustFit(bodies.map((b) => b.tris), THREE), c = rf ? rf.c : box.getCenter(new THREE.Vector3()); if (rf) s0.copy(rf.s); v.group.children.forEach((o) => o.position.set(-c.x, -c.y, -c.z)); v.r = Math.max(s0.x, s0.y, s0.z) || 1; v.dist = v.r * 2.1; v.tgt.set(0, 0, 0); B.c = c; B.zTop = box.max.z - c.z;
      const bc = box.getCenter(new THREE.Vector3()), bs = box.getSize(new THREE.Vector3()); B.ext = rf ? { cx: 0, cz: 0, w: rf.s.x, d: rf.s.y } : { cx: bc.x - c.x, cz: -(bc.y - c.y), w: bs.x, d: bs.y }; B.fitPending = true;
      if (!v.pickBound) { v.pickBound = true; const cv = v.renderer.domElement; let d0 = null;
        const toModel = (e) => { const r = cv.getBoundingClientRect(), p = new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), rc = new THREE.Raycaster(); rc.setFromCamera(p, v.top ? v.ocam : v.cam);
          const pl = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit = new THREE.Vector3(); if (!rc.ray.intersectPlane(pl, hit)) return null; return [hit.x + B.c.x, -hit.z + B.c.y]; };
        let rs = null;
        cv.addEventListener('pointermove', (e) => { if (e.pointerType !== 'mouse' || v.top || !B || v.key[0] !== 'B' || e.buttons) return; const r = cv.getBoundingClientRect(), p = new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), rc = new THREE.Raycaster(); rc.setFromCamera(p, v.cam);
          const hit = rc.intersectObjects(B.meshes.map((m) => m.mesh).filter((o) => o.visible), false)[0], id = hit ? hit.object.userData.id : null; if (id !== B.hover || id !== null) hoverBody(id, e.clientX - r.left, e.clientY - r.top); });
        cv.addEventListener('pointerleave', () => { if (B && B.hover !== null) hoverBody(null); });
        cv.addEventListener('pointerdown', (e) => { d0 = [e.clientX, e.clientY, Date.now()]; if (v.top && v.nptr > 1) { if (rs) { rs = null; B.rect = B.rect0 || null; showRect(); draw(); } return; } if (v.top && B && B.onRect && B.mode === 'rect' && e.button === 0) { const m = toModel(e); if (m) { rs = m; B.rect0 = B.rect ? B.rect.slice() : null; } } });
        cv.addEventListener('pointermove', (e) => { if (v.top && B && B.mode === 'poly' && e.pointerType === 'mouse' && B.shape && !B.shape.closed) { const m = toModel(e); if (m) showPoly(snapTo(m, B.shape.pts[B.shape.pts.length - 1])); return; } if (!rs || !v.top || v.nptr > 1) return; const m = toModel(e); if (!m) return; B.rect = [Math.min(rs[0], m[0]), Math.min(rs[1], m[1]), Math.max(rs[0], m[0]), Math.max(rs[1], m[1])]; showRect(); draw(); });
        cv.addEventListener('pointerup', (e) => { if (v.top && v.multi) { rs = null; return; } if (v.top && B && B.mode === 'poly' && B.onShape && d0 && e.button === 0 && Math.hypot(e.clientX - d0[0], e.clientY - d0[1]) < 8) { const sh = B.shape || { pts: [], closed: false }; if (sh.closed) return; const m = toModel(e); if (!m) return;
            const c = snapTo(m, sh.pts[sh.pts.length - 1]); const f = sh.pts[0];
            if (sh.pts.length >= 3 && Math.hypot(c.p[0] - f[0], c.p[1] - f[1]) < (V.r || 1) * 0.025) B.onShape({ pts: sh.pts.slice(), closed: true }); else B.onShape({ pts: sh.pts.concat([c.p]), closed: false }); return; }
          if (rs && v.top && B && B.onRect && B.rect) { const r = B.rect; rs = null; if (r[2] - r[0] > 0 && r[3] - r[1] > 0) B.onRect(r); } rs = null; });
        cv.addEventListener('pointerup', (e) => { if (v.top || !d0 || !B || !B.onPick || v.key[0] !== 'B' || e.button !== 0 || v.multi) return; const moved = Math.hypot(e.clientX - d0[0], e.clientY - d0[1]); d0 = null; if (moved > 6) return;
          const r = cv.getBoundingClientRect(), p = new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), rc = new THREE.Raycaster(); rc.setFromCamera(p, v.cam);
          const hit = rc.intersectObjects(B.meshes.map((m) => m.mesh).filter((o) => o.visible), false)[0]; B.onPick(hit ? hit.object.userData.id : null); }); }
    }
    B.onPick = onPick; B.onRect = opts.onRect || null; B.onShape = opts.onShape || null; B.mode = opts.mode || 'rect'; v.top = !!opts.top; if (!rectEq(B.rect, opts.rect)) { B.rect = opts.rect ? opts.rect.slice() : null; } B.shape = opts.shape || null; if (B.mode === 'poly') { B.rect = null; } showRect(); showPoly();
    B.look = look; B.sel = selSet; B.strong = !!opts.strong; B.outline = !!opts.outline; B.names = opts.names || {}; B.base = B.base || {};
    B.meshes.forEach((m) => { if (B.base[m.id] === undefined) B.base[m.id] = m.mesh.position.z; });
    v.el = el; el.innerHTML = ''; if (getComputedStyle(el).position === 'static') el.style.position = 'relative'; el.appendChild(v.renderer.domElement); if (!el.dataset.noz) el.appendChild(v.zb); V.fitRect = opts.fit || null;
    B.tag = document.createElement('div'); B.tag.className = 'btag'; B.tag.style.display = 'none'; el.appendChild(B.tag);
    if (v.top && B.fitPending) { B.fitPending = false; fitTop(opts.fit); }
    applyLook(); if (B.hover !== null && B.hover !== undefined) hoverBody(B.hover);
  }
  /* colours, selection and hover for the bodies view */
  function applyLook() { if (!B) return; const lift = (V.r || 1) * 0.02;
    B.meshes.forEach((m) => { const L = B.look[m.id] || {}, mat = m.mesh.material, on = B.sel.has(m.id), hv = B.hover === m.id;
      if (B.plan) { mat.color.set('#ffffff'); return; } mat.color.set(L.hex || '#f5f5f2'); const tx = L.tex && L.tex !== 'smooth' ? texCanvas(L.tex) : null, mp = tx ? tx.map : null, bp = tx ? tx.bump : null; if (mat.map !== mp || mat.bumpMap !== bp) { mat.map = mp; mat.bumpMap = bp; mat.bumpScale = tx ? tx.bs * 2.5 : 1; mat.needsUpdate = true; } if (mat.userData.WK) mat.userData.WK.value = tx && tx.walls ? 1 : 0;
      if (B.outline) { const allSel = B.sel.size >= B.meshes.length, blue = hv || (on && !allSel); mat.emissive.set(hv ? 0x0d2a52 : 0x000000); if (m.edges) { m.edges.material.color.set(blue ? 0x1E62C0 : 0x1b2530); m.edges.material.opacity = hv ? 0.9 : blue ? 0.7 : allSel ? 0.3 : B.sel.size ? 0.14 : 0.3; } }
      else { mat.emissive.set(hv ? 0x1d4f91 : on ? (B.strong ? 0x7a3000 : 0x2e1200) : 0x000000);
      if (m.edges) { m.edges.material.color.set(hv ? 0x1E62C0 : on ? 0xD35400 : 0x1b2530); m.edges.material.opacity = hv || on ? 1 : 0.35; } }
      m.mesh.visible = !L.hide; if (m.edges) m.edges.visible = !L.hide;
      const z = (B.base[m.id] || 0) + (hv ? lift : 0); m.mesh.position.z = z; if (m.edges) m.edges.position.z = z; });
    draw(); }
  function hoverBody(id, px, py) { if (!B) return; B.hover = id === undefined ? null : id; applyLook();
    if (!B.tag) return; if (B.hover === null || !B.names[B.hover]) { B.tag.style.display = 'none'; return; }
    B.tag.textContent = B.names[B.hover]; B.tag.style.display = 'block';
    if (px === undefined) { B.tag.style.left = '50%'; B.tag.style.top = '8px'; B.tag.style.transform = 'translateX(-50%)'; }
    else { B.tag.style.transform = 'translate(-50%,-130%)'; B.tag.style.left = px + 'px'; B.tag.style.top = py + 'px'; } }
  window.addEventListener('resize', draw);
  window.M3 = { load, mount, mountBodies, hoverBody, fitTop, zoomBy, setFz, fzSwatch };
})();
