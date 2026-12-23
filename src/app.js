'use strict';
// KubeDeck UI. No frameworks, no remote content. All dynamic text goes through
// textContent / DOM APIs (never innerHTML) so cluster data cannot inject markup.

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

// ───────────── tiny DOM helpers ─────────────
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const $ = (s) => document.querySelector(s);
const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); };

function toast(msg, err) {
  const t = h('div', { class: 't' + (err ? ' err' : '') }, String(msg).slice(0, 800));
  $('#toast').append(t);
  setTimeout(() => t.remove(), err ? 9000 : 4000);
}
const fail = (e) => toast(e && e.message ? e.message : e, true);

function modal(title, body, buttons) {
  return new Promise((resolve) => {
    const root = $('#modal-root');
    const close = (v) => { bg.remove(); resolve(v); };
    const btns = h('div', { class: 'btns' }, buttons.map((b) =>
      h('button', { class: b.cls || '', onclick: () => close(b.value) }, b.label)));
    const bg = h('div', { class: 'modal-bg' }, h('div', { class: 'modal' }, h('h3', {}, title), body, btns));
    root.append(bg);
  });
}
const confirmBox = async (text) =>
  (await modal('Confirm', h('div', {}, text), [
    { label: 'Cancel', value: false },
    { label: 'Confirm', value: true, cls: 'danger' },
  ])) === true;
async function askInput(title, label, def) {
  const inp = h('input', { value: def || '' });
  const r = await modal(title, h('div', {}, h('div', { class: 'dim' }, label), inp), [
    { label: 'Cancel', value: null }, { label: 'OK', value: 'ok', cls: 'primary' },
  ]);
  return r === 'ok' ? inp.value : null;
}

// ───────────── formatting ─────────────
function age(ts) {
  if (!ts) return '';
  const s = Math.max(0, (Date.now() - Date.parse(ts)) / 1000);
  if (s < 90) return Math.floor(s) + 's';
  if (s < 5400) return Math.floor(s / 60) + 'm';
  if (s < 129600) return Math.floor(s / 3600) + 'h';
  return Math.floor(s / 86400) + 'd';
}
const md = (i) => i.metadata || {};
const sp = (i) => i.spec || {};
const st = (i) => i.status || {};
function podReady(i) {
  const cs = st(i).containerStatuses || [];
  return cs.filter((c) => c.ready).length + '/' + (sp(i).containers || []).length;
}
function podStatus(i) {
  if (md(i).deletionTimestamp) return 'Terminating';
  for (const c of st(i).containerStatuses || []) {
    if (c.state && c.state.waiting && c.state.waiting.reason) return c.state.waiting.reason;
    if (c.state && c.state.terminated && c.state.terminated.reason && st(i).phase !== 'Succeeded') return c.state.terminated.reason;
  }
  return st(i).phase || '';
}
const podRestarts = (i) => (st(i).containerStatuses || []).reduce((a, c) => a + (c.restartCount || 0), 0);
function statusClass(s) {
  if (['Running', 'Succeeded', 'Ready', 'Active', 'Bound', 'Complete', 'deployed'].includes(s)) return 'ok';
  if (['Pending', 'ContainerCreating', 'Terminating', 'NotReady', 'Warning'].includes(s)) return 'warn';
  if (!s) return 'dim';
  return /Error|Fail|BackOff|Evicted|Unknown|Crash|ImagePull|OOM/i.test(s) ? 'bad' : 'dim';
}
const nodeReady = (i) => ((st(i).conditions || []).find((c) => c.type === 'Ready') || {}).status === 'True' ? 'Ready' : 'NotReady';
const nodeRoles = (i) => Object.keys(md(i).labels || {}).filter((l) => l.startsWith('node-role.kubernetes.io/')).map((l) => l.split('/')[1]).join(',') || '<none>';
const replicas = (i) => (st(i).readyReplicas || 0) + '/' + (sp(i).replicas ?? 0);
const keys = (o) => Object.keys(o || {}).join(', ');

