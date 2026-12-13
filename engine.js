/* MASSA file engine: reads STL, OBJ, 3MF and 3DM files and analyses them for 3D printing.
   Works in the browser (window.MASSAEngine) and in node (module.exports) for tests. */
(function (root) {
  'use strict';
  const BED = 256, BED_USE = 240;               // printer bed in mm, usable span per part
  const DENS = { PLA: 1.24, PETG: 1.27 };       // g per cm3
  const FILL = 0.35;                            // walls + infill share of the solid volume
  const GPH = 15;                               // grams printed per hour
  const MIN_WALL = 1;                           // mm, thinnest printable wall
  const UNIT_MM = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

  /* ---------- helpers ---------- */
  function td(u8) { return new TextDecoder('utf-8').decode(u8); }
  function extOf(name) { const i = name.lastIndexOf('.'); return i < 0 ? '' : name.slice(i + 1).toLowerCase(); }
  function pushTri(arr, a, b, c) { arr.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); }
  function layer(name, tris, extra) { return Object.assign({ name, visible: true, objects: 1, tris: tris instanceof Float32Array ? tris : new Float32Array(tris) }, extra || {}); }

  /* ---------- STL ---------- */
  function parseSTL(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf);
    if (buf.byteLength >= 84) {
      const n = dv.getUint32(80, true);
      if (84 + n * 50 === buf.byteLength) {
        const t = new Float32Array(n * 9);
        for (let i = 0; i < n; i++) { const o = 84 + i * 50 + 12; for (let k = 0; k < 9; k++) t[i * 9 + k] = dv.getFloat32(o + k * 4, true); }
        return { layers: [layer('המודל', t)], units: null };
      }
    }
    const txt = td(u8), re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g, t = [];
    let m; while ((m = re.exec(txt))) t.push(+m[1], +m[2], +m[3]);
    if (!t.length || t.length % 9) throw new Error('bad');
    return { layers: [layer('המודל', t)], units: null };
  }

  /* ---------- OBJ ---------- */
  function parseOBJ(buf) {
    const lines = td(new Uint8Array(buf)).split(/\r?\n/), v = [], groups = new Map();
    let cur = 'המודל', curArr = [];
    groups.set(cur, curArr);
    const idx = (s) => { const i = parseInt(s.split('/')[0], 10); return i < 0 ? v.length + i : i - 1; };
    for (const raw of lines) {
      const l = raw.trim(); if (!l || l[0] === '#') continue;
      const p = l.split(/\s+/);
      if (p[0] === 'v') v.push([+p[1], +p[2], +p[3]]);
      else if (p[0] === 'o' || p[0] === 'g') { const nm = p.slice(1).join(' ') || 'ללא שם'; cur = nm; if (!groups.has(nm)) groups.set(nm, []); curArr = groups.get(nm); }
      else if (p[0] === 'f' && p.length >= 4) { const f = p.slice(1).map(idx); for (let k = 1; k < f.length - 1; k++) { const a = v[f[0]], b = v[f[k]], c = v[f[k + 1]]; if (a && b && c) pushTri(curArr, a, b, c); } }
    }
    const layers = [...groups].filter(([, a]) => a.length).map(([n, a]) => layer(n, a));
    if (!layers.length) throw new Error('bad');
    return { layers, units: null };
  }

  /* ---------- 3MF ---------- */
  function attrs(s) { const o = {}; s.replace(/([\w:]+)\s*=\s*"([^"]*)"/g, (_, k, v) => { o[k] = v; }); return o; }
  function mat(str) { if (!str) return null; const n = str.trim().split(/\s+/).map(Number); return n.length === 12 ? n : null; }
  function apply(m, p) { return m ? [p[0] * m[0] + p[1] * m[3] + p[2] * m[6] + m[9], p[0] * m[1] + p[1] * m[4] + p[2] * m[7] + m[10], p[0] * m[2] + p[1] * m[5] + p[2] * m[8] + m[11]] : p; }
  function mul(a, b) { if (!a) return b; if (!b) return a; const r = new Array(12);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
    for (let j = 0; j < 3; j++) r[9 + j] = a[9] * b[j] + a[10] * b[3 + j] + a[11] * b[6 + j] + b[9 + j]; return r; }
  function parse3MF(buf, fflate) {
    const files = fflate.unzipSync(new Uint8Array(buf));
    const keys = Object.keys(files).filter((k) => /\.model$/i.test(k));
    if (!keys.length) throw new Error('bad');
    const main = keys.find((k) => /^\/?3D\/3dmodel\.model$/i.test(k)) || keys[0];
    const unitMap = { micron: 'um', millimeter: 'mm', centimeter: 'cm', meter: 'm', inch: 'in', foot: 'ft' };
    const objs = new Map(), norm = (p) => p.replace(/^\//, '').toLowerCase();
    let mainXml = '', unit = 'millimeter';
    for (const k of keys) {
      const xml = td(files[k]); if (k === main) { mainXml = xml; const u = /<model[^>]*\bunit="([^"]+)"/.exec(xml); if (u) unit = u[1]; }
      const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g; let m;
      while ((m = objRe.exec(xml))) {
        const a = attrs(m[1]), body = m[2], o = { name: a.name || ('אובייקט ' + a.id), v: [], t: [], comps: [] };
        const vRe = /<vertex\b([^>]*)\/?>/g; let q; while ((q = vRe.exec(body))) { const b = attrs(q[1]); o.v.push([+b.x, +b.y, +b.z]); }
        const tRe = /<triangle\b([^>]*)\/?>/g; while ((q = tRe.exec(body))) { const b = attrs(q[1]); o.t.push([+b.v1, +b.v2, +b.v3]); }
        const cRe = /<component\b([^>]*)\/?>/g; while ((q = cRe.exec(body))) { const b = attrs(q[1]); o.comps.push({ key: norm(b['p:path'] || k) + '#' + b.objectid, m: mat(b.transform) }); }
        objs.set(norm(k) + '#' + a.id, o);
      }
    }
    const emit = (key, m, out, depth) => { const o = objs.get(key); if (!o || depth > 8) return;
      for (const t of o.t) pushTri(out, apply(m, o.v[t[0]]), apply(m, o.v[t[1]]), apply(m, o.v[t[2]]));
      for (const c of o.comps) emit(c.key, mul(c.m, m), out, depth + 1); };
    const items = []; const iRe = /<item\b([^>]*)\/?>/g; let m; while ((m = iRe.exec(mainXml))) items.push(attrs(m[1]));
    const layers = [];
    const list = items.length ? items.map((it) => ({ key: norm(it['p:path'] || main) + '#' + it.objectid, m: mat(it.transform) })) : [...objs.keys()].filter((k) => k.startsWith(norm(main))).map((key) => ({ key, m: null }));
    list.forEach((it) => { const out = []; emit(it.key, it.m, out, 0); if (out.length) layers.push(layer(objs.get(it.key).name, out)); });
    if (!layers.length) throw new Error('bad');
    const u = unitMap[unit] || 'mm';
    return { layers, units: u === 'um' ? null : u, unitScale: u === 'um' ? 0.001 : null };
  }

  /* ---------- 3DM (Rhino) ---------- */
  function parse3DM(buf, rhino) {
    const doc = rhino.File3dm.fromByteArray(new Uint8Array(buf));
    if (!doc) throw new Error('bad');
    const us = doc.settings().modelUnitSystem, U = rhino.UnitSystem;
    const units = us === U.Millimeters ? 'mm' : us === U.Centimeters ? 'cm' : us === U.Meters ? 'm' : us === U.Inches ? 'in' : us === U.Feet ? 'ft' : null;
    const lt = doc.layers(), L = [];
    for (let i = 0; i < lt.count; i++) { const ly = lt.get(i); L.push({ name: ly.fullPath || ly.name, visible: ly.visible, objects: 0, arr: [] }); }
    const objs = doc.objects(); let noMesh = 0, other = 0;
    const addMesh = (mesh, arr) => {
      if (!mesh) return false;
      try { mesh.faces().convertQuadsToTriangles(); } catch (e) {}
      const vs = mesh.vertices(), fs = mesh.faces(), n = fs.count; if (!n) return false;
      for (let f = 0; f < n; f++) { const q = fs.get(f); pushTri(arr, vs.get(q[0]), vs.get(q[1]), vs.get(q[2])); if (q[3] !== q[2]) pushTri(arr, vs.get(q[0]), vs.get(q[2]), vs.get(q[3])); }
      return true; };
    let blocks = 0; const idefs = doc.instanceDefinitions();
    const geomMesh = (g, arr) => { const T = rhino.ObjectType, ty = g.objectType; let ok = false;
      if (ty === T.Mesh) ok = addMesh(g, arr);
      else if (ty === T.Brep) { const fs = g.faces(); for (let f = 0; f < fs.count; f++) { if (addMesh(fs.get(f).getMesh(rhino.MeshType.Any), arr)) ok = true; } }
      else if (ty === T.Extrusion) ok = addMesh(g.getMesh(rhino.MeshType.Any), arr);
      return ok; };
    /* a block: copy the geometry of its definition and move it with the block's transform */
    function addBlock(ref, _, arr, depth) { if (depth > 6) return false; const def = idefs.findId(ref.parentIdefId); if (!def) return false;
      const ids = def.getObjectIds(); let ok = false;
      for (const id of ids) { const ob = objs.findId(id); if (!ob) continue; const g0 = ob.geometry(); const g = g0.duplicate ? g0.duplicate() : g0;
        if (g.objectType === rhino.ObjectType.InstanceReference) { const tmp = []; const sub = g; if (addBlock(sub, null, tmp, depth + 1)) { ok = true; applyX(ref.xform, tmp); for (const v of tmp) arr.push(v); } continue; }
        const tmp = []; if (geomMesh(g, tmp)) { applyX(ref.xform, tmp); for (const v of tmp) arr.push(v); ok = true; } }
      return ok; }
    function applyX(x, a) { const m = x.toFloatArray(true); for (let i = 0; i < a.length; i += 3) { const p = a[i], q = a[i + 1], r = a[i + 2];
      a[i] = m[0] * p + m[1] * q + m[2] * r + m[3]; a[i + 1] = m[4] * p + m[5] * q + m[6] * r + m[7]; a[i + 2] = m[8] * p + m[9] * q + m[10] * r + m[11]; } }
    for (let i = 0; i < objs.count; i++) {
      const ro = objs.get(i), g = ro.geometry(), at = ro.attributes(), li = at.layerIndex;
      if (at.isInstanceDefinitionObject) continue;
      const tgt = L[li] || (L[li] = { name: 'שכבה ' + li, visible: true, objects: 0, arr: [] });
      const T = rhino.ObjectType, ty = g.objectType; let ok = false;
      if (ty === T.Mesh) ok = addMesh(g, tgt.arr);
      else if (ty === T.Brep) { const fs = g.faces(); for (let f = 0; f < fs.count; f++) { const m = fs.get(f).getMesh(rhino.MeshType.Any); if (addMesh(m, tgt.arr)) ok = true; } if (!ok) noMesh++; }
      else if (ty === T.Extrusion) { ok = addMesh(g.getMesh(rhino.MeshType.Any), tgt.arr); if (!ok) noMesh++; }
      else if (ty === T.InstanceReference) { try { ok = addBlock(g, g.xform.toFloatArray ? null : null, tgt.arr, 0); } catch (e) { ok = false; } if (!ok) blocks++; }
      else other++;
      if (ok) tgt.objects++;
    }
    const layers = L.filter((l) => l && l.arr.length).map((l) => layer(l.name, l.arr, { visible: l.visible, objects: l.objects }));
    const warnings = [];
    if (noMesh) warnings.push({ k: 'nomesh', n: noMesh });
    if (blocks) warnings.push({ k: 'blocks', n: blocks });
    if (!layers.length) { const e = new Error(noMesh ? 'nomesh' : blocks ? 'blocks' : 'empty'); e.n = noMesh; throw e; }
    return { layers, units, warnings, other };
  }

  /* ---------- units ---------- */
  function guessUnits(maxDim) { if (maxDim > 2000) return 'mm'; if (maxDim >= 2) return 'm'; return 'm'; }

  /* ---------- geometry ---------- */
  function concat(layers) { let n = 0; for (const l of layers) n += l.tris.length; const t = new Float32Array(n); let o = 0; for (const l of layers) { t.set(l.tris, o); o += l.tris.length; } return t; }
  function bbox(t) { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < t.length; i += 3) for (let k = 0; k < 3; k++) { const v = t[i + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
    return { mn, mx, size: [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]] }; }
  function volume(t) { let v = 0; for (let i = 0; i < t.length; i += 9) { const ax = t[i], ay = t[i + 1], az = t[i + 2], bx = t[i + 3], by = t[i + 4], bz = t[i + 5], cx = t[i + 6], cy = t[i + 7], cz = t[i + 8];
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx); } return v / 6; }
  function normalOf(t, i) { const ux = t[i + 3] - t[i], uy = t[i + 4] - t[i + 1], uz = t[i + 5] - t[i + 2], vx = t[i + 6] - t[i], vy = t[i + 7] - t[i + 1], vz = t[i + 8] - t[i + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz); return l ? [nx / l, ny / l, nz / l, l / 2] : [0, 0, 0, 0]; }


  /* bodies: split each selected layer into separate closed pieces (connected by shared edges).
     Returns [{id, layer, layerName, name, tris(in file units), vol, n}] with the largest first;
     very small pieces and anything past 40 per layer are grouped as "שאר". */
  function bodies(model, sel) {
    const out = [];
    sel.forEach((li) => {
      const L = model.layers[li]; if (!L) return; const t = L.tris, nT = t.length / 9; if (!nT) return;
      const bb = bbox(t), diag = Math.hypot(...bb.size) || 1, tol = Math.max(diag * 1e-6, 1e-9), ids = new Int32Array(nT * 3), map = new Map(); let nv = 0;
      for (let i = 0; i < nT * 3; i++) { const k = Math.round(t[i * 3] / tol) + ',' + Math.round(t[i * 3 + 1] / tol) + ',' + Math.round(t[i * 3 + 2] / tol); let id = map.get(k); if (id === undefined) { id = nv++; map.set(k, id); } ids[i] = id; }
      const par = new Int32Array(nT).map((_, i) => i), find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; }, edge = new Map();
      for (let f = 0; f < nT; f++) { const a = ids[f * 3], b = ids[f * 3 + 1], c = ids[f * 3 + 2];
        for (const [p, q] of [[a, b], [b, c], [c, a]]) { if (p === q) continue; const k = p < q ? p * 4294967296 + q : q * 4294967296 + p, g = edge.get(k); if (g === undefined) edge.set(k, f); else { const r1 = find(g), r2 = find(f); if (r1 !== r2) par[r1] = r2; } } }
      const groups = new Map(); for (let f = 0; f < nT; f++) { const r = find(f); let g = groups.get(r); if (!g) groups.set(r, g = []); g.push(f); }
      const minArea = diag * diag * 1e-7, crumb = diag * 0.002;
      const pieces = [...groups.values()].map((fs) => { const a = new Float32Array(fs.length * 9); let area = 0; fs.forEach((f, j) => { a.set(t.subarray(f * 9, f * 9 + 9), j * 9); area += normalOf(t, f * 9)[3]; }); const b2 = bbox(a); return { tris: a, area, ext: Math.max(...b2.size), vol: Math.abs(volume(a)) || b2.size[0] * b2.size[1] * b2.size[2] * 1e-3 }; })
        .filter((x) => x.area > minArea && x.ext > crumb)   /* drop slivers and crumbs left by the export: no area, nothing to print */
        .sort((x, y) => y.vol - x.vol);
      if (!pieces.length) return;
      const total = pieces.reduce((s, x) => s + x.vol, 0) || 1, keep = [], rest = [];
      pieces.forEach((x, i) => { (i < 40 && (x.vol / total > 0.002 || i < 12) ? keep : rest).push(x); });
      const one = keep.length === 1 && !rest.length;
      const base = L.name === 'המודל' ? 'גוש' : L.name;
      keep.forEach((x, i) => out.push({ layer: li, layerName: L.name, name: one ? L.name : base + ' ' + (i + 1), tris: x.tris, vol: x.vol, n: 1 }));
      if (rest.length) { const len = rest.reduce((s, x) => s + x.tris.length, 0), a = new Float32Array(len); let o = 0; rest.forEach((x) => { a.set(x.tris, o); o += x.tris.length; });
        out.push({ layer: li, layerName: L.name, name: (L.name === 'המודל' ? 'גושים קטנים' : L.name + ' · שאר') + ' (' + rest.length + ')', tris: a, vol: rest.reduce((s, x) => s + x.vol, 0), n: rest.length }); }
    });
    out.forEach((b, i) => { b.id = i; });
    return out;
  }
  /* topology: weld vertices, count open and non-manifold edges, shells, open loops */
  function topology(t, diag, lmap) {
    const nT = t.length / 9, tol = Math.max(diag * 1e-6, 1e-9), ids = new Int32Array(nT * 3), map = new Map(); let nv = 0; const pos = [];
    for (let i = 0; i < nT * 3; i++) { const x = t[i * 3], y = t[i * 3 + 1], z = t[i * 3 + 2];
      const k = Math.round(x / tol) + ',' + Math.round(y / tol) + ',' + Math.round(z / tol); let id = map.get(k);
      if (id === undefined) { id = nv++; map.set(k, id); pos.push(x, y, z); } ids[i] = id; }
    const edges = new Map(); let degenerate = 0;
    for (let f = 0; f < nT; f++) { const a = ids[f * 3], b = ids[f * 3 + 1], c = ids[f * 3 + 2];
      if (a === b || b === c || a === c) { degenerate++; continue; }
      for (const [p, q] of [[a, b], [b, c], [c, a]]) { const k = p < q ? p * 4294967296 + q : q * 4294967296 + p; const e = edges.get(k); if (e) e.push(f); else edges.set(k, [f]); } }
    const par = new Int32Array(nT).map((_, i) => i); const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
    const vpar = new Int32Array(nv).map((_, i) => i); const vfind = (x) => { while (vpar[x] !== x) { vpar[x] = vpar[vpar[x]]; x = vpar[x]; } return x; };
    let open = 0, nonMan = 0; const openSeg = [], openVerts = new Set();
    for (const [k, fs] of edges) { for (let i = 1; i < fs.length; i++) { const r1 = find(fs[0]), r2 = find(fs[i]); if (r1 !== r2) par[r1] = r2; }
      if (fs.length === 1) { open++; const p = Math.floor(k / 4294967296), q = k % 4294967296; openVerts.add(p); openVerts.add(q);
        const r1 = vfind(p), r2 = vfind(q); if (r1 !== r2) vpar[r1] = r2; if (openSeg.length < 60000) openSeg.push(pos[p * 3], pos[p * 3 + 1], pos[p * 3 + 2], pos[q * 3], pos[q * 3 + 1], pos[q * 3 + 2]); }
      else if (fs.length > 2) nonMan++; }
    const shells = new Set(); for (let f = 0; f < nT; f++) shells.add(find(f));
    /* per layer: open edges, and flat pieces (all points in one plane = no thickness). shells with open edges or no thickness are kept out of the wall check */
    const layerOf = (f) => { if (!lmap) return 0; let lo = 0, hi = lmap.start.length - 1; while (lo < hi) { const md = (lo + hi + 1) >> 1; if (lmap.start[md] <= f) lo = md; else hi = md - 1; } return lmap.idx[lo]; };
    const by = {}, L = (li) => by[li] || (by[li] = { open: 0, flat: 0, shells: 0 }); const openShell = new Set();
    for (const [, fs] of edges) if (fs.length === 1) { openShell.add(find(fs[0])); L(layerOf(fs[0])).open++; }
    const pl = new Map(), ftol = Math.max(diag * 1e-7, 0.05);
    for (let f = 0; f < nT; f++) { const r = find(f); let P = pl.get(r); const i = f * 9;
      if (!P) { const n = normalOf(t, i); if (!n[3]) continue; const len = Math.hypot(n[0], n[1], n[2]) || 1; P = { n: [n[0] / len, n[1] / len, n[2] / len], d: 0, flat: true, f }; P.d = P.n[0] * t[i] + P.n[1] * t[i + 1] + P.n[2] * t[i + 2]; pl.set(r, P); }
      if (!P.flat) continue; for (let k = 0; k < 9; k += 3) if (Math.abs(P.n[0] * t[i + k] + P.n[1] * t[i + k + 1] + P.n[2] * t[i + k + 2] - P.d) > ftol) { P.flat = false; break; } }
    const flatShell = new Set(); let flat = 0; pl.forEach((P, r) => { L(layerOf(P.f)).shells++; if (P.flat) { flatShell.add(r); flat++; L(layerOf(P.f)).flat++; } });
    const solid = new Uint8Array(nT); for (let f = 0; f < nT; f++) { const r = find(f); solid[f] = !openShell.has(r) && !flatShell.has(r) ? 1 : 0; }
    const loops = new Map(); for (const v of openVerts) { const r = vfind(v); if (!loops.has(r)) loops.set(r, v); }
    const holes = [...loops.values()].map((v) => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]]);
    return { open, nonMan, degenerate, shells: shells.size, holes, openSeg: new Float32Array(openSeg), byLayer: by, flat, solid };
  }

  /* thin walls: cast rays inward from sampled triangles and measure the distance to the opposite surface */
  function thickness(t, bb, maxSamples) {
    const nT = t.length / 9; if (!nT) return [];
    const res = Math.max(4, Math.min(64, Math.round(Math.cbrt(nT / 2)))), sz = bb.size.map((s) => s || 1e-6), cs = sz.map((s) => s / res);
    const grid = new Map(), key = (x, y, z) => (x * res + y) * res + z, cl = (v, k) => Math.max(0, Math.min(res - 1, Math.floor((v - bb.mn[k]) / cs[k])));
    for (let f = 0; f < nT; f++) { const i = f * 9; let a = [Infinity, Infinity, Infinity], b = [-Infinity, -Infinity, -Infinity];
      for (let p = 0; p < 3; p++) for (let k = 0; k < 3; k++) { const v = t[i + p * 3 + k]; if (v < a[k]) a[k] = v; if (v > b[k]) b[k] = v; }
      for (let x = cl(a[0], 0); x <= cl(b[0], 0); x++) for (let y = cl(a[1], 1); y <= cl(b[1], 1); y++) for (let z = cl(a[2], 2); z <= cl(b[2], 2); z++) { const k = key(x, y, z); const g = grid.get(k); if (g) g.push(f); else grid.set(k, [f]); } }
    const hit = (o, d, skip) => { // returns [dist, face]
      let cx = cl(o[0], 0), cy = cl(o[1], 1), cz = cl(o[2], 2); const st = d.map((v) => (v > 0 ? 1 : v < 0 ? -1 : 0));
      const nxt = (c, k) => bb.mn[k] + (c + (st[k] > 0 ? 1 : 0)) * cs[k];
      let tM = [0, 1, 2].map((k) => (st[k] ? (nxt([cx, cy, cz][k], k) - o[k]) / d[k] : Infinity)), tD = [0, 1, 2].map((k) => (st[k] ? cs[k] / Math.abs(d[k]) : Infinity));
      let best = Infinity, bf = -1; const seen = new Set();
      for (let s = 0; s < res * 3 + 3; s++) {
        const g = grid.get(key(cx, cy, cz));
        if (g) for (const f of g) { if (f === skip || seen.has(f)) continue; seen.add(f); const r = rayTri(o, d, t, f * 9); if (r > 1e-9 && r < best) { best = r; bf = f; } }
        const m = tM[0] < tM[1] ? (tM[0] < tM[2] ? 0 : 2) : (tM[1] < tM[2] ? 1 : 2);
        if (best <= tM[m]) break;
        if (m === 0) { cx += st[0]; tM[0] += tD[0]; } else if (m === 1) { cy += st[1]; tM[1] += tD[1]; } else { cz += st[2]; tM[2] += tD[2]; }
        if (cx < 0 || cy < 0 || cz < 0 || cx >= res || cy >= res || cz >= res) break; }
      return [best, bf]; };
    // sample triangles weighted by area
    const areas = new Float64Array(nT); let tot = 0; for (let f = 0; f < nT; f++) { tot += normalOf(t, f * 9)[3]; areas[f] = tot; }
    const out = [], n = Math.min(maxSamples || 2500, Math.max(600, nT * 2)); let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let s = 0; s < n; s++) {
      const r = rnd() * tot; let lo = 0, hi = nT - 1; while (lo < hi) { const md = (lo + hi) >> 1; if (areas[md] < r) lo = md + 1; else hi = md; }
      const f = lo, i = f * 9, nn = normalOf(t, i); if (!nn[3]) continue;
      let u = rnd(), w = rnd(); if (u + w > 1) { u = 1 - u; w = 1 - w; }
      const o = [0, 1, 2].map((k) => t[i + k] + u * (t[i + 3 + k] - t[i + k]) + w * (t[i + 6 + k] - t[i + k]));
      const d = [-nn[0], -nn[1], -nn[2]]; const [dist, hf] = hit(o, d, f);
      if (hf < 0 || !isFinite(dist)) continue;
      const hn = normalOf(t, hf * 9); if (hn[0] * d[0] + hn[1] * d[1] + hn[2] * d[2] < 0.3) continue; // must exit through the far side
      out.push({ d: dist, p: o }); }
    return out;
  }
  function rayTri(o, d, t, i) {
    const e1 = [t[i + 3] - t[i], t[i + 4] - t[i + 1], t[i + 5] - t[i + 2]], e2 = [t[i + 6] - t[i], t[i + 7] - t[i + 1], t[i + 8] - t[i + 2]];
    const p = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]], det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
    if (Math.abs(det) < 1e-14) return -1; const inv = 1 / det, s = [o[0] - t[i], o[1] - t[i + 1], o[2] - t[i + 2]], u = (s[0] * p[0] + s[1] * p[1] + s[2] * p[2]) * inv; if (u < 0 || u > 1) return -1;
    const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]], v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) * inv; if (v < 0 || u + v > 1) return -1;
    return (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) * inv; }


  /* print boundary: keep the triangles whose centre (top view) is inside the polygon. pts in model units */
  function inPoly(x, y, P) { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; }
  /* cut the model along the boundary (seen from above): triangles inside stay, triangles on the line are cut, the rest go.
     the boundary is split into triangles (ear clipping) so a concave outline is cut exactly too */
  function earClip(P) { let pts = P.map((p) => [p[0], p[1]]); let A = 0; for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; A += a[0] * b[1] - b[0] * a[1]; } if (A < 0) pts = pts.reverse();
    const idx = pts.map((_, i) => i), out = []; let guard = 0;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const inTri = (p, a, b, c) => cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;
    while (idx.length > 3 && guard++ < 10000) { let cut = false;
      for (let k = 0; k < idx.length; k++) { const i0 = idx[(k + idx.length - 1) % idx.length], i1 = idx[k], i2 = idx[(k + 1) % idx.length], a = pts[i0], b = pts[i1], c = pts[i2];
        if (cross(a, b, c) <= 0) continue; if (idx.some((j) => j !== i0 && j !== i1 && j !== i2 && inTri(pts[j], a, b, c))) continue;
        out.push([a, b, c]); idx.splice(k, 1); cut = true; break; }
      if (!cut) break; }
    if (idx.length === 3) out.push(idx.map((i) => pts[i])); return out; }
  function clipTri(T, C) { /* T: 3 points [x,y,z]; C: CCW triangle [x,y]; Sutherland-Hodgman */
    let poly = T; for (let e = 0; e < 3 && poly.length; e++) { const a = C[e], b = C[(e + 1) % 3], side = (p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]); const out = [];
      for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length], sp = side(p), sq = side(q);
        if (sp >= 0) out.push(p); if ((sp >= 0) !== (sq >= 0)) { const t = sp / (sp - sq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]); } }
      poly = out; } return poly; }
  function crop(model, pts) {
    const pieces = earClip(pts).map((c) => ({ c, x0: Math.min(c[0][0], c[1][0], c[2][0]), x1: Math.max(c[0][0], c[1][0], c[2][0]), y0: Math.min(c[0][1], c[1][1], c[2][1]), y1: Math.max(c[0][1], c[1][1], c[2][1]) }));
    const X0 = Math.min(...pts.map((p) => p[0])), X1 = Math.max(...pts.map((p) => p[0])), Y0 = Math.min(...pts.map((p) => p[1])), Y1 = Math.max(...pts.map((p) => p[1]));
    const inT = (x, y, c) => { for (let e = 0; e < 3; e++) { const a = c[e], b = c[(e + 1) % 3]; if ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) < 0) return false; } return true; };
    const upArea = (t) => { let A = 0; for (let i = 0; i < t.length; i += 9) { const z = (t[i + 3] - t[i]) * (t[i + 7] - t[i + 1]) - (t[i + 4] - t[i + 1]) * (t[i + 6] - t[i]); if (z > 0) A += z; } return A; };
    const layers = model.layers.map((l) => { const t = l.tris, out = []; let n = 0;
      const push = (a, b, c) => { out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); n++; };
      for (let i = 0; i < t.length; i += 9) {
        const tx0 = Math.min(t[i], t[i + 3], t[i + 6]), tx1 = Math.max(t[i], t[i + 3], t[i + 6]), ty0 = Math.min(t[i + 1], t[i + 4], t[i + 7]), ty1 = Math.max(t[i + 1], t[i + 4], t[i + 7]);
        if (tx1 < X0 || tx0 > X1 || ty1 < Y0 || ty0 > Y1) continue;
        const T = [[t[i], t[i + 1], t[i + 2]], [t[i + 3], t[i + 4], t[i + 5]], [t[i + 6], t[i + 7], t[i + 8]]];
        let whole = false;
        for (const pc of pieces) { if (tx1 < pc.x0 || tx0 > pc.x1 || ty1 < pc.y0 || ty0 > pc.y1) continue;
          if (inT(T[0][0], T[0][1], pc.c) && inT(T[1][0], T[1][1], pc.c) && inT(T[2][0], T[2][1], pc.c)) { push(T[0], T[1], T[2]); whole = true; break; } }
        if (whole) continue;
        for (const pc of pieces) { if (tx1 < pc.x0 || tx0 > pc.x1 || ty1 < pc.y0 || ty0 > pc.y1) continue;
          const q = clipTri(T, pc.c); for (let k = 1; k + 1 < q.length; k++) push(q[0], q[k], q[k + 1]); }
      }
      const tris = new Float32Array(out), nl = Object.assign({}, l, { tris, count: n });
      /* the cut leaves the pieces open, so the volume is scaled by how much of the layer's plan area is kept */
      const A0 = upArea(t); nl.vol = A0 > 0 ? (l.vol || 0) * Math.min(1, upArea(tris) / A0) : 0; return nl; });
    return Object.assign({}, model, { layers, cropped: true });
  }
  /* a part of the model far from the rest (a leftover copy, a stray block): find the main cluster along x and y.
     returns the box of the main cluster and how far the rest is, or null when the model is one piece */
  function mainCluster(model, sel) {
    const ls = model.layers.filter((_, i) => sel.includes(i)); let n = 0; ls.forEach((l) => { n += l.tris.length / 9; }); if (!n) return null;
    const step = Math.max(1, Math.floor(n / 200000)), C = []; let k = 0;
    ls.forEach((l) => { const t = l.tris; for (let i = 0; i < t.length; i += 9) { if ((k++ % step) === 0) C.push([(t[i] + t[i + 3] + t[i + 6]) / 3, (t[i + 1] + t[i + 4] + t[i + 7]) / 3]); } });
    let keep = C, far = 0;
    for (const ax of [0, 1]) {
      let mn = Infinity, mx = -Infinity; keep.forEach((c) => { if (c[ax] < mn) mn = c[ax]; if (c[ax] > mx) mx = c[ax]; }); const span = mx - mn; if (!(span > 0)) continue;
      const NB = 200, h = new Array(NB).fill(0); keep.forEach((c) => { h[Math.min(NB - 1, Math.floor((c[ax] - mn) / span * NB))]++; });
      const runs = []; let r = null, gap = 0;
      for (let b = 0; b < NB; b++) { if (h[b]) { if (r && gap >= 3) { runs.push(r); r = null; } if (!r) r = { a: b, b, n: 0 }; r.b = b; r.n += h[b]; gap = 0; } else gap++; }
      if (r) runs.push(r); if (runs.length < 2) continue;
      /* grow the biggest run over its neighbours; a neighbour stays outside only when the empty gap is at least half the size of what was kept (streets and courtyards are smaller gaps) */
      let mi = 0; runs.forEach((q, i) => { if (q.n > runs[mi].n) mi = i; }); let L = mi, R = mi, grew = true;
      while (grew) { grew = false; const len = runs[R].b - runs[L].a + 1;
        if (L > 0 && runs[L].a - runs[L - 1].b - 1 < len * 0.5) { L--; grew = true; }
        if (R < runs.length - 1 && runs[R + 1].a - runs[R].b - 1 < len * 0.5) { R++; grew = true; } }
      if (L === 0 && R === runs.length - 1) continue;
      const m = { a: runs[L].a, b: runs[R].b }, lo = mn + m.a / NB * span, hi = mn + (m.b + 1) / NB * span;
      if (L > 0) far = Math.max(far, (m.a - runs[L - 1].b) / NB * span); if (R < runs.length - 1) far = Math.max(far, (runs[R + 1].a - m.b) / NB * span);
      keep = keep.filter((c) => c[ax] >= lo && c[ax] <= hi);
    }
    if (keep.length === C.length) return null;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity; keep.forEach((c) => { x0 = Math.min(x0, c[0]); x1 = Math.max(x1, c[0]); y0 = Math.min(y0, c[1]); y1 = Math.max(y1, c[1]); });
    const px = (x1 - x0) * 0.02 + 1e-9, py = (y1 - y0) * 0.02 + 1e-9;
    return { rect: [x0 - px, y0 - py, x1 + px, y1 + py], share: 1 - keep.length / C.length, far };
  }


  /* floating parts: pieces that touch nothing and do not stand on the lowest level of the model (a box hovering over a roof, a loose window pane).
     they would print in the air, so the automatic fix removes them. pieces are found by welding vertices 1 mm apart */
  function floating(model, sel, maxTris) {
    const f = UNIT_MM[model.units] || 1, q = 1 / f, tol = 20 / f, lift = 50 / f; let total = 0; sel.forEach((i) => { total += (model.layers[i] ? model.layers[i].tris.length / 9 : 0); });
    if (total > (maxTris || 1500000)) return { skipped: true, list: [] };
    const all = [];
    sel.forEach((li) => { const t = model.layers[li] && model.layers[li].tris; if (!t || !t.length) return; const n = t.length / 9, key = new Map(), vid = new Int32Array(n * 3); let nv = 0;
      for (let i = 0; i < n * 3; i++) { const k = Math.round(t[i * 3] / q) + ',' + Math.round(t[i * 3 + 1] / q) + ',' + Math.round(t[i * 3 + 2] / q); let v = key.get(k); if (v === undefined) { v = nv++; key.set(k, v); } vid[i] = v; }
      const p = new Int32Array(nv); for (let i = 0; i < nv; i++) p[i] = i; const fd = (x) => { while (p[x] !== x) { p[x] = p[p[x]]; x = p[x]; } return x; };
      for (let i = 0; i < n; i++) { const a = fd(vid[i * 3]); p[fd(vid[i * 3 + 1])] = a; p[fd(vid[i * 3 + 2])] = a; }
      const C = new Map(); for (let i = 0; i < n; i++) { const r = fd(vid[i * 3]); let c = C.get(r); if (!c) { c = { layer: li, mn: [Infinity, Infinity, Infinity], mx: [-Infinity, -Infinity, -Infinity], tris: [] }; C.set(r, c); } c.tris.push(i);
        for (let k = 0; k < 9; k++) { const v = t[i * 9 + k], ax = k % 3; if (v < c.mn[ax]) c.mn[ax] = v; if (v > c.mx[ax]) c.mx[ax] = v; } }
      C.forEach((c) => all.push(c)); });
    if (!all.length) return { list: [] };
    const zmin = Math.min(...all.map((c) => c.mn[2])), cell = Math.max(tol * 10, ...[0, 1].map((k) => { const e = all.map((c) => c.mx[k] - c.mn[k]).sort((a, b) => a - b); return e[e.length >> 1] || 0; }));
    const grid = new Map(), keyOf = (x, y) => x + ',' + y;
    all.forEach((c, i) => { for (let x = Math.floor((c.mn[0] - tol) / cell); x <= Math.floor((c.mx[0] + tol) / cell); x++) for (let y = Math.floor((c.mn[1] - tol) / cell); y <= Math.floor((c.mx[1] + tol) / cell); y++) { const k = keyOf(x, y); (grid.get(k) || grid.set(k, []).get(k)).push(i); } });
    const touch = (a, b) => [0, 1, 2].every((k) => a.mn[k] <= b.mx[k] + tol && b.mn[k] <= a.mx[k] + tol);
    const list = all.filter((c, i) => { if (c.mn[2] <= zmin + lift) return false; const seen = new Set();
      for (let x = Math.floor((c.mn[0] - tol) / cell); x <= Math.floor((c.mx[0] + tol) / cell); x++) for (let y = Math.floor((c.mn[1] - tol) / cell); y <= Math.floor((c.mx[1] + tol) / cell); y++) for (const j of grid.get(keyOf(x, y)) || []) { if (j === i || seen.has(j)) continue; seen.add(j); if (touch(c, all[j])) return false; }
      return true; });
    return { list: list.map((c) => ({ layer: c.layer, tris: c.tris, mn: c.mn, mx: c.mx })) };
  }
  function removeTris(model, list) { const by = new Map(); list.forEach((c) => { (by.get(c.layer) || by.set(c.layer, new Set()).get(c.layer)); c.tris.forEach((i) => by.get(c.layer).add(i)); });
    const layers = model.layers.map((l, li) => { const drop = by.get(li); if (!drop) return l; const t = l.tris, out = new Float32Array((t.length / 9 - drop.size) * 9); let k = 0;
      for (let i = 0; i < t.length / 9; i++) { if (drop.has(i)) continue; out.set(t.subarray(i * 9, i * 9 + 9), k * 9); k++; }
      const nl = Object.assign({}, l, { tris: out, count: k }); nl.vol = Math.abs(volume(out)); return nl; });
    return Object.assign({}, model, { layers }); }


  /* the piece (or the whole cluster of touching pieces) under a picked triangle, so a student can delete a detail she did not notice.
     pieces are triangles welded 1 mm apart. a very large layer is searched only around the picked point */
  function piecesOf(t, faces, q) { const key = new Map(), vid = new Int32Array(faces.length * 3); let nv = 0;
    for (let j = 0; j < faces.length; j++) { const i = faces[j]; for (let c = 0; c < 3; c++) { const o = i * 9 + c * 3, k = Math.round(t[o] / q) + ',' + Math.round(t[o + 1] / q) + ',' + Math.round(t[o + 2] / q); let v = key.get(k); if (v === undefined) { v = nv++; key.set(k, v); } vid[j * 3 + c] = v; } }
    const p = new Int32Array(nv); for (let i = 0; i < nv; i++) p[i] = i; const fd = (x) => { while (p[x] !== x) { p[x] = p[p[x]]; x = p[x]; } return x; };
    for (let j = 0; j < faces.length; j++) { const a = fd(vid[j * 3]); p[fd(vid[j * 3 + 1])] = a; p[fd(vid[j * 3 + 2])] = a; }
    const C = new Map(), of = new Map(); for (let j = 0; j < faces.length; j++) { const r = fd(vid[j * 3]); let c = C.get(r); if (!c) { c = { faces: [], mn: [Infinity, Infinity, Infinity], mx: [-Infinity, -Infinity, -Infinity] }; C.set(r, c); } c.faces.push(faces[j]); of.set(faces[j], c);
      const i = faces[j] * 9; for (let k = 0; k < 9; k++) { const v = t[i + k], ax = k % 3; if (v < c.mn[ax]) c.mn[ax] = v; if (v > c.mx[ax]) c.mx[ax] = v; } }
    return { list: [...C.values()], of }; }
  function pieceAt(model, li, face, group) {
    const l = model.layers[li]; if (!l) return null; const t = l.tris, n = t.length / 9, f = UNIT_MM[model.units] || 1, q = 1 / f, tol = 20 / f;
    model._pc = model._pc || {}; let P = model._pc[li];
    if (!P || P.region) {
      if (n <= 600000) { const all = new Int32Array(n); for (let i = 0; i < n; i++) all[i] = i; P = piecesOf(t, all, q); model._pc[li] = P; }
      else { const i0 = face * 9, cx = (t[i0] + t[i0 + 3] + t[i0 + 6]) / 3, cy = (t[i0 + 1] + t[i0 + 4] + t[i0 + 7]) / 3, R = 30000 / f, near = [];
        for (let i = 0; i < n; i++) { const x = (t[i * 9] + t[i * 9 + 3] + t[i * 9 + 6]) / 3, y = (t[i * 9 + 1] + t[i * 9 + 4] + t[i * 9 + 7]) / 3; if (Math.abs(x - cx) < R && Math.abs(y - cy) < R) near.push(i); }
        P = piecesOf(t, Int32Array.from(near), q); P.region = true; } }
    const c = P.of.get(face); if (!c) return null; let set = [c];
    if (group) { const touch = (a, b) => [0, 1, 2].every((k) => a.mn[k] <= b.mx[k] + tol && b.mn[k] <= a.mx[k] + tol); const inS = new Set(set); let grew = true;
      while (grew) { grew = false; for (const p of P.list) { if (inS.has(p)) continue; if (set.some((s) => touch(s, p))) { inS.add(p); set.push(p); grew = true; } } if (set.length > 5000) break; } }
    const faces = []; set.forEach((p) => p.faces.forEach((x) => faces.push(x))); return { layer: li, faces, pieces: set.length }; }
  /* triangles of a selection, as one array (for highlighting) */
  function trisOf(model, sel) { let n = 0; sel.forEach((s) => { n += s.faces.length; }); const out = new Float32Array(n * 9); let k = 0;
    sel.forEach((s) => { const t = model.layers[s.layer].tris; s.faces.forEach((i) => { out.set(t.subarray(i * 9, i * 9 + 9), k * 9); k++; }); }); return out; }
  /* delete the selected triangles from a model (matched by their exact corners, so the same pick also works on the uncropped model).
     returns the new model and what was removed, for undo */
  function deleteSel(model, src, sel) { const keys = new Set(); const kOf = (t, i) => { let s = ''; for (let k = 0; k < 9; k++) s += t[i * 9 + k] + ','; return s; };
    sel.forEach((x) => { const t = src.layers[x.layer].tris; x.faces.forEach((i) => keys.add(kOf(t, i))); });
    const removed = {}; const layers = model.layers.map((l, li) => { const t = l.tris, n = t.length / 9, keep = [], gone = []; for (let i = 0; i < n; i++) (keys.has(kOf(t, i)) ? gone : keep).push(i); if (!gone.length) return l;
      const out = new Float32Array(keep.length * 9); keep.forEach((i, k) => out.set(t.subarray(i * 9, i * 9 + 9), k * 9)); const rm = new Float32Array(gone.length * 9); gone.forEach((i, k) => rm.set(t.subarray(i * 9, i * 9 + 9), k * 9)); removed[li] = rm;
      const nl = Object.assign({}, l, { tris: out, count: keep.length }); nl.vol = Math.abs(volume(out)); return nl; });
    return { model: Object.assign({}, model, { layers, _pc: null }), removed }; }
  function restore(model, removed) { const layers = model.layers.map((l, li) => { const r = removed[li]; if (!r) return l; const out = new Float32Array(l.tris.length + r.length); out.set(l.tris); out.set(r, l.tris.length);
      const nl = Object.assign({}, l, { tris: out, count: out.length / 9 }); nl.vol = Math.abs(volume(out)); return nl; }); return Object.assign({}, model, { layers, _pc: null }); }

  /* ---------- public ---------- */
  const E = {
    FORMATS: { stl: 'STL', obj: 'OBJ', '3mf': '3MF', '3dm': 'Rhino', skp: 'SketchUp', rvt: 'Revit' },
    SERVER: ['skp', 'rvt'], BED, MIN_WALL,
    /* libs: {fflate, rhino} (rhino only for 3dm) */
    parse(name, buf, libs) {
      const ext = extOf(name); let r;
      if (ext === 'stl') r = parseSTL(buf); else if (ext === 'obj') r = parseOBJ(buf);
      else if (ext === '3mf') r = parse3MF(buf, libs.fflate); else if (ext === '3dm') r = parse3DM(buf, libs.rhino);
      else throw new Error('format');
      const all = concat(r.layers), bb = bbox(all), maxDim = Math.max(...bb.size);
      if (r.unitScale) { r.units = 'mm'; for (const l of r.layers) for (let i = 0; i < l.tris.length; i++) l.tris[i] *= r.unitScale; }
      r.layers.forEach((l) => { l.count = l.tris.length / 9; l.vol = Math.abs(volume(l.tris)); });
      r.format = E.FORMATS[ext]; r.unitsFromFile = !!r.units; r.units = r.units || guessUnits(maxDim); r.warnings = r.warnings || [];
      return r;
    },
    /* geometry and problems of the selected layers, in mm of the real (1:1) model */
    analyze(model, sel, opts) {
      opts = opts || {}; const f = UNIT_MM[model.units] || 1, layers = model.layers.filter((_, i) => sel.includes(i));
      const t = concat(layers); if (f !== 1) for (let i = 0; i < t.length; i++) t[i] *= f;
      const lmap = { start: [], idx: [] }; let acc = 0; model.layers.forEach((l, i) => { if (!sel.includes(i)) return; lmap.start.push(acc); lmap.idx.push(i); acc += l.tris.length / 9; });
      const bb = bbox(t), diag = Math.hypot(...bb.size), topo = topology(t, diag, lmap), vol = Math.abs(volume(t));
      /* the wall check runs only on closed pieces with thickness, i.e. what will really print */
      let ns = 0; for (let i = 0; i < topo.solid.length; i++) ns += topo.solid[i]; let ts = t;
      if (ns < topo.solid.length) { ts = new Float32Array(ns * 9); let k = 0; for (let i = 0; i < topo.solid.length; i++) if (topo.solid[i]) { ts.set(t.subarray(i * 9, i * 9 + 9), k * 9); k++; } }
      delete topo.solid;
      const th = ts.length ? thickness(ts, bbox(ts), opts.samples) : [];
      return { tris: t.length / 9, bb, size: bb.size, vol, topo, thick: th };
    },
    /* print figures for a scale (1:s) and material */
    estimate(a, s, mat) {
      const size = a.size.map((v) => v / s), cm3 = a.vol / Math.pow(s, 3) / 1000, grams = Math.max(1, Math.round(cm3 * (DENS[mat] || 1.24) * FILL));
      const parts = Math.max(1, Math.ceil(size[0] / BED_USE) * Math.ceil(size[1] / BED_USE) * Math.ceil(size[2] / BED_USE));
      const hours = Math.max(0.5, Math.round((grams / GPH + parts * 0.25) * 2) / 2);
      const thin = a.thick.filter((x) => x.d / s < MIN_WALL), minWall = a.thick.length ? Math.min(...a.thick.map((x) => x.d)) / s : null;
      return { size, grams, parts, hours, thin: thin.length, thinShare: a.thick.length ? thin.length / a.thick.length : 0, thinPts: thin.slice(0, 400).map((x) => x.p), minWall, fits: parts === 1 };
    },
    /* quick estimate from per-layer volumes, for the layer screen */
    quick(model, sel, s, mat) {
      const f = UNIT_MM[model.units] || 1; let vol = 0; sel.forEach((i) => { vol += model.layers[i].vol; });
      const cm3 = vol * f * f * f / Math.pow(s, 3) / 1000, grams = Math.max(1, Math.round(cm3 * (DENS[mat] || 1.24) * FILL));
      return { grams, hours: Math.max(0.5, Math.round((grams / GPH) * 2) / 2) };
    },
    bodies,
    crop, mainCluster, floating, removeTris, pieceAt, trisOf, deleteSel, restore,
    UNIT_MM,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = E; else root.MASSAEngine = E;
})(typeof window !== 'undefined' ? window : globalThis);
