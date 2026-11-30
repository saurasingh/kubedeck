'use strict';
// Cost view. Billed numbers come from `aws ce get-cost-and-usage` run by your LOCAL aws CLI (via the Rust backend).
// Nothing here calls AWS directly. Results are cached in memory only (never written to disk).
(function (KD) {
  const store = {};
  const key = () => S.cur.kubeconfig + '|' + S.cur.name;
  const rerender = () => { if (S.view === 'cost') renderContent(); };
  const errMsg = (e) => String(e && e.message ? e.message : e);

  function entry() {
    const k = key();
    if (!store[k]) {
      store[k] = { form: { profile: '', region: '', cluster: '', tagKey: 'eks:cluster-name', tagValue: '' }, ce: null, est: null, alloc: null, tab: 'daily', err: null, busy: '' };
      const e = store[k];
      invoke('cost_info', { target: tgt() }).then((i) => {
        e.form.profile = i.profile || ''; e.form.region = i.region || ''; e.form.cluster = i.cluster || ''; e.form.tagValue = i.cluster || '';
        rerender();
      }).catch(() => {});
    }
    return store[k];
  }

  // ───── Cost Explorer ─────
  function parseCE(r) {
    return (r.ResultsByTime || []).map((p) => {
      const by = {}; let t = 0;
      for (const g of p.Groups || []) {
        const a = parseFloat(((g.Metrics || {}).UnblendedCost || {}).Amount) || 0;
        by[g.Keys[0]] = (by[g.Keys[0]] || 0) + a; t += a;
      }
      return { start: p.TimePeriod.Start, total: t, by, estimated: !!p.Estimated };
    });
  }
  async function loadCE(e) {
    const f = e.form;
    if (!f.tagKey || !f.tagValue) return toast('Enter the tag key and value (usually eks:cluster-name = your cluster name)', true);
    e.busy = 'ce'; e.err = null; rerender();
    const today = new Date(); const end = KD.iso(KD.addDays(today, 1));
    const dStart = KD.iso(KD.addDays(today, -29));
    const mStart = KD.iso(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 11, 1)));
    const q = (start, granularity) => invoke('cost_query', { profile: f.profile, tagKey: f.tagKey, tagValue: f.tagValue, start, end, granularity });
    try {
      const [d, m] = await Promise.all([q(dStart, 'DAILY'), q(mStart, 'MONTHLY')]);
      e.ce = { daily: parseCE(d), monthly: parseCE(m), ts: Date.now() };
    } catch (er) { e.err = errMsg(er); }
    e.busy = ''; rerender();
  }

  // ───── Estimate from nodes ─────
  async function loadEstimate(e) {
    const f = e.form;
    if (!f.region) return toast('Enter the AWS region', true);
    e.busy = 'est'; e.err = null; rerender();
    try {
      const [r, nodes] = await Promise.all([
        invoke('cost_prices', { target: tgt(), profile: f.profile, region: f.region }),
        invoke('kget', { target: tgt(), resource: 'nodes', namespace: '', selector: null }),
      ]);
      let cores = 0; let gib = 0; let hourly = 0;
      const rows = r.nodes.map((n) => {
        const price = r.prices[n.type];
        const k = nodes.items.find((x) => x.metadata.name === n.name);
        const al = (k && k.status && k.status.allocatable) || {};
        cores += KD.cpu(al.cpu); gib += KD.mem(al.memory) / 1073741824;
        if (typeof price === 'number') hourly += price;
        return { ...n, price: typeof price === 'number' ? price : null, spot: n.capacity === 'SPOT' };
      });
      const priced = rows.filter((x) => x.price !== null);
      e.est = {
        rows, hourly, errors: r.errors, spot: rows.some((x) => x.spot),
        unit: { cpuCoreHr: cores ? 0.5 * hourly / cores : 0, gibHr: gib ? 0.5 * hourly / gib : 0, cores, gib, nodePrice: Object.fromEntries(rows.map((x) => [x.name, x.price])) },
        complete: priced.length === rows.length,
      };
    } catch (er) { e.err = errMsg(er); }
    e.busy = ''; rerender();
  }

  // ───── Namespace allocation (by resource requests) ─────
  async function loadAlloc(e) {
    e.busy = 'alloc'; e.err = null; rerender();
    try {
      const [nodes, pods] = await Promise.all([
        invoke('kget', { target: tgt(), resource: 'nodes', namespace: '', selector: null }),
        invoke('kget', { target: tgt(), resource: 'pods', namespace: '', selector: null }),
      ]);
      let aCpu = 0; let aMem = 0;
      for (const n of nodes.items) { const al = (n.status || {}).allocatable || {}; aCpu += KD.cpu(al.cpu); aMem += KD.mem(al.memory); }
      const per = {};
      for (const p of pods.items) {
        if (['Succeeded', 'Failed'].includes((p.status || {}).phase)) continue;
        const ns = p.metadata.namespace; per[ns] = per[ns] || { cpu: 0, mem: 0, pods: 0 }; per[ns].pods++;
        for (const c of (p.spec || {}).containers || []) { const rq = (c.resources || {}).requests || {}; per[ns].cpu += KD.cpu(rq.cpu); per[ns].mem += KD.mem(rq.memory); }
      }
      let base = null; let source = '';
      if (e.ce) { base = e.ce.daily.reduce((a, d) => a + d.total, 0) * (30 / Math.max(1, e.ce.daily.length)); source = 'billed (last 30 days, tagged resources)'; }
      else if (e.est) { base = e.est.hourly * 730; source = 'estimated node cost (730 h/month)'; }
      const rows = Object.entries(per).map(([ns, v]) => ({ ns, ...v, share: 0.5 * (aCpu ? v.cpu / aCpu : 0) + 0.5 * (aMem ? v.mem / aMem : 0) })).sort((a, b) => b.share - a.share);
      e.alloc = { rows, base, source, idle: Math.max(0, 1 - rows.reduce((a, r) => a + r.share, 0)) };
    } catch (er) { e.err = errMsg(er); }
    e.busy = ''; rerender();
  }

  // ───── rendering ─────
  const card = (n, l, cls) => h('div', { class: 'card' }, h('div', { class: 'n ' + (cls || '') }, n), h('div', { class: 'l' }, l));
  const field = (label, el) => h('label', { class: 'dim', style: 'display:flex;flex-direction:column;gap:2px' }, label, el);

  function serviceTable(buckets) {
    const tot = {}; let all = 0;
    for (const b of buckets) for (const [s, v] of Object.entries(b.by)) { tot[s] = (tot[s] || 0) + v; all += v; }
    const rows = Object.entries(tot).sort((a, b) => b[1] - a[1]).filter((x) => x[1] > 0.005);
    return h('table', {}, h('thead', {}, h('tr', {}, ['Service', 'Cost', 'Share'].map((x) => h('th', {}, x)))),
      h('tbody', {}, rows.map(([s, v]) => h('tr', {}, h('td', {}, s), h('td', {}, KD.money(v)), h('td', {}, KD.bar((100 * v) / (all || 1)), ' ' + KD.pct((100 * v) / (all || 1)))))));
  }
  function periodTable(buckets, label) {
    return h('table', {}, h('thead', {}, h('tr', {}, [label, 'Cost', 'Top service'].map((x) => h('th', {}, x)))),
      h('tbody', {}, [...buckets].reverse().map((b) => {
        const top = Object.entries(b.by).sort((x, y) => y[1] - x[1])[0];
        return h('tr', {}, h('td', {}, b.start + (b.estimated ? ' *' : '')), h('td', {}, KD.money(b.total)), h('td', { class: 'dim' }, top ? `${top[0]} (${KD.money(top[1])})` : ''));
      })));
  }

  function renderBilled(c, e) {
    const d = e.ce.daily; const m = e.ce.monthly;
    const sum = (a) => a.reduce((x, y) => x + y.total, 0);
    const now = new Date(); const dim = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate(); const dom = now.getUTCDate();
    const mtd = m.length ? m[m.length - 1].total : 0;
    const last30 = sum(d); const run = last30 * (365 / Math.max(1, d.length));
    const full = d.length >= 2 ? d[d.length - 2] : null;
    const ytd = m.filter((x) => x.start.startsWith(String(now.getUTCFullYear()))).reduce((a, x) => a + x.total, 0);
    c.append(h('div', { class: 'cards' },
      card(full ? KD.money(full.total) : '–', 'Yesterday'),
      card(KD.money(last30), `Last ${d.length} days`),
      card(KD.money(mtd), 'Month to date'),
      card(KD.money((mtd / Math.max(1, dom)) * dim), 'Projected this month'),
      card(KD.money(sum(m)), 'Last 12 months'),
      card(KD.money(run), 'Annual run-rate (30d × 12)')));
    const tabs = h('div', { class: 'toolbar', style: 'border:0;padding:0;margin:6px 0' }, ['daily', 'monthly', 'yearly'].map((t) =>
      h('button', { class: e.tab === t ? 'primary' : '', onclick: () => { e.tab = t; rerender(); } }, t[0].toUpperCase() + t.slice(1))));
    c.append(tabs);
    if (e.tab === 'daily') {
      c.append(KD.barChart(d.map((x) => ({ label: x.start, value: x.total }))), h('h2', {}, 'By service (last ' + d.length + ' days)'), serviceTable(d), h('h2', {}, 'Per day'), periodTable(d, 'Day'));
    } else if (e.tab === 'monthly') {
      c.append(KD.barChart(m.map((x) => ({ label: x.start.slice(0, 7), value: x.total })), { color: '#3fb950' }), h('h2', {}, 'By service (last 12 months)'), serviceTable(m), h('h2', {}, 'Per month'), periodTable(m.map((x) => ({ ...x, start: x.start.slice(0, 7) })), 'Month'));
    } else {
      c.append(h('div', { class: 'cards' }, card(KD.money(sum(m)), 'Trailing 12 months'), card(KD.money(ytd), `Year to date (${now.getUTCFullYear()})`), card(KD.money(run), 'Projected next 12 months at current rate')),
        h('h2', {}, 'By service (trailing 12 months)'), serviceTable(m));
    }
    c.append(h('div', { class: 'dim', style: 'margin-top:8px' }, `Fetched ${new Date(e.ce.ts).toLocaleTimeString()} · * = AWS marks the period as estimated · includes only resources carrying tag ${e.form.tagKey}=${e.form.tagValue}`));
    if (sum(m) === 0) c.append(h('div', { class: 'card warn', style: 'margin-top:8px' }, 'All zeros: the tag is probably not activated as a cost-allocation tag. In the AWS Billing console → Cost allocation tags, activate it (it takes up to 24 h to appear), or try another tag key above.'));
  }

  function renderEstimate(c, e) {
    const s = e.est; const rows = s.rows;
    const byType = {};
    for (const r of rows) { const k = r.type + (r.spot ? ' (spot)' : ''); byType[k] = byType[k] || { n: 0, price: r.price }; byType[k].n++; }
    const cp = 0.10; const tot = s.hourly;
    const per = (hr) => [KD.money(hr * 24), KD.money(hr * 730), KD.money(hr * 8760)];
    c.append(h('table', {}, h('thead', {}, h('tr', {}, ['Item', 'Count', '$/hour', 'Daily', 'Monthly', 'Yearly'].map((x) => h('th', {}, x)))),
      h('tbody', {},
        Object.entries(byType).map(([t, v]) => h('tr', {}, h('td', {}, t), h('td', {}, v.n), h('td', {}, v.price === null ? 'n/a' : '$' + v.price.toFixed(4)), per((v.price || 0) * v.n).map((x) => h('td', {}, x)))),
        h('tr', {}, h('td', {}, h('b', {}, 'Nodes total')), h('td', {}, rows.length), h('td', {}, '$' + tot.toFixed(4)), per(tot).map((x) => h('td', {}, h('b', {}, x)))),
        h('tr', {}, h('td', {}, 'EKS control plane (standard support)'), h('td', {}, 1), h('td', {}, '$' + cp.toFixed(4)), per(cp).map((x) => h('td', {}, x))),
        h('tr', {}, h('td', {}, h('b', {}, 'Estimated total')), h('td', {}), h('td', {}, '$' + (tot + cp).toFixed(4)), per(tot + cp).map((x) => h('td', {}, h('b', {}, x)))))));
    c.append(h('div', { class: 'dim', style: 'margin-top:6px' },
      'Estimate = on-demand Linux price × node count (730 h/month). Excludes EBS, data transfer, load balancers, NAT, and any Savings Plans / RI / Spot discounts.' +
      (s.spot ? ' Spot nodes are priced at on-demand (upper bound).' : '') + (s.complete ? '' : ' Some instance types had no price (see below).')));
    for (const er of s.errors) c.append(h('div', { class: 'warn' }, '⚠ ' + er));
  }

  function renderAlloc(c, e) {
    const a = e.alloc;
    c.append(h('div', { class: 'dim' }, a.base === null
      ? 'Showing resource shares only. Load billed cost or the estimate first to convert shares into dollars.'
      : `Allocating ${KD.money(a.base)}/month · basis: ${a.source}. Shares = 50% CPU requests + 50% memory requests vs. node allocatable.`));
    c.append(h('table', {}, h('thead', {}, h('tr', {}, ['Namespace', 'Pods', 'CPU req', 'Mem req', 'Share', 'Monthly $'].map((x) => h('th', {}, x)))),
      h('tbody', {}, a.rows.map((r) => h('tr', {}, h('td', {}, r.ns), h('td', {}, r.pods), h('td', {}, KD.fmtCpu(r.cpu)), h('td', {}, KD.fmtMem(r.mem)),
        h('td', {}, KD.bar(r.share * 100), ' ' + (r.share * 100).toFixed(1) + '%'), h('td', {}, a.base === null ? '–' : KD.money(r.share * a.base)))),
        h('tr', {}, h('td', {}, h('i', {}, 'Idle / unrequested capacity')), h('td'), h('td'), h('td'), h('td', {}, KD.bar(a.idle * 100, 'warn'), ' ' + (a.idle * 100).toFixed(1) + '%'), h('td', {}, a.base === null ? '–' : KD.money(a.idle * a.base))))));
  }

  KD.cost = function (c) {
    const e = entry(); const f = e.form;
    const inp = (k, ph) => h('input', { value: f[k], placeholder: ph, oninput: (ev) => { f[k] = ev.target.value.trim(); } });
    const preset = h('select', { onchange: (ev) => { const v = ev.target.value; if (v) { f.tagKey = v; f.tagValue = f.cluster || f.tagValue; } rerender(); } },
      h('option', { value: '' }, 'tag presets…'), ['eks:cluster-name', 'aws:eks:cluster-name', 'karpenter.sh/discovery', 'alpha.eksctl.io/cluster-name'].map((t) => h('option', { value: t }, t)));
    c.append(h('h2', {}, 'Cluster cost'));
    c.append(h('div', { class: 'dim', style: 'margin-bottom:8px' }, 'Uses your local aws CLI (read-only: ce:GetCostAndUsage, pricing:GetProducts). Credentials never leave your machine. Each “Load billed cost” = 2 Cost Explorer requests (≈ $0.02).'));
    c.append(h('div', { class: 'toolbar', style: 'border:0;padding:0 0 8px;align-items:flex-end' },
      field('AWS profile (blank = default)', inp('profile', 'my-sso-profile')), field('Region', inp('region', 'us-east-1')),
      field('Cluster name', inp('cluster', 'my-cluster')), field('Cost tag key', inp('tagKey', 'eks:cluster-name')), field('Tag value', inp('tagValue', 'my-cluster')), preset));
    c.append(h('div', { class: 'toolbar', style: 'border:0;padding:0 0 8px' },
      h('button', { class: 'primary', disabled: !!e.busy, onclick: () => loadCE(e) }, e.busy === 'ce' ? 'Loading…' : 'Load billed cost'),
      h('button', { disabled: !!e.busy, onclick: () => loadEstimate(e) }, e.busy === 'est' ? 'Estimating…' : 'Estimate from nodes (free)'),
      h('button', { disabled: !!e.busy, onclick: () => loadAlloc(e) }, e.busy === 'alloc' ? 'Working…' : 'Allocate by namespace')));
    if (e.err) c.append(h('div', { class: 'card bad', style: 'white-space:pre-wrap;margin-bottom:8px' }, e.err,
      /AccessDenied|not authorized/i.test(e.err) ? '\n\nYour role needs ce:GetCostAndUsage (billed cost) or pricing:GetProducts (estimate).' : '',
      /expired|SSO|token|login/i.test(e.err) ? '\n\nSession may have expired: run “aws sso login --profile …” (Clusters page has a button).' : ''));
    if (e.ce) { c.append(h('h2', {}, 'Billed cost (Cost Explorer)')); renderBilled(c, e); }
    if (e.est) { c.append(h('h2', {}, 'Estimated cost from current nodes')); renderEstimate(c, e); }
    if (e.alloc) { c.append(h('h2', {}, 'Cost by namespace (estimated)')); renderAlloc(c, e); }
    if (!e.ce && !e.est && !e.alloc && !e.err) c.append(h('div', { class: 'dim' }, 'Pick a source above. Billed cost shows real spend per day / month / year; the node estimate needs no billing permissions.'));
  };

  // Used by the optimizer to price waste (null until an estimate has been loaded).
  KD.unitPrices = () => { const e = S.cur && store[key()]; return e && e.est ? e.est.unit : null; };
})(window.KD);