// ───────────── views ─────────────
const N = (i) => md(i).name;
const NS = (i) => md(i).namespace;
const AGE = (i) => age(md(i).creationTimestamp);
const VIEWS = {
  pods: { title: 'Pods', res: 'pods', ns: true, metrics: 'pods', cols: [['Name', N], ['Namespace', NS], ['Ready', podReady], ['Status', podStatus, true], ['Restarts', podRestarts], ['Node', (i) => sp(i).nodeName], ['Age', AGE]] },
  deployments: { title: 'Deployments', res: 'deployments', ns: true, kind: 'deployment', cols: [['Name', N], ['Namespace', NS], ['Ready', replicas], ['Up-to-date', (i) => st(i).updatedReplicas || 0], ['Available', (i) => st(i).availableReplicas || 0], ['Age', AGE]] },
  statefulsets: { title: 'StatefulSets', res: 'statefulsets', ns: true, kind: 'statefulset', cols: [['Name', N], ['Namespace', NS], ['Ready', replicas], ['Age', AGE]] },
  daemonsets: { title: 'DaemonSets', res: 'daemonsets', ns: true, kind: 'daemonset', cols: [['Name', N], ['Namespace', NS], ['Desired', (i) => st(i).desiredNumberScheduled], ['Ready', (i) => st(i).numberReady], ['Age', AGE]] },
  replicasets: { title: 'ReplicaSets', res: 'replicasets', ns: true, kind: 'replicaset', cols: [['Name', N], ['Namespace', NS], ['Ready', replicas], ['Age', AGE]] },
  jobs: { title: 'Jobs', res: 'jobs', ns: true, kind: 'job', cols: [['Name', N], ['Namespace', NS], ['Completions', (i) => (st(i).succeeded || 0) + '/' + (sp(i).completions ?? 1)], ['Age', AGE]] },
  cronjobs: { title: 'CronJobs', res: 'cronjobs', ns: true, cols: [['Name', N], ['Namespace', NS], ['Schedule', (i) => sp(i).schedule], ['Suspend', (i) => String(!!sp(i).suspend)], ['Last run', (i) => age(st(i).lastScheduleTime)], ['Age', AGE]] },
  services: { title: 'Services', res: 'services', ns: true, cols: [['Name', N], ['Namespace', NS], ['Type', (i) => sp(i).type], ['Cluster IP', (i) => sp(i).clusterIP], ['Ports', (i) => (sp(i).ports || []).map((p) => p.port + '/' + p.protocol).join(', ')], ['Age', AGE]] },
  ingresses: { title: 'Ingresses', res: 'ingresses', ns: true, cols: [['Name', N], ['Namespace', NS], ['Hosts', (i) => (sp(i).rules || []).map((r) => r.host).filter(Boolean).join(', ')], ['Age', AGE]] },
  configmaps: { title: 'ConfigMaps', res: 'configmaps', ns: true, cols: [['Name', N], ['Namespace', NS], ['Keys', (i) => keys(i.data)], ['Age', AGE]] },
  secrets: { title: 'Secrets', res: 'secrets', ns: true, secret: true, cols: [['Name', N], ['Namespace', NS], ['Type', (i) => i.type], ['Keys', (i) => keys(i.data)], ['Age', AGE]] },
  hpa: { title: 'HPAs', res: 'horizontalpodautoscalers', ns: true, cols: [['Name', N], ['Namespace', NS], ['Min', (i) => sp(i).minReplicas], ['Max', (i) => sp(i).maxReplicas], ['Current', (i) => st(i).currentReplicas], ['Age', AGE]] },
  pvc: { title: 'Volume Claims', res: 'persistentvolumeclaims', ns: true, cols: [['Name', N], ['Namespace', NS], ['Status', (i) => st(i).phase, true], ['Capacity', (i) => (st(i).capacity || {}).storage], ['Class', (i) => sp(i).storageClassName], ['Age', AGE]] },
  pv: { title: 'Volumes', res: 'persistentvolumes', ns: false, cols: [['Name', N], ['Capacity', (i) => (sp(i).capacity || {}).storage], ['Status', (i) => st(i).phase, true], ['Claim', (i) => sp(i).claimRef ? sp(i).claimRef.namespace + '/' + sp(i).claimRef.name : ''], ['Age', AGE]] },
  nodes: { title: 'Nodes', res: 'nodes', ns: false, metrics: 'nodes', cols: [['Name', N], ['Status', nodeReady, true], ['Roles', nodeRoles], ['Version', (i) => (st(i).nodeInfo || {}).kubeletVersion], ['Instance', (i) => (md(i).labels || {})['node.kubernetes.io/instance-type']], ['Zone', (i) => (md(i).labels || {})['topology.kubernetes.io/zone']], ['Age', AGE]] },
  namespaces: { title: 'Namespaces', res: 'namespaces', ns: false, cols: [['Name', N], ['Status', (i) => st(i).phase, true], ['Age', AGE]] },
  events: { title: 'Events', res: 'events', ns: true, cols: [['Type', (i) => i.type, true], ['Reason', (i) => i.reason], ['Object', (i) => (i.involvedObject || {}).kind + '/' + (i.involvedObject || {}).name], ['Namespace', NS], ['Message', (i) => i.message], ['Last seen', (i) => age(i.lastTimestamp || i.eventTime || md(i).creationTimestamp)]], sortKey: (i) => -Date.parse(i.lastTimestamp || i.eventTime || md(i).creationTimestamp || 0) },
  helm: { title: 'Helm Releases', res: 'secrets', selector: 'owner=helm', ns: true, secret: true, cols: [['Release', (i) => (md(i).labels || {}).name], ['Namespace', NS], ['Revision', (i) => (md(i).labels || {}).version], ['Status', (i) => (md(i).labels || {}).status, true], ['Updated', (i) => age(md(i).creationTimestamp)]], note: 'Derived from Helm release Secrets (read-only; no helm binary needed).', readonlyRows: true },
  mnodes: { title: 'Node metrics', special: true },
  mpods: { title: 'Pod metrics', special: true },
  cost: { title: 'Cost', special: true },
  advisor: { title: 'Optimizer', special: true },
  crds: { title: 'Custom Resource Definitions', res: 'customresourcedefinitions', ns: false, cols: [['Name', N], ['Group', (i) => sp(i).group], ['Kind', (i) => (sp(i).names || {}).kind], ['Scope', (i) => sp(i).scope], ['Age', AGE]], crd: true },
};
const NAV = [
  ['Cluster', ['overview', 'nodes', 'namespaces', 'events']],
  ['Workloads', ['pods', 'deployments', 'statefulsets', 'daemonsets', 'replicasets', 'jobs', 'cronjobs', 'hpa']],
  ['Network', ['services', 'ingresses']],
  ['Config', ['configmaps', 'secrets']],
  ['Storage', ['pvc', 'pv']],
  ['Apps', ['helm']],
  ['Custom', ['crds']],
  ['Metrics', ['mnodes', 'mpods']],
  ['Insights', ['cost', 'advisor']],
];

