'use strict';
// Metrics: in-memory time series + graphs for cluster, node and pod usage.
//
// Data source: `kubectl top nodes|pods` (metrics-server) sampled every 30 s while you are connected.
// History therefore starts when you connect and lives in memory only (never written to disk).
// Nothing here talks to the network; it reuses the same kubectl-backed commands as the rest of the app.
(function (KD) {
  const MAX_SAMPLES = 240; // 2 hours at 30 s
  const INTERVAL = 30000;
  const POD_CAP = 600; // per-sample cap on stored per-pod values
  const mx = (KD.mx = { samples: [], info: {}, key: null, err: null, timer: null, busy: false, range: 60, failures: 0 });
  const key = () => S.cur.kubeconfig + '|' + S.cur.name;
  const MVIEWS = ['mnodes', 'mpods'];
  let infoAt = 0;

  // ───────────── collector ─────────────
  mx.start = function () {
    const k = key();
    if (mx.key === k && mx.timer) return;
    mx.stop(); mx.key = k; mx.err = null; mx.failures = 0; infoAt = 0;
    mx.timer = setInterval(() => { if (!document.hidden) mx.sample(); }, INTERVAL);
    mx.sample();
  };
  mx.stop = function () {
    if (mx.timer) clearInterval(mx.timer);
    mx.timer = null; mx.key = null; mx.samples = []; mx.info = {}; mx.err = null;
  };
  mx.latest = () => mx.samples[mx.samples.length - 1] || null;

  mx.sample = async function () {
    if (mx.busy || !S.cur || mx.key !== key()) return;
    mx.busy = true; const k = mx.key;
    try {
      const t = tgt();
      if (Date.now() - infoAt > 300000 || !Object.keys(mx.info).length) {
        const r = await invoke('kget', { target: t, resource: 'nodes', namespace: '', selector: null });
        const info = {};
        for (const n of r.items) {
          const al = (n.status || {}).allocatable || {};
          info[n.metadata.name] = { cpu: KD.cpu(al.cpu), mem: KD.mem(al.memory), pods: parseInt(al.pods, 10) || 110 };
        }
        if (mx.key === k) { mx.info = info; infoAt = Date.now(); }
      }
      const [tn, tp] = await Promise.all([
        invoke('ktop', { target: t, kind: 'nodes', namespace: '' }),
        invoke('ktop', { target: t, kind: 'pods', namespace: '' }),
      ]);
      if (mx.key !== k) { mx.busy = false; return; }
      const nodes = KD.parseTopNodes(tn); const allPods = KD.parseTopPods(tp);
      const ns = {};
      for (const [pk, v] of Object.entries(allPods)) { const n = pk.split('/')[0]; const o = (ns[n] = ns[n] || { cpu: 0, mem: 0, pods: 0 }); o.cpu += v.cpu; o.mem += v.mem; o.pods++; }
      let pods = allPods; const keys = Object.keys(allPods);
      if (keys.length > POD_CAP) {
        pods = {};
        keys.sort((a, b) => (allPods[b].cpu + allPods[b].mem / 1e10) - (allPods[a].cpu + allPods[a].mem / 1e10)).slice(0, POD_CAP).forEach((x) => { pods[x] = allPods[x]; });
      }
      const vals = Object.values(nodes);
      mx.samples.push({ t: Date.now(), nodes, pods, ns, cpu: vals.reduce((a, n) => a + n.cpu, 0), mem: vals.reduce((a, n) => a + n.mem, 0), podCount: keys.length });
      if (mx.samples.length > MAX_SAMPLES) mx.samples.splice(0, mx.samples.length - MAX_SAMPLES);
      mx.err = null; mx.failures = 0;
    } catch (e) {
      mx.err = String(e && e.message ? e.message : e); mx.failures++;
    }
    mx.busy = false; notify();
  };

  function notify() {
    if (!MVIEWS.includes(S.view)) return;
    const c = document.querySelector('#content'); const st = c ? c.scrollTop : 0;
    renderContent(); if (c) c.scrollTop = st;
  }
  const rerender = () => { const c = document.querySelector('#content'); const st = c ? c.scrollTop : 0; renderContent(); if (c) c.scrollTop = st; };

  mx.series = (fn) => mx.samples.slice(-mx.range).map((s) => ({ t: s.t, v: fn(s) })).filter((p) => p.v !== undefined && p.v !== null && isFinite(p.v));

  // ───────────── chart & gauge helpers ─────────────
  const NS = 'http://www.w3.org/2000/svg';
  const sv = (n, a, t) => { const e = document.createElementNS(NS, n); for (const [k, v] of Object.entries(a || {})) e.setAttribute(k, v); if (t !== undefined) e.textContent = t; return e; };
  KD.fmtTime = (t) => new Date(t).toTimeString().slice(0, 5);
  const num = (v) => String(Math.round(v * 100) / 100);

  // Time-series BAR chart. pts: [{t, v}]. opts: {fmt, max (capacity: colours bars by utilisation), lines:[{label,value,color}], height, color}
  KD.tsChart = (pts, o) => {
    o = o || {};
    if (!pts.length) return h('div', { class: 'dim', style: 'padding:18px 0' }, 'Collecting samples… (first data within seconds; history starts when you connect)');
    const fmt = o.fmt || num; const W = 860; const H = o.height || 150; const PL = 56; const PR = 92; const PT = 12; const PB = 20;
    const lines = (o.lines || []).filter((l) => l.value > 0);
    const ymax = Math.max(1e-9, ...pts.map((p) => p.v), o.max || 0, ...lines.map((l) => l.value)) * 1.08;
    const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', height: H });
    for (const f of [0, 0.5, 1]) {
      const y = PT + (H - PT - PB) * (1 - f);
      svg.append(sv('line', { x1: PL, x2: W - PR, y1: y, y2: y, stroke: '#2e333d', 'stroke-width': 1 }), sv('text', { x: PL - 6, y: y + 3, 'text-anchor': 'end', 'font-size': 10, fill: '#8a92a0' }, fmt(ymax * f)));
    }
    const bw = (W - PL - PR) / pts.length;
    pts.forEach((p, i) => {
      const bh = ((H - PT - PB) * p.v) / ymax; const ratio = o.max ? p.v / o.max : 0;
      const col = ratio > 0.9 ? '#f85149' : ratio > 0.75 ? '#d29922' : (o.color || '#3d8bfd');
      const r = sv('rect', { x: PL + i * bw + 0.5, y: H - PB - bh, width: Math.max(1, bw - 1), height: Math.max(0, bh), fill: col, rx: 1 });
      r.append(sv('title', {}, `${KD.fmtTime(p.t)}  ${fmt(p.v)}`)); svg.append(r);
    });
    for (const l of lines) {
      const y = PT + (H - PT - PB) * (1 - l.value / ymax); const c = l.color || '#d29922';
      svg.append(sv('line', { x1: PL, x2: W - PR, y1: y, y2: y, stroke: c, 'stroke-dasharray': '5 4', 'stroke-width': 1.5 }), sv('text', { x: W - PR + 4, y: y + 3, 'font-size': 10, fill: c }, `${l.label} ${fmt(l.value)}`));
    }
    [...new Set([0, Math.floor((pts.length - 1) / 2), pts.length - 1])].forEach((i) => {
      svg.append(sv('text', { x: PL + i * bw + bw / 2, y: H - 5, 'text-anchor': i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle', 'font-size': 10, fill: '#8a92a0' }, KD.fmtTime(pts[i].t)));
    });
    return svg;
  };

  const chartCard = (title, sub, svg) => h('div', { class: 'card', style: 'margin-bottom:12px' },
    h('div', { style: 'display:flex;gap:10px;align-items:baseline' }, h('b', {}, title), h('span', { class: 'dim' }, sub || '')), svg);

  // Layered gauge: secondary (translucent) + primary (solid) over an allocatable track.
  KD.gauge = (label, g) => {
    const p = (v) => Math.max(0, Math.min(100, g.alloc ? (100 * v) / g.alloc : 0));
    const ratio = g.alloc ? (g.req || 0) / g.alloc : 0;
    return h('div', { class: 'gauge' },
      h('div', { class: 'gl' }, h('b', {}, label), h('span', { class: 'dim' }, `  ${g.use !== null && g.use !== undefined ? g.useLabel + ' ' + g.fmt(g.use) + ' · ' : ''}${g.reqLabel} ${g.fmt(g.req)} · ${g.allocLabel || 'allocatable'} ${g.fmt(g.alloc)}`),
        h('span', { class: ratio > 0.9 ? 'bad' : ratio > 0.75 ? 'warn' : 'ok', style: 'float:right' }, KD.pct(100 * ratio) + ' ' + g.reqLabel)),
      h('div', { class: 'track' }, h('i', { class: 'greq', style: `width:${p(g.req)}%` }), g.use !== null && g.use !== undefined ? h('i', { class: 'guse', style: `width:${p(g.use)}%` }) : null));
  };

  const rangeBar = () => h('div', { class: 'toolbar', style: 'border:0;padding:0 0 8px' }, h('span', { class: 'dim' }, 'Time range:'),
    [['15m', 30], ['30m', 60], ['1h', 120], ['2h', 240]].map(([l, n]) => h('button', { class: mx.range === n ? 'primary' : '', onclick: () => { mx.range = n; rerender(); } }, l)),
    h('span', { class: 'dim' }, mx.samples.length ? `${mx.samples.length} sample(s) · every 30 s · since ${KD.fmtTime(mx.samples[0].t)} · kept in memory only` : ''));
  const noMetrics = () => (mx.err && !mx.samples.length ? h('div', { class: 'card warn', style: 'margin-bottom:10px' }, 'No usage data: ' + mx.err.split('\n')[0] + ' - the cluster needs metrics-server (e.g. `kubectl top nodes` must work).') : null);

  const podReq = (p) => {
    let cpu = 0; let mem = 0; let cpuL = 0; let memL = 0;
    for (const c of (p.spec || {}).containers || []) { const r = (c.resources || {}).requests || {}; const l = (c.resources || {}).limits || {}; cpu += KD.cpu(r.cpu); mem += KD.mem(r.memory); cpuL += KD.cpu(l.cpu); memL += KD.mem(l.memory); }
    return { cpu, mem, cpuL, memL };
  };
  const active = (p) => !['Succeeded', 'Failed'].includes((p.status || {}).phase);

  // ───────────── cluster overview graphs (called from the Overview page) ─────────────
  KD.overviewCharts = (c, ov) => {
    const nodes = ov.nodes; const pods = ov.pods.filter(active);
    let aCpu = 0; let aMem = 0; let aPods = 0;
    for (const n of nodes) { const al = (n.status || {}).allocatable || {}; aCpu += KD.cpu(al.cpu); aMem += KD.mem(al.memory); aPods += parseInt(al.pods, 10) || 0; }
    let rCpu = 0; let rMem = 0;
    for (const p of pods) { const r = podReq(p); rCpu += r.cpu; rMem += r.mem; }
    const running = ov.pods.filter((p) => (p.status || {}).phase === 'Running').length;
    const l = mx.latest();
    let uCpu = null; let uMem = null;
    if (l) { uCpu = l.cpu; uMem = l.mem; }
    else { const v = Object.values(ov.top || {}); if (v.length) { uCpu = v.reduce((a, n) => a + KD.cpu(n.cpu), 0); uMem = v.reduce((a, n) => a + KD.mem(n.mem), 0); } }

    c.append(h('h2', {}, 'Capacity'));
    c.append(KD.gauge('Pods', { use: running, useLabel: 'running', req: pods.length, reqLabel: 'scheduled', alloc: aPods, allocLabel: 'max pods', fmt: (v) => String(Math.round(v)) }));
    c.append(KD.gauge('CPU', { use: uCpu, useLabel: 'used', req: rCpu, reqLabel: 'requested', alloc: aCpu, fmt: KD.fmtCpu }));
    c.append(KD.gauge('Memory', { use: uMem, useLabel: 'used', req: rMem, reqLabel: 'requested', alloc: aMem, fmt: KD.fmtMem }));
    c.append(h('div', { class: 'dim', style: 'margin-bottom:6px' }, 'Solid bar = actual usage (or running pods); light bar = requested/scheduled; track = what the nodes can allocate.'));

    c.append(h('h2', {}, 'Usage over time'));
    c.append(rangeBar());
    const nm = noMetrics(); if (nm) c.append(nm);
    c.append(chartCard('CPU used (cluster total)', 'bars turn amber > 75% and red > 90% of allocatable', KD.tsChart(mx.series((s) => s.cpu), { fmt: KD.fmtCpu, max: aCpu, lines: [{ label: 'requested', value: rCpu, color: '#3fb950' }] })));
    c.append(chartCard('Memory used (cluster total)', '', KD.tsChart(mx.series((s) => s.mem), { fmt: KD.fmtMem, max: aMem, lines: [{ label: 'requested', value: rMem, color: '#3fb950' }], color: '#a371f7' })));
    c.append(chartCard('Pods reporting metrics', `max schedulable: ${aPods}`, KD.tsChart(mx.series((s) => s.podCount), { fmt: (v) => String(Math.round(v)), max: aPods, color: '#39c5cf' })));
  };

  // ───────────── cached lists for node/pod metric views ─────────────
  const cache = { nodes: null, pods: null, at: 0, busy: false, key: null, err: null };
  async function ensure() {
    if (cache.key !== mx.key) { cache.nodes = cache.pods = null; cache.at = 0; cache.key = mx.key; cache.err = null; }
    if (cache.busy || Date.now() - cache.at < 30000 || !S.cur) return;
    cache.busy = true; const k = cache.key;
    try {
      const [n, p] = await Promise.all([
        invoke('kget', { target: tgt(), resource: 'nodes', namespace: '', selector: null }),
        invoke('kget', { target: tgt(), resource: 'pods', namespace: '', selector: null }),
      ]);
      if (cache.key === k) { cache.nodes = n.items; cache.pods = p.items; cache.at = Date.now(); cache.err = null; }
    } catch (e) { cache.err = String(e && e.message ? e.message : e); cache.at = Date.now(); }
    cache.busy = false;
    if (MVIEWS.includes(S.view)) rerender();
  }

  // ───────────── Node metrics view ─────────────
  KD.mnodes = function (c) {
    ensure();
    c.append(h('h2', {}, 'Node metrics'));
    c.append(rangeBar());
    const nm = noMetrics(); if (nm) c.append(nm);
    if (!cache.nodes) { c.append(h('div', { class: 'dim' }, cache.err || 'Loading nodes…')); return; }
    const perNode = {};
    for (const p of cache.pods || []) {
      if (!active(p) || !(p.spec || {}).nodeName) continue;
      const o = (perNode[p.spec.nodeName] = perNode[p.spec.nodeName] || { pods: 0, cpu: 0, mem: 0 }); const r = podReq(p);
      o.pods++; o.cpu += r.cpu; o.mem += r.mem;
    }
    const l = mx.latest();
    const rows = cache.nodes.map((n) => {
      const al = (n.status || {}).allocatable || {}; const lb = (n.metadata || {}).labels || {}; const u = (l && l.nodes[n.metadata.name]) || null; const pn = perNode[n.metadata.name] || { pods: 0, cpu: 0, mem: 0 };
      return { n, name: n.metadata.name, aCpu: KD.cpu(al.cpu), aMem: KD.mem(al.memory), aPods: parseInt(al.pods, 10) || 110, u, pn, zone: lb['topology.kubernetes.io/zone'] || '', type: lb['node.kubernetes.io/instance-type'] || '' };
    }).sort((a, b) => ((b.u && b.u.cpuPct) || 0) - ((a.u && a.u.cpuPct) || 0));
    const totalPods = rows.reduce((a, r) => a + r.pn.pods, 0); const maxPods = rows.reduce((a, r) => a + r.aPods, 0);
    c.append(h('div', { class: 'cards' },
      h('div', { class: 'card' }, h('div', { class: 'n' }, rows.length), h('div', { class: 'l' }, 'Nodes')),
      h('div', { class: 'card' }, h('div', { class: 'n' }, `${totalPods}/${maxPods}`), h('div', { class: 'l' }, 'Pods running vs max')),
      h('div', { class: 'card' }, h('div', { class: 'n' }, l ? KD.pct(Math.max(...Object.values(l.nodes).map((x) => x.cpuPct), 0)) : '–'), h('div', { class: 'l' }, 'Hottest node CPU')),
      h('div', { class: 'card' }, h('div', { class: 'n' }, l ? KD.pct(Math.max(...Object.values(l.nodes).map((x) => x.memPct), 0)) : '–'), h('div', { class: 'l' }, 'Hottest node memory'))));
    c.append(h('table', {}, h('thead', {}, h('tr', {}, ['Node', 'Zone', 'Pods (running/max)', 'CPU used', 'CPU requested', 'Mem used', 'Mem requested'].map((x) => h('th', {}, x)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, r.name), h('td', { class: 'dim' }, r.zone),
        h('td', {}, KD.bar((100 * r.pn.pods) / r.aPods, r.pn.pods / r.aPods > 0.85 ? 'warn' : ''), ` ${r.pn.pods}/${r.aPods}`),
        h('td', {}, r.u ? [KD.bar(r.u.cpuPct, r.u.cpuPct > 85 ? 'warn' : ''), ' ' + KD.pct(r.u.cpuPct)] : '–'),
        h('td', {}, KD.pct((100 * r.pn.cpu) / (r.aCpu || 1))),
        h('td', {}, r.u ? [KD.bar(r.u.memPct, r.u.memPct > 85 ? 'warn' : ''), ' ' + KD.pct(r.u.memPct)] : '–'),
        h('td', {}, KD.pct((100 * r.pn.mem) / (r.aMem || 1))))))));
    c.append(h('h2', {}, 'Per-node usage over time (% of allocatable)'));
    const grid = h('div', { style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:12px' });
    for (const r of rows) {
      const card = h('div', { class: 'card' }, h('div', {}, h('b', {}, r.name), h('span', { class: 'dim' }, `  ${r.type} ${r.zone} · pods ${r.pn.pods}/${r.aPods}`)));
      const pct = (v) => Math.round(v) + '%';
      card.append(h('div', { class: 'dim', style: 'margin-top:4px' }, 'CPU'),
        KD.tsChart(mx.series((s) => (s.nodes[r.name] ? s.nodes[r.name].cpuPct : null)), { fmt: pct, max: 100, height: 100, lines: [{ label: 'requested', value: (100 * r.pn.cpu) / (r.aCpu || 1), color: '#3fb950' }] }),
        h('div', { class: 'dim' }, 'Memory'),
        KD.tsChart(mx.series((s) => (s.nodes[r.name] ? s.nodes[r.name].memPct : null)), { fmt: pct, max: 100, height: 100, color: '#a371f7', lines: [{ label: 'requested', value: (100 * r.pn.mem) / (r.aMem || 1), color: '#3fb950' }] }));
      grid.append(card);
    }
    c.append(grid);
  };

  // ───────────── Pod metrics view ─────────────
  const P = { ns: '', sort: 'cpu', n: 25, sel: null };
  KD.mpods = function (c) {
    ensure();
    c.append(h('h2', {}, 'Pod metrics'));
    c.append(rangeBar());
    const nm = noMetrics(); if (nm) c.append(nm);
    const l = mx.latest();
    if (!l) { if (!mx.err) c.append(h('div', { class: 'dim' }, 'Collecting samples…')); return; }
    const info = {};
    for (const p of cache.pods || []) info[p.metadata.namespace + '/' + p.metadata.name] = podReq(p);
    const nsSel = h('select', { onchange: (e) => { P.ns = e.target.value; P.sel = null; rerender(); } }, h('option', { value: '' }, 'All namespaces'),
      Object.keys(l.ns).sort().map((n) => h('option', { value: n, ...(n === P.ns ? { selected: true } : {}) }, n)));
    const sortSel = h('select', { onchange: (e) => { P.sort = e.target.value; rerender(); } }, [['cpu', 'Sort by CPU'], ['mem', 'Sort by memory']].map(([v, t]) => h('option', { value: v, ...(v === P.sort ? { selected: true } : {}) }, t)));
    const nSel = h('select', { onchange: (e) => { P.n = parseInt(e.target.value, 10); rerender(); } }, [10, 25, 50, 100].map((v) => h('option', { value: v, ...(v === P.n ? { selected: true } : {}) }, 'top ' + v)));
    c.append(h('div', { class: 'toolbar', style: 'border:0;padding:0 0 8px' }, nsSel, sortSel, nSel));

    // ----- chart target: selected pod > namespace > cluster pods -----
    const sel = P.sel && l.pods[P.sel] ? P.sel : null;
    let title; let cpuPts; let memPts; let cpuLines = []; let memLines = [];
    if (sel) {
      title = 'Pod ' + sel; const r = info[sel] || {};
      cpuPts = mx.series((s) => (s.pods[sel] ? s.pods[sel].cpu : null)); memPts = mx.series((s) => (s.pods[sel] ? s.pods[sel].mem : null));
      cpuLines = [{ label: 'request', value: r.cpu, color: '#3fb950' }, { label: 'limit', value: r.cpuL, color: '#f85149' }];
      memLines = [{ label: 'request', value: r.mem, color: '#3fb950' }, { label: 'limit', value: r.memL, color: '#f85149' }];
    } else if (P.ns) {
      title = 'Namespace ' + P.ns + ' (total)';
      cpuPts = mx.series((s) => (s.ns[P.ns] ? s.ns[P.ns].cpu : null)); memPts = mx.series((s) => (s.ns[P.ns] ? s.ns[P.ns].mem : null));
      let rc = 0; let rm = 0; for (const [k, v] of Object.entries(info)) if (k.startsWith(P.ns + '/')) { rc += v.cpu; rm += v.mem; }
      cpuLines = [{ label: 'requests', value: rc, color: '#3fb950' }]; memLines = [{ label: 'requests', value: rm, color: '#3fb950' }];
    } else {
      title = 'All pods (total)';
      cpuPts = mx.series((s) => Object.values(s.ns).reduce((a, x) => a + x.cpu, 0)); memPts = mx.series((s) => Object.values(s.ns).reduce((a, x) => a + x.mem, 0));
    }
    c.append(h('div', { class: 'dim', style: 'margin-bottom:6px' }, 'Showing: ' + title + (sel ? ' (click another row, or change namespace, to switch)' : ' · click a pod below for its own history')));
    c.append(chartCard('CPU', title, KD.tsChart(cpuPts, { fmt: KD.fmtCpu, lines: cpuLines })));
    c.append(chartCard('Memory', title, KD.tsChart(memPts, { fmt: KD.fmtMem, color: '#a371f7', lines: memLines })));

    // ----- table of current top pods -----
    let rows = Object.entries(l.pods).map(([k, v]) => ({ k, ns: k.split('/')[0], name: k.slice(k.indexOf('/') + 1), ...v })).filter((r) => !P.ns || r.ns === P.ns);
    rows.sort((a, b) => b[P.sort] - a[P.sort]); rows = rows.slice(0, P.n);
    const mc = Math.max(1e-9, ...rows.map((r) => r.cpu)); const mm = Math.max(1, ...rows.map((r) => r.mem));
    c.append(h('h2', {}, `Top pods by ${P.sort === 'cpu' ? 'CPU' : 'memory'} (now)`));
    c.append(h('table', {}, h('thead', {}, h('tr', {}, ['Pod', 'Namespace', 'CPU', 'Memory', 'CPU / request', 'Mem / limit'].map((x) => h('th', {}, x)))),
      h('tbody', {}, rows.map((r) => { const q = info[r.k] || {};
        const cr = q.cpu ? (100 * r.cpu) / q.cpu : null; const ml = q.memL ? (100 * r.mem) / q.memL : null;
        return h('tr', { class: 'row' + (P.sel === r.k ? ' sel' : ''), onclick: () => { P.sel = P.sel === r.k ? null : r.k; rerender(); } },
          h('td', { title: r.name }, r.name), h('td', { class: 'dim' }, r.ns),
          h('td', {}, KD.bar((100 * r.cpu) / mc), ' ' + KD.fmtCpu(r.cpu)), h('td', {}, KD.bar((100 * r.mem) / mm, ''), ' ' + KD.fmtMem(r.mem)),
          h('td', {}, cr === null ? 'no request' : h('span', { class: cr > 120 ? 'warn' : cr < 20 ? 'dim' : '' }, KD.pct(cr))),
          h('td', {}, ml === null ? 'no limit' : h('span', { class: ml > 90 ? 'bad' : ml > 75 ? 'warn' : '' }, KD.pct(ml))));
      }))));
  };

  // ───────────── drawer mini charts ─────────────
  mx.drawer = (kind, ns, name, obj) => {
    const wrap = h('div', { style: 'margin:10px 0' }, h('div', { class: 'dim' }, 'Usage history (since you connected)'));
    if (mx.samples.length < 2) { wrap.append(h('div', { class: 'dim' }, mx.err ? 'No metrics: ' + mx.err.split('\n')[0] : 'Collecting samples…')); return wrap; }
    const pct = (v) => Math.round(v) + '%';
    if (kind === 'node') {
      wrap.append(h('div', { class: 'dim' }, 'CPU %'), KD.tsChart(mx.series((s) => (s.nodes[name] ? s.nodes[name].cpuPct : null)), { fmt: pct, max: 100, height: 90 }),
        h('div', { class: 'dim' }, 'Memory %'), KD.tsChart(mx.series((s) => (s.nodes[name] ? s.nodes[name].memPct : null)), { fmt: pct, max: 100, height: 90, color: '#a371f7' }));
    } else {
      const k = ns + '/' + name; const r = podReq(obj);
      wrap.append(h('div', { class: 'dim' }, 'CPU'), KD.tsChart(mx.series((s) => (s.pods[k] ? s.pods[k].cpu : null)), { fmt: KD.fmtCpu, height: 90, lines: [{ label: 'request', value: r.cpu, color: '#3fb950' }, { label: 'limit', value: r.cpuL, color: '#f85149' }] }),
        h('div', { class: 'dim' }, 'Memory'), KD.tsChart(mx.series((s) => (s.pods[k] ? s.pods[k].mem : null)), { fmt: KD.fmtMem, height: 90, color: '#a371f7', lines: [{ label: 'request', value: r.mem, color: '#3fb950' }, { label: 'limit', value: r.memL, color: '#f85149' }] }));
    }
    return wrap;
  };
})(window.KD);
