'use strict';
// Cost view (multi-cloud). Sources:
//   - OpenCost / Kubecost via kubectl's API-server proxy (any cloud or on-prem, no cloud credentials)
//   - Rate card (your own $/vCPU-hour, $/GiB-hour; works everywhere, incl. on-prem)
//   - AWS only: Cost Explorer / Pricing via your LOCAL aws CLI (run by the Rust backend)
// Nothing here calls any cloud API directly. Results are cached in memory only.
(function (KD) {
  const store = {};
  const key = () => S.cur.kubeconfig + '|' + S.cur.name;
  const rerender = () => { if (S.view === 'cost') renderContent(); };
  const errMsg = (e) => String(e && e.message ? e.message : e);

  function entry() {
    const k = key();
    if (!store[k]) {
      store[k] = {
        form: { profile: '', region: '', cluster: '', tagKey: 'eks:cluster-name', tagValue: '' }, ce: null, est: null, alloc: null, tab: 'daily', err: null, busy: '',
        provider: 'onprem', detected: '', source: 'opencost', oc: null, ocForm: { namespace: '', service: '', port: '', window: '14d' }, rate: null, unit: null,
        rates: loadRates(),
      };
      const e = store[k];
      Promise.all([
        invoke('cost_info', { target: tgt() }).catch(() => ({})),
        invoke('kget', { target: tgt(), resource: 'nodes', namespace: '', selector: null }).catch(() => ({ items: [] })),
      ]).then(([i, nodes]) => {
        e.form.profile = i.profile || ''; e.form.region = i.region || ''; e.form.cluster = i.cluster || ''; e.form.tagValue = i.cluster || '';
        e.provider = e.detected = KD.detectProvider(nodes.items, i.execCommand, i.server);
        e.source = e.provider === 'aws' ? 'billed' : 'opencost';
        rerender();
      });
    }
    return store[k];
  }

  const RATE_DEFAULT = { cpu: 0.031611, mem: 0.004237, fixed: 0 }; // OpenCost's default custom-pricing rates (rough)
  function loadRates() {
    try { const r = JSON.parse(localStorage.getItem('rates:' + key()) || 'null'); if (r) return { ...RATE_DEFAULT, ...r }; } catch { /* ignore */ }
    return { ...RATE_DEFAULT };
  }
  function saveRates(r) { try { localStorage.setItem('rates:' + key(), JSON.stringify(r)); } catch { /* ignore */ } }
  const ocHelp = 'helm install opencost opencost --repo https://opencost.github.io/opencost-helm-chart \\\n  --namespace opencost --create-namespace\n# OpenCost needs a Prometheus; see https://opencost.io/docs/installation/install';

  // ───── Cost Explorer (AWS only) ─────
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
        complete: priced.length === rows.length, cpHourly: 0.10, cpLabel: 'EKS control plane (standard support)',
      };
      e.unit = e.est.unit;
    } catch (er) { e.err = errMsg(er); }
    e.busy = ''; rerender();
  }


  // ───── Rate card (any provider, incl. on-prem) ─────
  async function loadRate(e) {
    const r = e.rates; saveRates(r);
    e.busy = 'rate'; e.err = null; rerender();
    try {
      const nodes = await invoke('kget', { target: tgt(), resource: 'nodes', namespace: '', selector: null });
      let hourly = 0; let cores = 0; let gib = 0; const np = {};
      const rows = nodes.items.map((n) => {
        const al = (n.status || {}).allocatable || {}; const l = (n.metadata || {}).labels || {};
        const c = KD.cpu(al.cpu); const g = KD.mem(al.memory) / 1073741824;
        const price = c * r.cpu + g * r.mem; hourly += price; cores += c; gib += g; np[n.metadata.name] = price;
        const spot = /spot|preempt/i.test(Object.keys(l).concat(Object.values(l)).join(' ')) && /spot|preemptible/i.test(JSON.stringify(l));
        return { name: n.metadata.name, type: l['node.kubernetes.io/instance-type'] || `${KD.fmtCpu(c)} vCPU / ${g.toFixed(0)} GiB`, price, spot, capacity: spot ? 'SPOT' : 'ON_DEMAND' };
      });
      e.rate = { rows, hourly, errors: [], spot: rows.some((x) => x.spot), complete: true, rateCard: true, cpHourly: (r.fixed || 0) / 730, cpLabel: 'Fixed monthly costs (control plane, LB, storage…)',
        unit: { cpuCoreHr: r.cpu, gibHr: r.mem, cores, gib, nodePrice: np } };
      e.unit = e.rate.unit;
    } catch (er) { e.err = errMsg(er); }
    e.busy = ''; rerender();
  }

  // ───── OpenCost / Kubecost (any cloud, via kubectl API-server proxy) ─────
  function parseOC(data) {
    const days = (data || []).map((day) => {
      const rows = Object.values(day || {}).filter((a) => a && typeof a === 'object');
      const sum = (k) => rows.reduce((a, r) => a + (+r[k] || 0), 0);
      const start = ((rows[0] || {}).start || '').slice(0, 10);
      return { start, rows, total: sum('totalCost'), cpu: sum('cpuCost'), ram: sum('ramCost'), pv: sum('pvCost'), net: sum('networkCost'), lb: sum('loadBalancerCost'), shared: sum('sharedCost'), external: sum('externalCost') };
    }).filter((d) => d.start);
    const byNs = {};
    for (const d of days) for (const r of d.rows) {
      const k = r.name || '?'; const o = (byNs[k] = byNs[k] || { name: k, total: 0, cpu: 0, ram: 0, pv: 0, net: 0 });
      o.total += +r.totalCost || 0; o.cpu += +r.cpuCost || 0; o.ram += +r.ramCost || 0; o.pv += +r.pvCost || 0; o.net += (+r.networkCost || 0) + (+r.loadBalancerCost || 0);
    }
    return { days, byNs: Object.values(byNs).sort((a, b) => b.total - a.total) };
  }
  async function loadOC(e) {
    const f = e.ocForm; e.busy = 'oc'; e.err = null; rerender();
    try {
      const r = await invoke('cost_opencost', { target: tgt(), namespace: f.namespace.trim(), service: f.service.trim(), port: f.port.trim(), window: f.window, aggregate: 'namespace' });
      e.oc = { ...parseOC(r.data), source: r.source, ts: Date.now() };
    } catch (er) { e.err = errMsg(er); e.ocMissing = /not reachable/.test(e.err); }
    e.busy = ''; rerender();
  }
  function renderOC(c, e) {
    const o = e.oc; const days = o.days; const full = days.length > 1 ? days.slice(0, -1) : days; // last bucket is today (partial)
    const avg = full.reduce((a, d) => a + d.total, 0) / Math.max(1, full.length);
    const sum = days.reduce((a, d) => a + d.total, 0);
    const f = e.tab === 'monthly' ? 30.4 : e.tab === 'yearly' ? 365 : 1;
    c.append(h('div', { class: 'cards' },
      card(full.length ? KD.money(full[full.length - 1].total) : '–', 'Last full day'), card(KD.money(sum), `Last ${days.length} days (incl. today)`),
      card(KD.money(avg), 'Average / day'), card(KD.money(avg * 30.4), 'Projected / month'), card(KD.money(avg * 365), 'Projected / year')));
    c.append(h('div', { class: 'toolbar', style: 'border:0;padding:0;margin:6px 0' }, ['daily', 'monthly', 'yearly'].map((t) =>
      h('button', { class: e.tab === t ? 'primary' : '', onclick: () => { e.tab = t; rerender(); } }, t[0].toUpperCase() + t.slice(1)))));
    if (e.tab === 'daily') c.append(KD.barChart(days.map((d) => ({ label: d.start, value: d.total }))));
    else c.append(h('div', { class: 'card warn', style: 'margin:6px 0' }, `${e.tab === 'monthly' ? 'Monthly' : 'Yearly'} figures are PROJECTIONS (average full-day cost × ${f}). OpenCost keeps only a short history by default; for real monthly/yearly history use your provider's billing (e.g. AWS tab) or Kubecost with persistent storage.`));
    const scale = e.tab === 'daily' ? 1 : (f / Math.max(1, days.length));
    c.append(h('h2', {}, e.tab === 'daily' ? `By namespace (last ${days.length} days)` : `By namespace (projected ${e.tab === 'monthly' ? 'per month' : 'per year'})`));
    const top = e.oc.byNs; const tot = top.reduce((a, x) => a + x.total, 0) || 1;
    c.append(h('table', {}, h('thead', {}, h('tr', {}, ['Namespace', 'Total', 'CPU', 'Memory', 'Storage', 'Network/LB', 'Share'].map((x) => h('th', {}, x)))),
      h('tbody', {}, top.map((r) => h('tr', {}, h('td', {}, r.name.replace(/^__(\w+)__$/, '$1 (not allocated)')), h('td', {}, KD.money(r.total * scale)), h('td', {}, KD.money(r.cpu * scale)), h('td', {}, KD.money(r.ram * scale)),
        h('td', {}, KD.money(r.pv * scale)), h('td', {}, KD.money(r.net * scale)), h('td', {}, KD.bar((100 * r.total) / tot), ' ' + KD.pct((100 * r.total) / tot)))))));
    c.append(h('div', { class: 'dim', style: 'margin-top:8px' }, `Source: ${e.oc.source.namespace}/${e.oc.source.service}:${e.oc.source.port}${e.oc.source.path} · fetched ${new Date(e.oc.ts).toLocaleTimeString()} · read through kubectl, no cloud credentials used`));
  }

  const S_src = (e) => (e.source === 'rate' ? e.rate || e.est : e.est || e.rate);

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
      else if (e.est || e.rate) { const x = (S_src(e)); base = (x.hourly + (x.cpHourly || 0)) * 730; source = x.rateCard ? 'rate card estimate (730 h/month)' : 'estimated node cost (730 h/month)'; }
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
    const cp = s.cpHourly || 0; const tot = s.hourly;
    const per = (hr) => [KD.money(hr * 24), KD.money(hr * 730), KD.money(hr * 8760)];
    c.append(h('table', {}, h('thead', {}, h('tr', {}, ['Item', 'Count', '$/hour', 'Daily', 'Monthly', 'Yearly'].map((x) => h('th', {}, x)))),
      h('tbody', {},
        Object.entries(byType).map(([t, v]) => h('tr', {}, h('td', {}, t), h('td', {}, v.n), h('td', {}, v.price === null ? 'n/a' : '$' + v.price.toFixed(4)), per((v.price || 0) * v.n).map((x) => h('td', {}, x)))),
        h('tr', {}, h('td', {}, h('b', {}, 'Nodes total')), h('td', {}, rows.length), h('td', {}, '$' + tot.toFixed(4)), per(tot).map((x) => h('td', {}, h('b', {}, x)))),
        cp > 0 ? h('tr', {}, h('td', {}, s.cpLabel || 'Control plane / fixed costs'), h('td', {}, 1), h('td', {}, '$' + cp.toFixed(4)), per(cp).map((x) => h('td', {}, x))) : null,
        h('tr', {}, h('td', {}, h('b', {}, 'Estimated total')), h('td', {}), h('td', {}, '$' + (tot + cp).toFixed(4)), per(tot + cp).map((x) => h('td', {}, h('b', {}, x)))))));
    c.append(h('div', { class: 'dim', style: 'margin-top:6px' },
      (s.rateCard ? 'Estimate = node vCPU × your CPU rate + node GiB × your memory rate (730 h/month) + fixed costs. Rates are your own assumptions.'
        : 'Estimate = on-demand Linux price × node count (730 h/month). Excludes EBS, data transfer, load balancers, NAT, and any Savings Plans / RI / Spot discounts.') +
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

  const PROVIDERS = { aws: 'AWS EKS', azure: 'Azure AKS', gcp: 'Google GKE', digitalocean: 'DigitalOcean DOKS', oci: 'Oracle OKE', linode: 'Linode LKE', hetzner: 'Hetzner', onprem: 'On-prem / other' };

  function awsSection(c, e) {
    const f = e.form;
    const inp = (k, ph) => h('input', { value: f[k], placeholder: ph, oninput: (ev) => { f[k] = ev.target.value.trim(); } });
    const preset = h('select', { onchange: (ev) => { const v = ev.target.value; if (v) { f.tagKey = v; f.tagValue = f.cluster || f.tagValue; } rerender(); } },
      h('option', { value: '' }, 'tag presets…'), ['eks:cluster-name', 'aws:eks:cluster-name', 'karpenter.sh/discovery', 'alpha.eksctl.io/cluster-name'].map((t) => h('option', { value: t }, t)));
    c.append(h('div', { class: 'dim', style: 'margin-bottom:8px' }, 'Uses your local aws CLI (read-only: ce:GetCostAndUsage, pricing:GetProducts). Credentials never leave your machine. Each “Load billed cost” = 2 Cost Explorer requests (≈ $0.02).'));
    c.append(h('div', { class: 'toolbar', style: 'border:0;padding:0 0 8px;align-items:flex-end' },
      field('AWS profile (blank = default)', inp('profile', 'my-sso-profile')), field('Region', inp('region', 'us-east-1')),
      field('Cluster name', inp('cluster', 'my-cluster')), field('Cost tag key', inp('tagKey', 'eks:cluster-name')), field('Tag value', inp('tagValue', 'my-cluster')), preset));
    c.append(h('div', { class: 'toolbar', style: 'border:0;padding:0 0 8px' },
      h('button', { class: 'primary', disabled: !!e.busy, onclick: () => loadCE(e) }, e.busy === 'ce' ? 'Loading…' : 'Load billed cost'),
      h('button', { disabled: !!e.busy, onclick: () => loadEstimate(e) }, e.busy === 'est' ? 'Estimating…' : 'Estimate from nodes (free)'),
      h('button', { disabled: !!e.busy, onclick: () => loadAlloc(e) }, e.busy === 'alloc' ? 'Working…' : 'Allocate by namespace')));
    if (e.ce) { c.append(h('h2', {}, 'Billed cost (Cost Explorer)')); renderBilled(c, e); }
    if (e.est) { c.append(h('h2', {}, 'Estimated cost from current nodes')); renderEstimate(c, e); }
  }

  function ocSection(c, e) {
    const f = e.ocForm;
    const inp = (k, ph) => h('input', { value: f[k], placeholder: ph, oninput: (ev) => { f[k] = ev.target.value; } });
    c.append(h('div', { class: 'dim', style: 'margin-bottom:8px' }, 'Reads OpenCost / Kubecost running in the cluster through kubectl (API-server service proxy). Works on EKS, AKS, GKE, DOKS, OKE and on-prem. No cloud credentials or extra permissions beyond Kubernetes RBAC for services/proxy.'));
    c.append(h('div', { class: 'toolbar', style: 'border:0;padding:0 0 8px;align-items:flex-end' },
      field('Namespace (blank = auto-detect)', inp('namespace', 'opencost')), field('Service', inp('service', 'opencost')), field('Port', inp('port', '9003')),
      field('Window', h('select', { onchange: (ev) => { f.window = ev.target.value; } }, ['7d', '14d', '30d', '60d'].map((w) => h('option', { value: w, ...(w === f.window ? { selected: true } : {}) }, w)))),
      h('button', { class: 'primary', disabled: !!e.busy, onclick: () => loadOC(e) }, e.busy === 'oc' ? 'Loading…' : 'Load from OpenCost / Kubecost')));
    if (e.ocMissing && e.err) c.append(KD.codeBlock(ocHelp, 'Not installed? Install OpenCost (free, CNCF) - then click Load again'));
    if (e.oc) renderOC(c, e);
    else if (!e.err) c.append(h('div', { class: 'dim' }, 'No OpenCost/Kubecost? Use the “Rate card” source for an estimate from your own prices.'));
  }

  function rateSection(c, e) {
    const r = e.rates;
    const num = (k, label, step) => field(label, h('input', { type: 'number', min: '0', step: step || 'any', value: r[k], oninput: (ev) => { r[k] = Math.max(0, parseFloat(ev.target.value) || 0); } }));
    c.append(h('div', { class: 'dim', style: 'margin-bottom:8px' }, 'Works for any cluster, including on-prem. Enter what a vCPU-hour and a GiB-hour cost you (e.g. from your instance price ÷ size, or hardware amortization). Defaults are OpenCost’s generic rates - replace them with your own. Saved locally on this machine.'));
    c.append(h('div', { class: 'toolbar', style: 'border:0;padding:0 0 8px;align-items:flex-end' },
      num('cpu', '$ per vCPU-hour'), num('mem', '$ per GiB-hour'), num('fixed', '$ fixed per month (control plane, LBs…)'),
      h('button', { class: 'primary', disabled: !!e.busy, onclick: () => loadRate(e) }, e.busy === 'rate' ? 'Calculating…' : 'Calculate'),
      h('button', { disabled: !!e.busy || !e.rate, onclick: () => loadAlloc(e) }, 'Allocate by namespace')));
    if (e.rate) renderEstimate(c, { est: e.rate });
  }

  KD.cost = function (c) {
    const e = entry();
    c.append(h('h2', {}, 'Cluster cost'));
    const sel = h('select', { onchange: (ev) => { e.provider = ev.target.value; if (e.provider !== 'aws' && e.source === 'billed') e.source = 'opencost'; rerender(); } },
      Object.entries(PROVIDERS).map(([k, v]) => h('option', { value: k, ...(k === e.provider ? { selected: true } : {}) }, v)));
    const srcs = [...(e.provider === 'aws' ? [['billed', 'AWS billed cost']] : []), ['opencost', 'OpenCost / Kubecost'], ['rate', 'Rate card']];
    c.append(h('div', { class: 'toolbar', style: 'border:0;padding:0 0 8px' },
      h('span', { class: 'dim' }, 'Platform' + (e.detected ? ` (detected: ${PROVIDERS[e.detected]})` : '') + ':'), sel,
      h('div', { style: 'width:16px' }), srcs.map(([k, label]) => h('button', { class: e.source === k ? 'primary' : '', onclick: () => { e.source = k; e.err = null; e.tab = k === 'billed' ? 'daily' : e.tab; rerender(); } }, label))));
    if (e.provider !== 'aws' && e.provider !== 'onprem') c.append(h('div', { class: 'dim', style: 'margin-bottom:8px' }, `Native ${PROVIDERS[e.provider]} billing is not built in. OpenCost reads real usage × your provider's public prices; use the Rate card to apply your negotiated prices.`));
    if (e.err) c.append(h('div', { class: 'card bad', style: 'white-space:pre-wrap;margin-bottom:8px' }, e.err,
      /AccessDenied|not authorized/i.test(e.err) ? '\n\nYour role needs ce:GetCostAndUsage (billed cost) or pricing:GetProducts (estimate).' : '',
      /expired|SSO|token|login/i.test(e.err) ? '\n\nSession may have expired: re-authenticate with your cloud CLI (AWS: “aws sso login --profile …”).' : ''));
    if (e.source === 'billed') awsSection(c, e);
    else if (e.source === 'opencost') ocSection(c, e);
    else rateSection(c, e);
    if (e.alloc) { c.append(h('h2', {}, 'Cost by namespace (estimated from requests)')); renderAlloc(c, e); }
  };

  KD._t = { entry, loadOC, loadRate, parseOC }; // exposed for tests

  // Used by the optimizer to price waste (null until an estimate has been loaded).
  KD.unitPrices = () => { const e = S.cur && store[key()]; return e && e.unit ? e.unit : null; };
})(window.KD);