// ───────────── app state ─────────────
const S = {
  ctxs: [], errors: [], paths: [], cur: null, view: 'catalog', ns: '', filter: '', items: [], sel: null, metrics: {},
  sort: null, busy: false, timer: null, readOnly: true, tools: null, custom: null,
};
const tgt = () => ({ kubeconfig: S.cur.kubeconfig, context: S.cur.name });
const favs = () => { try { return JSON.parse(localStorage.getItem('favs') || '[]'); } catch { return []; } };
const setFavs = (f) => { try { localStorage.setItem('favs', JSON.stringify(f)); } catch { /* ignore */ } };
const favKey = (c) => c.kubeconfig + '|' + c.name;

// ───────────── event bus for streams (handles events that arrive before invoke returns) ─────────────
const bus = new Map(); const early = new Map();
function route(kind, p) {
  const k = kind + ':' + p.id; const f = bus.get(k);
  if (f) f(p); else { if (!early.has(k)) early.set(k, []); early.get(k).push(p); }
}
function subscribe(kind, id, fn) {
  const k = kind + ':' + id; bus.set(k, fn);
  for (const p of early.get(k) || []) fn(p);
  early.delete(k);
  return () => { bus.delete(k); early.delete(k); };
}
for (const ev of ['log', 'log-end', 'pf', 'pf-end', 'term', 'term-end']) listen(ev, (e) => route(ev, e.payload));

// ───────────── sidebar / topbar ─────────────
function renderSidebar() {
  const sb = $('#sidebar'); clear(sb);
  sb.append(h('div', { class: 'brand' }, 'KubeDeck'));
  sb.append(h('div', { class: 'nav' + (S.view === 'catalog' ? ' active' : ''), onclick: () => { stopTimer(); if (window.KD && KD.mx) KD.mx.stop(); S.view = 'catalog'; S.cur = null; render(); } }, 'Clusters'));
  if (!S.cur) return;
  for (const [group, views] of NAV) {
    sb.append(h('div', { class: 'nav-h' }, group));
    for (const v of views) {
      const title = v === 'overview' ? 'Overview' : VIEWS[v].title;
      sb.append(h('div', { class: 'nav' + (S.view === v ? ' active' : ''), onclick: () => go(v) }, title));
    }
  }
}

function renderTopbar() {
  const tb = $('#topbar'); clear(tb);
  if (S.cur) {
    tb.append(h('b', {}, S.cur.name.length > 48 ? '…' + S.cur.name.slice(-46) : S.cur.name));
    const v = S.view === 'custom' ? S.custom.view : (VIEWS[S.view] || {});
    if (v.ns) {
      const sel = h('select', { onchange: (e) => { S.ns = e.target.value; refresh(); } },
        h('option', { value: '' }, 'All namespaces'),
        (S.namespaces || []).map((n) => h('option', { value: n, ...(n === S.ns ? { selected: true } : {}) }, n)));
      tb.append(sel);
    }
    if (v.cols) {
      tb.append(h('input', { type: 'search', placeholder: 'Filter…', value: S.filter, oninput: (e) => { S.filter = e.target.value; renderTable(); } }));
    }
  }
  tb.append(h('div', { class: 'spacer' }));
  if (S.cur) tb.append(h('button', { title: 'Open a local terminal pinned to this cluster and namespace', onclick: () => openShell(S.cur, S.ns) }, '⎈ Terminal'));
  const ro = h('div', {
    class: 'switch ' + (S.readOnly ? 'on' : 'off'),
    title: 'Blocks apply / delete / scale / restart / shell while ON',
    onclick: () => { S.readOnly = !S.readOnly; try { localStorage.setItem('ro', S.readOnly ? '1' : '0'); } catch { /* ignore */ } invoke('set_read_only', { value: S.readOnly }); renderTopbar(); },
  }, S.readOnly ? 'Read-only' : 'Writable');
  tb.append(ro);
}

// ───────────── catalog ─────────────
async function loadCatalog() {
  try {
    const r = await invoke('list_contexts');
    S.ctxs = r.contexts; S.errors = r.errors;
    S.paths = await invoke('list_saved_paths');
    S.tools = await invoke('tool_status');
  } catch (e) { fail(e); }
  renderContent();
}

