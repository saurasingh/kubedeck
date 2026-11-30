'use strict';
// Shared helpers for the Cost and Optimizer views. Pure functions + DOM builders (no innerHTML).
window.KD = window.KD || {};
(function (KD) {
  KD.cpu = (s) => {
    if (s === undefined || s === null || s === '') return 0;
    s = String(s);
    if (s.endsWith('n')) return parseFloat(s) / 1e9;
    if (s.endsWith('u')) return parseFloat(s) / 1e6;
    if (s.endsWith('m')) return parseFloat(s) / 1000;
    return parseFloat(s) || 0;
  };
  const U = { '': 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, Ki: 1024, Mi: 1048576, Gi: 1073741824, Ti: 1099511627776, m: 0.001 };
  KD.mem = (s) => {
    const m = /^([0-9.]+(?:e[0-9]+)?)([A-Za-z]*)$/.exec(String(s ?? ''));
    return m ? parseFloat(m[1]) * (U[m[2]] ?? 1) : 0;
  };
  KD.fmtCpu = (c) => (c < 1 ? Math.round(c * 1000) + 'm' : c.toFixed(2));
  KD.fmtMem = (b) => (b >= 1073741824 ? (b / 1073741824).toFixed(1) + 'Gi' : Math.round(b / 1048576) + 'Mi');
  KD.money = (n) => '$' + (Math.abs(n) >= 1000 ? Math.round(n).toLocaleString() : n.toFixed(2));
  KD.pct = (n) => (isFinite(n) ? Math.round(n) : 0) + '%';
  KD.stats = (arr) => {
    if (!arr.length) return { mean: 0, sd: 0 };
    const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
    return { mean, sd: Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / arr.length) };
  };
  KD.iso = (d) => d.toISOString().slice(0, 10);
  KD.addDays = (d, n) => new Date(d.getTime() + n * 864e5);

  // Parse `kubectl top` text output.
  KD.parseTopNodes = (txt) => {
    const o = {};
    for (const l of txt.split('\n')) { const p = l.trim().split(/\s+/); if (p.length >= 5) o[p[0]] = { cpu: KD.cpu(p[1]), cpuPct: parseInt(p[2], 10) || 0, mem: KD.mem(p[3]), memPct: parseInt(p[4], 10) || 0 }; }
    return o;
  };
  KD.parseTopPods = (txt) => {
    const o = {};
    for (const l of txt.split('\n')) { const p = l.trim().split(/\s+/); if (p.length >= 4) o[p[0] + '/' + p[1]] = { cpu: KD.cpu(p[2]), mem: KD.mem(p[3]) }; }
    return o;
  };

  // Detect the hosting platform from node providerID (aws://, azure://, gce://, ...) or the kubeconfig exec plugin.
  KD.detectProvider = (nodes, execCmd, server) => {
    const pid = (((nodes || [])[0] || {}).spec || {}).providerID || '';
    const m = /^([a-z0-9-]+):\/\//.exec(pid); const p = m ? m[1] : '';
    const map = { aws: 'aws', azure: 'azure', gce: 'gcp', digitalocean: 'digitalocean', oci: 'oci', linode: 'linode', hcloud: 'hetzner' };
    if (map[p]) return map[p];
    const x = String(execCmd || ''); const sv = String(server || '');
    if (x === 'aws' || x === 'aws-iam-authenticator' || /\.eks\.amazonaws\.com/.test(sv)) return 'aws';
    if (x === 'kubelogin' || /azmk8s\.io/.test(sv)) return 'azure';
    if (x === 'gke-gcloud-auth-plugin') return 'gcp';
    if (x === 'doctl' || /k8s\.ondigitalocean\.com/.test(sv)) return 'digitalocean';
    if (x === 'oci') return 'oci';
    return 'onprem';
  };

  KD.copy = async (text) => {
    try { await navigator.clipboard.writeText(text); toast('Copied'); return; } catch { /* fall through */ }
    const ta = h('textarea', { style: 'position:fixed;left:-9999px' }); ta.value = text; document.body.append(ta); ta.select();
    try { document.execCommand('copy'); toast('Copied'); } catch { toast('Copy failed', true); }
    ta.remove();
  };
  KD.codeBlock = (text, label) => h('div', { style: 'margin:6px 0' },
    h('div', { class: 'toolbar', style: 'border:0;padding:0 0 2px' }, h('span', { class: 'dim' }, label || ''), h('div', { class: 'spacer' }),
      h('button', { onclick: () => KD.copy(text) }, 'Copy')),
    h('pre', { class: 'logbox', style: 'flex:none;max-height:240px;border-radius:6px' }, text));

  KD.bar = (pct, cls) => h('span', { class: 'bar' + (cls ? ' ' + cls : '') }, h('i', { style: `width:${Math.max(0, Math.min(100, pct))}%` }));

  // Simple SVG bar chart. data: [{label, value}]
  KD.barChart = (data, opts) => {
    const W = 860, H = 170, P = 24, ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('width', '100%'); svg.setAttribute('height', H);
    const max = Math.max(1e-9, ...data.map((d) => d.value));
    const bw = (W - 2 * P) / Math.max(1, data.length);
    data.forEach((d, i) => {
      const bh = ((H - 2 * P) * d.value) / max;
      const r = document.createElementNS(ns, 'rect');
      r.setAttribute('x', P + i * bw + 1); r.setAttribute('y', H - P - bh); r.setAttribute('width', Math.max(1, bw - 3)); r.setAttribute('height', Math.max(0, bh));
      r.setAttribute('rx', 2); r.setAttribute('fill', (opts && opts.color) || '#3d8bfd');
      const t = document.createElementNS(ns, 'title'); t.textContent = `${d.label}: ${KD.money(d.value)}`; r.append(t);
      svg.append(r);
      if (data.length <= 14 || i % Math.ceil(data.length / 10) === 0) {
        const tx = document.createElementNS(ns, 'text');
        tx.setAttribute('x', P + i * bw + bw / 2); tx.setAttribute('y', H - 8); tx.setAttribute('text-anchor', 'middle'); tx.setAttribute('font-size', '10'); tx.setAttribute('fill', '#8a92a0');
        tx.textContent = d.label.length > 7 ? d.label.slice(5) : d.label; svg.append(tx);
      }
    });
    const mx = document.createElementNS(ns, 'text');
    mx.setAttribute('x', 4); mx.setAttribute('y', 12); mx.setAttribute('font-size', '10'); mx.setAttribute('fill', '#8a92a0'); mx.textContent = 'max ' + KD.money(max);
    svg.append(mx);
    return svg;
  };
})(window.KD);