function renderCatalog(c) {
  c.append(h('h2', {}, 'Clusters'));
  if (S.tools && !S.tools.kubectl) c.append(h('div', { class: 'card bad' }, 'kubectl not found. Install with: brew install kubectl'));
  if (S.tools && S.tools.kubectl) c.append(h('div', { class: 'dim' }, `kubectl ${S.tools.kubectlVersion || ''} · aws CLI ${S.tools.aws ? 'found' : 'not found'} · credentials stay on this machine`));
  const f = favs();
  const sorted = [...S.ctxs].sort((a, b) => (f.includes(favKey(b)) - f.includes(favKey(a))) || a.name.localeCompare(b.name));
  for (const cx of sorted) {
    const isFav = f.includes(favKey(cx));
    c.append(h('div', { class: 'ctx' + (cx.blocked ? ' blocked' : '') },
      h('span', { style: 'cursor:pointer;font-size:16px', title: 'Pin to top', onclick: () => { setFavs(isFav ? f.filter((x) => x !== favKey(cx)) : [...f, favKey(cx)]); renderContent(); } }, isFav ? '★' : '☆'),
      h('div', { style: 'flex:1;min-width:0' },
        h('div', { class: 'ct' }, cx.name),
        h('div', { class: 'dim mono', style: 'overflow:hidden;text-overflow:ellipsis' }, cx.server),
        h('div', { class: 'dim' }, cx.kubeconfig),
        cx.blocked ? h('div', { class: 'bad' }, 'Blocked: ' + cx.blocked) : null,
        cx.warnings.map((w) => h('div', { class: 'warn' }, '⚠ ' + w))),
      h('button', { disabled: !!cx.blocked, title: 'Local terminal pinned to this cluster', onclick: () => openShell(cx, '') }, '⎈ Terminal'),
      h('button', { class: 'primary', disabled: !!cx.blocked, onclick: (e) => connect(cx, e.target) }, 'Connect')));
  }
  if (!S.ctxs.length) c.append(h('div', { class: 'dim' }, 'No contexts found in ~/.kube/config. Add a kubeconfig file or folder below.'));
  for (const er of S.errors) c.append(h('div', { class: 'warn' }, `Could not read ${er.file}: ${er.error}`));

  c.append(h('h2', {}, 'Add kubeconfig file or folder'));
  const inp = h('input', { placeholder: '~/.kube/prod-config  or  ~/clusters/', style: 'min-width:340px' });
  c.append(h('div', { class: 'toolbar' }, inp, h('button', { onclick: async () => { try { await invoke('add_kubeconfig_path', { path: inp.value }); await loadCatalog(); } catch (e) { fail(e); } } }, 'Add')));
  for (const p of S.paths) {
    c.append(h('div', { class: 'dim mono' }, p + ' ', h('a', { href: '#', onclick: async (e) => { e.preventDefault(); await invoke('remove_kubeconfig_path', { path: p }); loadCatalog(); } }, '[remove]')));
  }
  c.append(h('h2', {}, 'AWS SSO login (runs your local aws CLI)'));
  const prof = h('input', { placeholder: 'AWS profile name' });
  c.append(h('div', { class: 'toolbar' }, prof, h('button', { onclick: async (e) => {
    e.target.disabled = true; toast('Complete the login in your browser…');
    try { await invoke('aws_sso_login', { profile: prof.value }); toast('SSO login complete'); } catch (er) { fail(er); }
    e.target.disabled = false;
  } }, 'aws sso login')));
  c.append(h('div', { style: 'margin-top:14px' }, h('button', { onclick: loadCatalog }, 'Rescan')));
}

async function connect(cx, btn) {
  btn.disabled = true; btn.textContent = 'Connecting…';
  S.cur = cx;
  try {
    await invoke('kcheck', { target: tgt() });
    const r = await invoke('kget', { target: tgt(), resource: 'namespaces', namespace: '', selector: null });
    S.namespaces = r.items.map((i) => i.metadata.name).sort();
    S.ns = ''; S.items = []; S.sel = null; ov = null; closeDrawer();
    if (window.KD && KD.mx) KD.mx.start();
    go('overview');
  } catch (e) {
    S.cur = null; fail(e); btn.disabled = false; btn.textContent = 'Connect';
  }
}

// ───────────── navigation & refresh ─────────────
function stopTimer() { if (S.timer) { clearInterval(S.timer); S.timer = null; } }
function go(v) {
  S.view = v; S.items = []; S.sel = null; S.filter = ''; S.sort = null; S.metrics = {}; S.custom = null; closeDrawer();
  render(); refresh();
  stopTimer();
  S.timer = setInterval(() => { if (!document.hidden) refresh(true); }, 5000);
}
async function refresh(silent) {
  if (!S.cur || S.busy) return;
  if (VIEWS[S.view] && VIEWS[S.view].special) return; // cost/optimizer are on-demand only
  S.busy = true;
  try {
    if (S.view === 'overview') await loadOverview();
    else if (S.view === 'custom') await loadList({ res: S.custom.res, ns: S.custom.ns }, silent);
    else await loadList(VIEWS[S.view], silent);
  } catch (e) { if (!silent) fail(e); }
  S.busy = false;
}
async function loadList(v, silent) {
  const ns = v.ns ? S.ns : '';
  const r = await invoke('kget', { target: tgt(), resource: v.res, namespace: ns, selector: v.selector || null });
  S.items = r.items || [];
  if (v.metrics) {
    try {
      const t = await invoke('ktop', { target: tgt(), kind: v.metrics, namespace: ns });
      S.metrics = parseTop(t, v.metrics, !!ns);
    } catch { S.metrics = {}; }
  }
  renderTable();
}
function parseTop(txt, kind, scoped) {
  const out = {};
  for (const line of txt.split('\n')) {
    const p = line.trim().split(/\s+/); if (p.length < 3) continue;
    if (kind === 'nodes') out[p[0]] = { cpu: p[1], cpuPct: p[2], mem: p[3], memPct: p[4] };
    else if (scoped) out[S.ns + '/' + p[0]] = { cpu: p[1], mem: p[2] };
    else out[p[0] + '/' + p[1]] = { cpu: p[2], mem: p[3] };
  }
  return out;
}

function render() { renderSidebar(); renderTopbar(); renderContent(); }
function renderContent() {
  const c = $('#content'); clear(c);
  if (S.view === 'catalog') { renderCatalog(c); renderTopbar(); return; }
  if (S.view === 'overview') { renderOverview(c); return; }
  if (VIEWS[S.view] && VIEWS[S.view].special) { window.KD[S.view](c); return; }
  c.append(h('div', { id: 'tablebox' }));
  renderTable();
}

// ───────────── table ─────────────
function curView() { return S.view === 'custom' ? S.custom.view : VIEWS[S.view]; }
function renderTable() {
  const box = $('#tablebox'); if (!box) return;
  const v = curView(); clear(box);
  if (v.note) box.append(h('div', { class: 'dim', style: 'margin-bottom:8px' }, v.note));
  const f = S.filter.toLowerCase();
  let rows = S.items.map((it) => ({ it, cells: v.cols.map((c) => { const x = c[1](it); return x === undefined || x === null ? '' : String(x); }) }));
  if (f) rows = rows.filter((r) => r.cells.join(' ').toLowerCase().includes(f));
  if (S.sort !== null) {
    const k = S.sort.col; const d = S.sort.dir;
    rows.sort((a, b) => d * a.cells[k].localeCompare(b.cells[k], undefined, { numeric: true }));
  } else if (v.sortKey) rows.sort((a, b) => v.sortKey(a.it) - v.sortKey(b.it));
  const showM = v.metrics === 'pods' || v.metrics === 'nodes';
  const head = h('tr', {}, v.cols.map((c, i) => h('th', { onclick: () => { S.sort = { col: i, dir: S.sort && S.sort.col === i ? -S.sort.dir : 1 }; renderTable(); } }, c[0])),
    showM ? [h('th', {}, 'CPU'), h('th', {}, 'Memory')] : null);
  const body = rows.slice(0, 1500).map((r) => {
    const key = (md(r.it).namespace || '') + '/' + md(r.it).name;
    const tr = h('tr', { class: 'row' + (S.sel === key ? ' sel' : ''), onclick: () => openDrawer(r.it) },
      v.cols.map((c, i) => h('td', { title: r.cells[i] }, c[2] ? h('span', { class: statusClass(r.cells[i]) }, r.cells[i]) : r.cells[i])));
    if (showM) {
      const m = S.metrics[v.metrics === 'nodes' ? md(r.it).name : key] || {};
      tr.append(h('td', {}, m.cpu || '–'), h('td', {}, m.mem || '–'));
    }
    return tr;
  });
  box.append(h('table', {}, h('thead', {}, head), h('tbody', {}, body)));
  box.append(h('div', { class: 'dim', style: 'margin-top:8px' }, `${rows.length} item(s)` + (rows.length > 1500 ? ' (showing first 1500, use filter)' : '')));
}

// ───────────── overview ─────────────
let ov = null;
async function loadOverview() {
  const [nodes, pods, ev] = await Promise.all([
    invoke('kget', { target: tgt(), resource: 'nodes', namespace: '', selector: null }),
    invoke('kget', { target: tgt(), resource: 'pods', namespace: '', selector: null }),
    invoke('kget', { target: tgt(), resource: 'events', namespace: '', selector: null }),
  ]);
  let top = {};
  try { top = parseTop(await invoke('ktop', { target: tgt(), kind: 'nodes', namespace: '' }), 'nodes', false); } catch { /* metrics-server missing */ }
  ov = { nodes: nodes.items, pods: pods.items, events: ev.items.filter((e) => e.type === 'Warning'), top };
  if (S.view === 'overview') renderContent();
}
function renderOverview(c) {
  if (!ov) { c.append(h('div', { class: 'dim' }, 'Loading…')); return; }
  const ready = ov.nodes.filter((n) => nodeReady(n) === 'Ready').length;
  const phases = {}; for (const p of ov.pods) { const s = podStatus(p); phases[s] = (phases[s] || 0) + 1; }
  const card = (n, l, cls) => h('div', { class: 'card' }, h('div', { class: 'n ' + (cls || '') }, n), h('div', { class: 'l' }, l));
  c.append(h('div', { class: 'cards' },
    card(`${ready}/${ov.nodes.length}`, 'Nodes ready', ready === ov.nodes.length ? 'ok' : 'warn'),
    card(S.namespaces.length, 'Namespaces'),
    card(ov.pods.length, 'Pods'),
    card(ov.pods.filter((p) => !['Running', 'Succeeded'].includes(podStatus(p))).length, 'Pods not healthy', 'warn'),
    card(ov.events.length, 'Warning events', ov.events.length ? 'warn' : 'ok')));
  if (window.KD && KD.overviewCharts) KD.overviewCharts(c, ov);
  c.append(h('h2', {}, 'Pods by status'));
  c.append(h('div', { class: 'toolbar' }, Object.entries(phases).sort((a, b) => b[1] - a[1]).map(([k, n]) => h('span', { class: 'pill ' + statusClass(k) }, `${k}: ${n}`))));
  c.append(h('h2', {}, 'Node usage (metrics-server)'));
  const rows = ov.nodes.map((n) => { const m = ov.top[N(n)]; const pct = (x) => parseInt(x, 10) || 0;
    return h('tr', {}, h('td', {}, N(n)), h('td', {}, h('span', { class: statusClass(nodeReady(n)) }, nodeReady(n))),
      h('td', {}, m ? [h('span', { class: 'bar' }, h('i', { style: `width:${Math.min(100, pct(m.cpuPct))}%` })), ' ' + m.cpuPct] : '–'),
      h('td', {}, m ? [h('span', { class: 'bar' }, h('i', { style: `width:${Math.min(100, pct(m.memPct))}%` })), ' ' + m.memPct] : '–')); });
  c.append(h('table', {}, h('thead', {}, h('tr', {}, ['Node', 'Status', 'CPU', 'Memory'].map((x) => h('th', {}, x)))), h('tbody', {}, rows)));
  c.append(h('h2', {}, 'Recent warnings'));
  const evs = [...ov.events].sort((a, b) => Date.parse(b.lastTimestamp || 0) - Date.parse(a.lastTimestamp || 0)).slice(0, 25);
  c.append(h('table', {}, h('tbody', {}, evs.map((e) => h('tr', {}, h('td', {}, age(e.lastTimestamp || md(e).creationTimestamp)), h('td', {}, (e.involvedObject || {}).kind + '/' + (e.involvedObject || {}).name), h('td', {}, e.reason), h('td', { style: 'white-space:normal;max-width:none' }, e.message))))));
  if (!evs.length) c.append(h('div', { class: 'dim' }, 'No warning events.'));
}

// ───────────── details drawer ─────────────
function closeDrawer() { $('#drawer').classList.add('hidden'); S.sel = null; document.querySelectorAll('tr.sel').forEach((r) => r.classList.remove('sel')); }
function openDrawer(it) {
  const v = curView(); const name = md(it).name; const ns = md(it).namespace || '';
  S.sel = ns + '/' + name;
  document.querySelectorAll('tr.sel').forEach((r) => r.classList.remove('sel'));
  const d = $('#drawer'); clear(d); d.classList.remove('hidden');
  d.append(h('div', { class: 'toolbar', style: 'border:0;padding:0' }, h('b', {}, name), h('div', { class: 'spacer' }), h('button', { onclick: closeDrawer }, '✕')));
  const kv = [['Namespace', ns || '(cluster)'], ['Created', md(it).creationTimestamp], ['UID', md(it).uid]];
  if (v.title === 'Pods') kv.push(['Node', sp(it).nodeName], ['Pod IP', st(it).podIP], ['Status', podStatus(it)], ['Images', (sp(it).containers || []).map((c) => c.image).join('\n')]);
  const labels = Object.entries(md(it).labels || {}).map(([k, x]) => `${k}=${x}`).join('\n');
  kv.push(['Labels', labels]);
  d.append(h('div', { class: 'kv' }, kv.flatMap(([k, x]) => [h('div', {}, k), h('div', { style: 'white-space:pre-wrap' }, x || '–')])));
  if (window.KD && KD.mx && (v.title === 'Pods' || v.title === 'Nodes')) d.append(KD.mx.drawer(v.title === 'Pods' ? 'pod' : 'node', ns, name, it));

  const A = h('div', { class: 'actions' });
  const res = v.res; const kind = v.kind;
  const btn = (label, fn, cls) => A.append(h('button', { class: cls || '', onclick: fn }, label));
  if (!v.readonlyRows) {
    if (!v.secret) btn('YAML / Edit', () => openYaml(res, ns, name));
    btn('Describe', () => openDescribe(res, ns, name));
  }
  if (v.title === 'Pods') {
    btn('Logs', () => openLogs('pod', ns, name, it));
    btn('Shell', () => openTerm(ns, name, it));
    btn('Port-forward', () => portForward('pod', ns, name, it));
  }
  if (kind && ['deployment', 'statefulset', 'daemonset', 'job'].includes(kind)) btn('Logs', () => openLogs(kind, ns, name, null));
  if (kind === 'deployment' || kind === 'statefulset') btn('Scale', () => scale(kind, ns, name, sp(it).replicas ?? 1));
  if (kind === 'deployment' || kind === 'statefulset' || kind === 'daemonset') btn('Restart', () => restart(kind, ns, name));
  if (v.title === 'Services') btn('Port-forward', () => portForward('svc', ns, name, null, (sp(it).ports || [])[0]));
  if (v.title === 'Nodes') {
    const un = sp(it).unschedulable === true;
    btn(un ? 'Uncordon' : 'Cordon', () => mutate(`${un ? 'Uncordon' : 'Cordon'} node ${name}?`, () => invoke('kcordon', { target: tgt(), node: name, cordon: !un })));
  }
  if (v.secret && !v.readonlyRows) btn('Reveal values', () => revealSecret(ns, name));
  if (v.crd) btn('Browse resources', () => browseCrd(it));
  if (!v.readonlyRows && !v.crd) btn('Delete', () => mutate(`Delete ${res}/${name}${ns ? ' in ' + ns : ''}? This cannot be undone.`, () => invoke('kdelete', { target: tgt(), resource: res, namespace: ns, name }), true), 'danger');
  d.append(A);
  renderTable();
}

async function mutate(question, fn, closeAfter) {
  if (!(await confirmBox(question))) return;
  try { const out = await fn(); toast(out || 'Done'); if (closeAfter) closeDrawer(); refresh(true); } catch (e) { fail(e); }
}
async function scale(kind, ns, name, cur) {
  const v = await askInput('Scale ' + name, 'Replicas', String(cur)); if (v === null) return;
  const n = parseInt(v, 10); if (!(n >= 0 && n <= 1000)) return toast('Invalid replica count', true);
  mutate(`Scale ${kind}/${name} to ${n}?`, () => invoke('kscale', { target: tgt(), kind, namespace: ns, name, replicas: n }));
}
function restart(kind, ns, name) {
  mutate(`Rolling restart ${kind}/${name}?`, () => invoke('krestart', { target: tgt(), kind, namespace: ns, name }));
}
async function revealSecret(ns, name) {
  if (!(await confirmBox(`Show decoded values of secret ${name}? They will be visible on screen.`))) return;
  try {
    const data = await invoke('ksecret', { target: tgt(), namespace: ns, name });
    const dec = (b) => { try { return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(b), (c) => c.charCodeAt(0))); } catch { return '<binary ' + b.length + ' b64 chars>'; } };
    const rows = Object.entries(data).map(([k, x]) => h('div', {}, h('div', { class: 'dim' }, k), h('pre', { class: 'mono', style: 'margin:2px 0 8px;white-space:pre-wrap;word-break:break-all' }, dec(x))));
    await modal('Secret ' + name, h('div', {}, rows.length ? rows : 'No data'), [{ label: 'Close', value: true, cls: 'primary' }]);
  } catch (e) { fail(e); }
}
function browseCrd(it) {
  const names = sp(it).names || {};
  const v = { title: names.kind, res: names.plural + '.' + sp(it).group, ns: sp(it).scope === 'Namespaced', cols: [['Name', N], ['Namespace', NS], ['Age', AGE]] };
  S.view = 'custom'; S.custom = { res: v.res, ns: v.ns, view: v }; S.items = []; S.sort = null; S.filter = '';
  closeDrawer(); render(); refresh();
}

// ───────────── dock (logs / terminals / yaml / describe / port-forward) ─────────────
const dock = { tabs: [], active: null, n: 0 };
function addTab(title, build) {
  const id = ++dock.n; const pane = h('div', { class: 'pane hidden' });
  const tab = { id, title, pane, cleanup: null, onShow: null };
  tab.cleanup = build(pane, tab) || null;
  $('#dock-body').append(pane); dock.tabs.push(tab); activateTab(id); $('#dock').classList.add('open');
  return tab;
}
function activateTab(id) {
  dock.active = id;
  for (const t of dock.tabs) t.pane.classList.toggle('hidden', t.id !== id);
  renderTabs();
  const t = dock.tabs.find((x) => x.id === id); if (t && t.onShow) t.onShow();
}
function closeTab(id) {
  const i = dock.tabs.findIndex((t) => t.id === id); if (i < 0) return;
  const t = dock.tabs[i]; if (t.cleanup) t.cleanup(); t.pane.remove(); dock.tabs.splice(i, 1);
  if (!dock.tabs.length) { $('#dock').classList.remove('open'); dock.active = null; renderTabs(); }
  else activateTab(dock.tabs[Math.max(0, i - 1)].id);
}
function renderTabs() {
  const b = $('#dock-tabs'); clear(b);
  for (const t of dock.tabs) b.append(h('div', { class: 'dtab' + (t.id === dock.active ? ' active' : '') + (t.cls ? ' ' + t.cls : ''), onclick: () => activateTab(t.id) }, t.title, h('span', { class: 'x', onclick: (e) => { e.stopPropagation(); closeTab(t.id); } }, '✕')));
}

async function openYaml(res, ns, name) {
  let text;
  try { text = await invoke('kyaml', { target: tgt(), resource: res, namespace: ns, name }); } catch (e) { return fail(e); }
  addTab('YAML ' + name, (pane) => {
    const ta = h('textarea', { class: 'yaml', spellcheck: 'false' }); ta.value = text;
    pane.append(h('div', { class: 'toolbar' },
      h('button', { class: 'primary', onclick: () => mutate(`Apply changes to ${res}/${name}?`, () => invoke('kapply', { target: tgt(), yaml: ta.value })) }, 'Apply'),
      h('button', { onclick: async () => { try { ta.value = await invoke('kyaml', { target: tgt(), resource: res, namespace: ns, name }); } catch (e) { fail(e); } } }, 'Reload'),
      h('span', { class: 'dim' }, 'kubectl apply (client-side). Read-only mode blocks Apply.')), ta);
  });
}
async function openDescribe(res, ns, name) {
  let text;
  try { text = await invoke('kdescribe', { target: tgt(), resource: res, namespace: ns, name }); } catch (e) { return fail(e); }
  addTab('Describe ' + name, (pane) => { pane.append(h('pre', { class: 'logbox' }, text)); });
}

function containersOf(it) { return it ? (sp(it).containers || []).map((c) => c.name) : []; }
function openLogs(kind, ns, name, it) {
  addTab('Logs ' + name, (pane, tab) => {
    let id = null; let lines = []; let unsub = null; let follow = true; let paused = false; let q = '';
    const box = h('pre', { class: 'logbox' });
    let raf = 0;
    const paint = () => { raf = 0; const f = q.toLowerCase(); box.textContent = (f ? lines.filter((l) => l.toLowerCase().includes(f)) : lines).join('\n'); if (follow) box.scrollTop = box.scrollHeight; };
    const sched = () => { if (!raf) raf = requestAnimationFrame(paint); };
    const cont = h('select', {}, h('option', { value: '' }, kind === 'pod' ? 'all containers' : 'all pods'), containersOf(it).map((c) => h('option', { value: c }, c)));
    const tail = h('select', {}, [500, 2000, 10000].map((n) => h('option', { value: n }, 'tail ' + n)));
    const prev = h('input', { type: 'checkbox' }); const fol = h('input', { type: 'checkbox', checked: true, onchange: (e) => { follow = e.target.checked; sched(); } });
    const search = h('input', { type: 'search', placeholder: 'Search logs…', oninput: (e) => { q = e.target.value; sched(); } });
    async function start() {
      await stop(); lines = []; sched();
      try {
        id = await invoke('logs_start', { target: tgt(), kind, namespace: ns, name, container: cont.value || null, tail: parseInt(tail.value, 10), previous: prev.checked, follow: true });
        unsub = subscribe('log', id, (p) => { if (paused) return; lines.push(...p.lines); if (lines.length > 5000) lines = lines.slice(-5000); sched(); });
      } catch (e) { fail(e); }
    }
    async function stop() { if (unsub) unsub(); unsub = null; if (id !== null) { try { await invoke('stream_stop', { id }); } catch { /* gone */ } id = null; } }
    pane.append(h('div', { class: 'toolbar' }, cont, tail, h('label', {}, prev, ' previous'), h('label', {}, fol, ' follow'),
      h('button', { onclick: (e) => { paused = !paused; e.target.textContent = paused ? 'Resume' : 'Pause'; } }, 'Pause'),
      h('button', { onclick: () => { lines = []; sched(); } }, 'Clear'),
      h('button', { onclick: start }, 'Restart stream'), search), box);
    cont.addEventListener('change', start); tail.addEventListener('change', start); prev.addEventListener('change', start);
    start();
    return stop;
  });
}

// xterm.js view bound to a backend PTY. `open(cols, rows)` starts it and returns the PTY id.
function xtermPane(pane, tab, toolbar, open) {
  const box = h('div', { class: 'termbox' });
  pane.append(h('div', { class: 'toolbar' }, toolbar, h('button', { onclick: () => { stop(); start(); } }, 'Reconnect')), box);
  const term = new window.Terminal({ fontFamily: 'Menlo, monospace', fontSize: 13, cursorBlink: true, theme: { background: '#000000' } });
  const fit = window.FitAddon ? new window.FitAddon.FitAddon() : null;
  if (fit) term.loadAddon(fit);
  term.open(box);
  let id = null; let unsubs = [];
  term.onData((d) => { if (id !== null) invoke('term_write', { id, data: d }).catch(fail); });
  const doFit = () => { if (fit && tab.pane.offsetParent) { try { fit.fit(); } catch { /* hidden */ } if (id !== null) invoke('term_resize', { id, cols: term.cols, rows: term.rows }).catch(() => {}); } };
  const ro = new ResizeObserver(doFit); ro.observe(box); tab.onShow = () => setTimeout(() => { doFit(); term.focus(); }, 30);
  async function start() {
    doFit();
    try {
      id = await open(term.cols, term.rows);
      unsubs = [
        subscribe('term', id, (p) => term.write(new Uint8Array(p.data))),
        subscribe('term-end', id, () => { term.write('\r\n[session closed]\r\n'); id = null; }),
      ];
      term.focus();
    } catch (e) { fail(e); term.write('\r\n' + String(e && e.message ? e.message : e) + '\r\n'); }
  }
  function stop() { unsubs.forEach((u) => u()); unsubs = []; if (id !== null) { invoke('term_stop', { id }).catch(() => {}); id = null; } }
  start();
  return { term, cleanup: () => { stop(); ro.disconnect(); term.dispose(); } };
}

function openTerm(ns, pod, it) {
  if (!window.Terminal) return toast('xterm.js missing - run scripts/vendor.sh', true);
  const containers = containersOf(it);
  const target = tgt();
  addTab('Shell ' + pod, (pane, tab) => {
    const sel = h('select', {}, h('option', { value: '' }, 'default container'), containers.map((c) => h('option', { value: c }, c)));
    return xtermPane(pane, tab, [sel, h('span', { class: 'dim' }, 'kubectl exec via your local kubectl')],
      (cols, rows) => invoke('term_start', { target, namespace: ns, pod, container: sel.value || null, cols, rows })).cleanup;
  });
}

// Smart terminal: your own local shell with kubectl / helm / k9s pinned to this cluster + namespace.
const shortCtx = (n) => (/^arn:aws:eks:/.test(n) ? n.slice(n.lastIndexOf('/') + 1) : n);
const isProd = (n) => /prod|prd/i.test(n);
function openShell(cx, ns) {
  if (!window.Terminal) return toast('xterm.js missing - run scripts/vendor.sh', true);
  const target = { kubeconfig: cx.kubeconfig, context: cx.name };
  const label = shortCtx(cx.name) + (ns ? ':' + ns : '');
  addTab('⎈ ' + label, (pane, tab) => {
    if (isProd(cx.name)) tab.cls = 'prod';
    const v = xtermPane(pane, tab, [
      h('b', { class: isProd(cx.name) ? 'bad' : '' }, '⎈ ' + label),
      h('span', { class: 'dim' }, 'Your local shell. kubectl / helm / k9s are pinned to this cluster; `k` = kubectl. Read-only mode blocks changes here too.'),
    ], (cols, rows) => invoke('shell_start', { target, namespace: ns || '', cols, rows }));
    // The shell sets the title to the live context:namespace after every command.
    v.term.onTitleChange((t) => { if (t && t.length < 120) { tab.title = t; tab.cls = isProd(t) ? 'prod' : ''; renderTabs(); } });
    return v.cleanup;
  });
}

async function portForward(kind, ns, name, it, svcPort) {
  const defRemote = svcPort ? svcPort.port : ((((it && sp(it).containers) || [])[0] || {}).ports || [])[0]?.containerPort || 80;
  const v = await askInput('Port-forward ' + name, 'local:remote (binds 127.0.0.1 only)', `${Math.max(1024, defRemote)}:${defRemote}`); if (v === null) return;
  const m = /^(\d{1,5}):(\d{1,5})$/.exec(v.trim()); if (!m) return toast('Use the form 8080:80', true);
  const [local, remote] = [parseInt(m[1], 10), parseInt(m[2], 10)];
  if (local < 1024 || local > 65535 || remote < 1 || remote > 65535) return toast('Port out of range', true);
  try {
    const id = await invoke('pf_start', { target: tgt(), kind, namespace: ns, name, local, remote });
    addTab(`PF :${local}→${name}:${remote}`, (pane) => {
      const box = h('pre', { class: 'logbox' });
      let unsub = subscribe('pf', id, (p) => { box.textContent += p.lines.join('\n') + '\n'; box.scrollTop = box.scrollHeight; });
      let unsubEnd = subscribe('pf-end', id, () => { box.textContent += '[forward stopped]\n'; });
      pane.append(h('div', { class: 'toolbar' }, h('b', {}, `http://127.0.0.1:${local}`), h('span', { class: 'dim' }, ' - loopback only. Closing this tab stops the forward.')), box);
      return () => { unsub(); unsubEnd(); invoke('stream_stop', { id }).catch(() => {}); };
    });
  } catch (e) { fail(e); }
}

// ───────────── boot ─────────────
(async function init() {
  try { S.readOnly = localStorage.getItem('ro') !== '0'; } catch { S.readOnly = true; }
  await invoke('set_read_only', { value: S.readOnly });
  render();
  loadCatalog();
})();
