'use strict';
// Optimizer: read-only analysis of node/pod load. It NEVER changes the cluster; it produces
// findings with copyable kubectl commands / YAML for you to review and run yourself.
(function (KD) {
  let result = null; let busy = false; let error = null;
  const rerender = () => { if (S.view === 'advisor') renderContent(); };

  const workloadOf = (p) => {
    const o = ((p.metadata || {}).ownerReferences || [])[0];
    const ns = p.metadata.namespace;
    if (!o) return { key: `${ns}/Pod/${p.metadata.name}`, kind: 'Pod', name: p.metadata.name, ns, movable: false };
    let kind = o.kind; let name = o.name;
    if (kind === 'ReplicaSet') { kind = 'Deployment'; name = name.replace(/-[a-z0-9]{5,10}$/, ''); }
    if (kind === 'Job') name = name.replace(/-\d{6,}$/, '');
    return { key: `${ns}/${kind}/${name}`, kind, name, ns, movable: !['DaemonSet', 'Node'].includes(kind) };
  };
  const podReq = (p) => {
    let cpu = 0; let mem = 0; let missing = false; let cpuLim = 0; let memLim = 0;
    for (const c of (p.spec || {}).containers || []) {
      const rq = (c.resources || {}).requests || {}; const lm = (c.resources || {}).limits || {};
      cpu += KD.cpu(rq.cpu); mem += KD.mem(rq.memory); cpuLim += KD.cpu(lm.cpu); memLim += KD.mem(lm.memory);
      if (!rq.cpu || !rq.memory) missing = true;
    }
    return { cpu, mem, cpuLim, memLim, missing };
  };
  const nice = (n) => (n < 100 ? Math.ceil(n / 10) * 10 : Math.ceil(n / 50) * 50);
  const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

  function consolidationCmds(p) {
    const ca = ['Cluster Autoscaler flags (any cluster running CA)', '--scale-down-utilization-threshold=0.5\n--scale-down-unneeded-time=10m\n--balance-similar-node-groups=true'];
    if (p === 'aws') return [['Let the autoscaler do it - Karpenter NodePool', 'spec:\n  disruption:\n    consolidationPolicy: WhenEmptyOrUnderutilized\n    consolidateAfter: 5m'], ca];
    if (p === 'gcp') return [['GKE: bias the autoscaler toward packing nodes', 'gcloud container clusters update CLUSTER_NAME --location LOCATION --autoscaling-profile optimize-utilization']];
    if (p === 'azure') return [['AKS: tune the cluster autoscaler profile', 'az aks update -g RESOURCE_GROUP -n CLUSTER_NAME --cluster-autoscaler-profile scale-down-utilization-threshold=0.5 scale-down-unneeded-time=10m balance-similar-node-groups=true']];
    return [ca];
  }

  function analyze(nodes, pods, topN, topP) {
    const price = KD.unitPrices();
    const provider = KD.detectProvider(nodes, '', '');
    const N = {};
    for (const n of nodes) {
      const l = (n.metadata || {}).labels || {}; const al = (n.status || {}).allocatable || {};
      const ready = (((n.status || {}).conditions || []).find((c) => c.type === 'Ready') || {}).status === 'True';
      N[n.metadata.name] = {
        name: n.metadata.name, ready, cordoned: (n.spec || {}).unschedulable === true,
        group: l['eks.amazonaws.com/nodegroup'] || l['karpenter.sh/nodepool'] || l['alpha.eksctl.io/nodegroup-name'] || l['kubernetes.azure.com/agentpool'] || l['agentpool'] || l['cloud.google.com/gke-nodepool'] || l['doks.digitalocean.com/node-pool'] || l['node.kubernetes.io/instance-type'] || 'all nodes',
        zone: l['topology.kubernetes.io/zone'] || '', type: l['node.kubernetes.io/instance-type'] || '',
        cpu: KD.cpu(al.cpu), mem: KD.mem(al.memory), maxPods: parseInt(al.pods, 10) || 110,
        reqCpu: 0, reqMem: 0, pods: [], use: topN[n.metadata.name] || null,
      };
    }
    const active = pods.filter((p) => !['Succeeded', 'Failed'].includes((p.status || {}).phase) && (p.spec || {}).nodeName && N[p.spec.nodeName]);
    const W = {}; const noReq = {}; const oom = []; const nearLimit = [];
    for (const p of active) {
      const n = N[p.spec.nodeName]; const r = podReq(p); const w = workloadOf(p);
      const use = topP[p.metadata.namespace + '/' + p.metadata.name] || null;
      const rec = { p, r, w, use, name: p.metadata.name };
      n.reqCpu += r.cpu; n.reqMem += r.mem; n.pods.push(rec);
      const g = (W[w.key] = W[w.key] || { ...w, pods: [], labels: (p.metadata.labels || {}), hasSpread: !!((p.spec || {}).topologySpreadConstraints || []).length, hasAnti: !!(((p.spec || {}).affinity || {}).podAntiAffinity) });
      g.pods.push(rec);
      if (r.missing && w.kind !== 'DaemonSet') { noReq[w.ns] = noReq[w.ns] || { n: 0, w: new Set() }; noReq[w.ns].n++; noReq[w.ns].w.add(w.name); }
      for (const cs of (p.status || {}).containerStatuses || []) {
        const t = (cs.lastState || {}).terminated;
        if (t && t.reason === 'OOMKilled') oom.push({ ns: w.ns, pod: p.metadata.name, container: cs.name, restarts: cs.restartCount, w });
      }
      if (use && r.memLim > 0 && use.mem / r.memLim > 0.85) nearLimit.push({ ns: w.ns, pod: p.metadata.name, usage: use.mem, limit: r.memLim, w });
    }
    const nodeList = Object.values(N);
    for (const n of nodeList) {
      n.cpuPct = n.cpu ? (100 * n.reqCpu) / n.cpu : 0; n.memPct = n.mem ? (100 * n.reqMem) / n.mem : 0;
      n.podPct = (100 * n.pods.length) / n.maxPods; n.load = (n.cpuPct + n.memPct) / 2;
    }
    const groups = {};
    for (const n of nodeList) (groups[n.group] = groups[n.group] || []).push(n);

    const F = []; // findings
    const add = (sev, title, detail, extra) => F.push({ sev, title, detail, ...(extra || {}) });

    // 1) Balance per node group
    let sdSum = 0; let sdN = 0; const hot = [];
    for (const [g, ns] of Object.entries(groups)) {
      const ready = ns.filter((n) => n.ready && !n.cordoned);
      if (ready.length < 2) continue;
      const st = KD.stats(ready.map((n) => n.load)); sdSum += st.sd; sdN++;
      for (const n of ready) {
        const hotLoad = n.load > st.mean + Math.max(15, st.sd) && n.load > 60;
        const podLimit = n.podPct > 85;
        if (!hotLoad && !podLimit) continue;
        hot.push(n);
        const seenW = new Set();
        const top = [...n.pods].filter((x) => x.w.movable).sort((a, b) => (b.r.cpu / (n.cpu || 1) + b.r.mem / (n.mem || 1)) - (a.r.cpu / (n.cpu || 1) + a.r.mem / (n.mem || 1))).filter((x) => !seenW.has(x.w.key) && seenW.add(x.w.key)).slice(0, 5);
        const cool = ready.filter((x) => x !== n).sort((a, b) => a.load - b.load)[0];
        add('high', `Hot node: ${n.name}`,
          `${hotLoad ? `Requested load ${KD.pct(n.load)} (CPU ${KD.pct(n.cpuPct)}, memory ${KD.pct(n.memPct)}) vs group "${g}" average ${KD.pct(st.mean)}. ` : ''}` +
          `${podLimit ? `Pod count ${n.pods.length}/${n.maxPods} (${KD.pct(n.podPct)}) - near the per-node pod/IP limit. ` : ''}` +
          (cool ? `Coolest peer: ${cool.name} (${KD.pct(cool.load)}). ` : '') +
          (top.length ? 'Largest movable workloads here: ' + top.map((x) => `${x.w.name} (${KD.fmtCpu(x.r.cpu)}, ${KD.fmtMem(x.r.mem)})`).join('; ') + '.' : ''),
          {
            cmds: [
              ['Rebalance now (respects PodDisruptionBudgets; pods reschedule onto cooler nodes)', `kubectl cordon ${n.name}\nkubectl drain ${n.name} --ignore-daemonsets --delete-emptydir-data --grace-period=60 --timeout=10m\nkubectl uncordon ${n.name}`],
              ['Or move just the biggest pod (its controller recreates it elsewhere)', top[0] ? `kubectl delete pod ${top[0].name} -n ${top[0].w.ns}` : '# no movable pod found'],
            ],
            note: 'One-off moves can drift back. Fix the cause with the topology-spread / descheduler advice below.',
          });
      }
    }
    const score = sdN ? Math.max(0, Math.round(100 - 2.5 * (sdSum / sdN))) : null;
    if (score !== null && score < 80 && !hot.length) add('medium', 'Uneven node load', `Requested load varies widely across nodes in at least one group (balance score ${score}/100).`, {});
    if (hot.length || (score !== null && score < 85)) {
      add('info', 'Make rebalancing automatic: Descheduler', 'The Kubernetes scheduler only places NEW pods. The descheduler periodically evicts pods from over-used nodes so they reschedule onto emptier ones.', {
        cmds: [['Install (Helm) and enable LowNodeUtilization', 'helm repo add descheduler https://kubernetes-sigs.github.io/descheduler/\nhelm install descheduler descheduler/descheduler -n kube-system'],
        ['Example policy (profiles → plugins)', 'apiVersion: "descheduler/v1alpha2"\nkind: DeschedulerPolicy\nprofiles:\n- name: balance\n  pluginConfig:\n  - name: LowNodeUtilization\n    args:\n      thresholds:        { cpu: 30, memory: 30, pods: 30 }\n      targetThresholds:  { cpu: 60, memory: 60, pods: 60 }\n  plugins:\n    balance:\n      enabled: [LowNodeUtilization]']],
      });
    }

    // 2) Workload concentration (replicas packed on one node / one zone)
    for (const w of Object.values(W)) {
      if (!['Deployment', 'StatefulSet'].includes(w.kind) || w.pods.length < 2 || w.hasSpread || w.hasAnti) continue;
      const byNode = {}; const byZone = {};
      for (const x of w.pods) { const nn = x.p.spec.nodeName; byNode[nn] = (byNode[nn] || 0) + 1; const z = N[nn].zone || '?'; byZone[z] = (byZone[z] || 0) + 1; }
      const maxNode = Math.max(...Object.values(byNode)); const zones = Object.keys(byZone).filter((z) => z !== '?').length;
      const packed = w.pods.length === 2 ? maxNode === 2 : maxNode >= Math.ceil(w.pods.length * 0.6);
      const oneZone = w.pods.length >= 2 && zones === 1 && Object.keys(N).some((k) => N[k].zone && N[k].zone !== Object.keys(byZone)[0]);
      if (!packed && !oneZone) continue;
      const sel = {}; for (const [k, v] of Object.entries(w.labels)) if (!['pod-template-hash', 'controller-revision-hash', 'statefulset.kubernetes.io/pod-name', 'apps.kubernetes.io/pod-index'].includes(k)) sel[k] = v;
      const constraints = [
        { maxSkew: 1, topologyKey: 'kubernetes.io/hostname', whenUnsatisfiable: 'ScheduleAnyway', labelSelector: { matchLabels: sel } },
        { maxSkew: 1, topologyKey: 'topology.kubernetes.io/zone', whenUnsatisfiable: 'ScheduleAnyway', labelSelector: { matchLabels: sel } },
      ];
      const patch = JSON.stringify({ spec: { template: { spec: { topologySpreadConstraints: constraints } } } });
      add(packed && w.pods.length > 2 ? 'medium' : 'medium', `${w.kind} ${w.name} (${w.ns}) is concentrated`,
        `${w.pods.length} replicas: ` + Object.entries(byNode).map(([k, v]) => `${v} on ${k}`).join(', ') + (oneZone ? ' - all in a single availability zone.' : '.') + ' A node/zone failure would take out most of it, and it adds to hot spots.',
        {
          cmds: [[`Add spread constraints (triggers a rolling restart)`, `kubectl patch ${w.kind.toLowerCase()} ${w.name} -n ${w.ns} --type merge -p ${shq(patch)}`]],
          note: 'ScheduleAnyway = best-effort spread; use DoNotSchedule for strict rules once capacity allows.',
        });
    }

    // 3) Pods without requests (scheduler cannot balance what it cannot see)
    const nrNs = Object.entries(noReq).sort((a, b) => b[1].n - a[1].n);
    if (nrNs.length) {
      const total = nrNs.reduce((a, x) => a + x[1].n, 0);
      const top = nrNs[0];
      add('high', `${total} pods have no CPU/memory requests`, `The scheduler treats them as zero-sized, so they pile onto already-busy nodes. Worst namespaces: ` + nrNs.slice(0, 5).map(([ns, v]) => `${ns} (${v.n})`).join(', ') + '.', {
        cmds: [[`Give ${top[0]} sane defaults with a LimitRange (applies to new pods)`, `apiVersion: v1\nkind: LimitRange\nmetadata:\n  name: default-requests\n  namespace: ${top[0]}\nspec:\n  limits:\n  - type: Container\n    defaultRequest: { cpu: 100m, memory: 128Mi }\n    default:        { cpu: 500m, memory: 512Mi }`]],
        note: 'Then set real requests per workload (see right-sizing below). Apply with: kubectl apply -f limitrange.yaml',
      });
    }

    // 4) Right-sizing: requests far above real usage
    const rs = [];
    for (const w of Object.values(W)) {
      if (!w.movable || w.kind === 'Pod') continue;
      let rc = 0; let rm = 0; let uc = 0; let um = 0; let seen = 0;
      for (const x of w.pods) { if (!x.use) continue; seen++; rc += x.r.cpu; rm += x.r.mem; uc += x.use.cpu; um += x.use.mem; }
      if (!seen || (rc < 0.1 && rm < 128 * 1048576)) continue;
      const newC = Math.max(0.01, (uc / seen) * 1.3); const newM = Math.max(32 * 1048576, (um / seen) * 1.3);
      const freeC = rc - newC * seen; const freeM = rm - newM * seen;
      if (rc > 0 && uc / rc < 0.3 && freeC > 0.1 || rm > 0 && um / rm < 0.4 && freeM > 256 * 1048576) {
        const money = price ? Math.max(0, freeC) * price.cpuCoreHr * 730 + Math.max(0, freeM / 1073741824) * price.gibHr * 730 : null;
        rs.push({ w, rc, rm, uc, um, seen, freeC: Math.max(0, freeC), freeM: Math.max(0, freeM), newC: nice(newC * 1000), newM: Math.ceil(newM / 1048576 / 16) * 16, money });
      }
    }
    rs.sort((a, b) => (b.money ?? b.freeC * 3 + b.freeM / 1073741824) - (a.money ?? a.freeC * 3 + a.freeM / 1073741824));
    const totalFreeC = rs.reduce((a, x) => a + x.freeC, 0); const totalFreeM = rs.reduce((a, x) => a + x.freeM, 0);
    if (rs.length) {
      const sav = price ? rs.reduce((a, x) => a + (x.money || 0), 0) : null;
      add('medium', `${rs.length} workloads request far more than they use`, `Reclaimable: ~${KD.fmtCpu(totalFreeC)} CPU and ~${KD.fmtMem(totalFreeM)} memory (requests minus 30% headroom over current usage)` + (sav !== null ? `, worth ~${KD.money(sav)}/month at your node prices.` : '. Load Cost → "Estimate from nodes" to see dollar value.') + ' Over-sized requests also make nodes look full, leaving other nodes idle.', {
        table: rs.slice(0, 12).map((x) => ({
          name: `${x.w.ns}/${x.w.name}`, kind: x.w.kind, replicas: x.seen,
          cur: `${KD.fmtCpu(x.rc / x.seen)} / ${KD.fmtMem(x.rm / x.seen)}`, use: `${KD.fmtCpu(x.uc / x.seen)} / ${KD.fmtMem(x.um / x.seen)}`,
          sug: `${x.newC}m / ${x.newM}Mi`, money: x.money,
          cmd: ['Deployment', 'StatefulSet', 'DaemonSet'].includes(x.w.kind) ? `kubectl set resources ${x.w.kind.toLowerCase()}/${x.w.name} -n ${x.w.ns} --requests=cpu=${x.newC}m,memory=${x.newM}Mi` : null,
        })),
        note: 'Per pod: current request → current usage → suggested request. Usage is a point-in-time `kubectl top` snapshot - check a busy period (Prometheus/CloudWatch) before applying. `kubectl set resources` applies to every container in the pod; edit the YAML for multi-container workloads. Consider VPA in "Off" mode for ongoing recommendations.',
      });
    }

    // 5) OOM risk
    if (oom.length || nearLimit.length) {
      const items = [...oom.map((o) => `${o.ns}/${o.pod} (${o.container}) was OOMKilled, ${o.restarts} restarts`), ...nearLimit.map((o) => `${o.ns}/${o.pod} using ${KD.fmtMem(o.usage)} of ${KD.fmtMem(o.limit)} limit`)];
      add('high', 'Memory pressure / OOM risk', items.slice(0, 8).join('\n') + (items.length > 8 ? `\n…and ${items.length - 8} more` : ''), {
        note: 'Raise memory limits (and requests) for these workloads; OOM-killed pods restart and cause uneven node load.', pre: true,
      });
    }

    // 6) Consolidation potential (cost saving)
    let removable = 0; let saving = 0; const consol = [];
    for (const [g, ns] of Object.entries(groups)) {
      const ok = ns.filter((n) => n.ready);
      if (ok.length < 2) continue;
      const sumC = ok.reduce((a, n) => a + n.reqCpu, 0); const sumM = ok.reduce((a, n) => a + n.reqMem, 0);
      const capC = ok.reduce((a, n) => a + n.cpu, 0) / ok.length; const capM = ok.reduce((a, n) => a + n.mem, 0) / ok.length;
      const needed = Math.max(1, Math.ceil(Math.max(sumC / (capC * 0.8), sumM / (capM * 0.8))));
      const rem = ok.length - needed;
      if (rem >= 1) {
        removable += rem; const empt = [...ok].sort((a, b) => a.load - b.load).slice(0, rem);
        const s = price ? empt.reduce((a, n) => a + ((price.nodePrice || {})[n.name] || 0) * 730, 0) : null; if (s) saving += s;
        consol.push(`${g}: ${ok.length} nodes could run on ~${needed} at 80% target fill (candidates: ${empt.map((n) => n.name).join(', ')})`);
      }
    }
    if (removable) {
      add('medium', `Consolidation: ~${removable} node(s) could be removed`, consol.join('\n') + (saving ? `\nPotential saving ≈ ${KD.money(saving)}/month (on-demand prices).` : '\nLoad Cost → "Estimate from nodes" to see the $ saving.'), {
        pre: true,
        cmds: consolidationCmds(provider),
        note: 'Check PodDisruptionBudgets and local storage first. Right-sizing requests (above) usually unlocks more consolidation.',
      });
    }

    // 7) Unhealthy nodes
    for (const n of nodeList) {
      if (!n.ready) add('high', `Node ${n.name} is NotReady`, `${n.pods.length} pods assigned to it.`, { cmds: [['Inspect', `kubectl describe node ${n.name}`]] });
      else if (n.cordoned && n.pods.filter((x) => x.w.kind !== 'DaemonSet').length) add('low', `Node ${n.name} is cordoned but still runs ${n.pods.length} pods`, 'It receives no new pods, so capacity is wasted until it is drained or uncordoned.', { cmds: [['Uncordon', `kubectl uncordon ${n.name}`], ['Or drain', `kubectl drain ${n.name} --ignore-daemonsets --delete-emptydir-data`]] });
    }
    const order = { high: 0, medium: 1, low: 2, info: 3 };
    F.sort((a, b) => order[a.sev] - order[b.sev]);
    return { nodes: nodeList, groups, findings: F, score, hot, removable, priced: !!price, hasMetrics: !!Object.keys(topP).length };
  }

  async function run() {
    busy = true; error = null; rerender();
    try {
      const t = tgt();
      const [nodes, pods] = await Promise.all([
        invoke('kget', { target: t, resource: 'nodes', namespace: '', selector: null }),
        invoke('kget', { target: t, resource: 'pods', namespace: '', selector: null }),
      ]);
      let topN = {}; let topP = {};
      try { topN = KD.parseTopNodes(await invoke('ktop', { target: t, kind: 'nodes', namespace: '' })); } catch { /* no metrics-server */ }
      try { topP = KD.parseTopPods(await invoke('ktop', { target: t, kind: 'pods', namespace: '' })); } catch { /* no metrics-server */ }
      result = { ctx: S.cur.name, at: Date.now(), ...analyze(nodes.items, pods.items, topN, topP) };
    } catch (e) { error = String(e && e.message ? e.message : e); }
    busy = false; rerender();
  }

  const sevCls = { high: 'bad', medium: 'warn', low: 'dim', info: 'dim' };
  function renderFinding(f) {
    const body = h('div', { class: 'card', style: 'margin-bottom:10px' },
      h('div', {}, h('span', { class: 'pill ' + sevCls[f.sev] }, f.sev.toUpperCase()), ' ', h('b', {}, f.title)),
      f.pre ? h('pre', { class: 'mono', style: 'white-space:pre-wrap;margin:6px 0' }, f.detail) : h('div', { style: 'margin:6px 0' }, f.detail));
    if (f.table) {
      body.append(h('table', {}, h('thead', {}, h('tr', {}, ['Workload', 'Pods', 'Request now (cpu/mem)', 'Usage now', 'Suggested', f.table.some((x) => x.money !== null) ? '$/month' : '', ''].map((x) => h('th', {}, x)))),
        h('tbody', {}, f.table.map((x) => h('tr', {}, h('td', { title: x.name }, x.name), h('td', {}, x.replicas), h('td', {}, x.cur), h('td', {}, x.use), h('td', {}, x.sug),
          h('td', {}, x.money === null || x.money === undefined ? '' : KD.money(x.money)), h('td', {}, x.cmd ? h('button', { onclick: () => KD.copy(x.cmd) }, 'Copy cmd') : ''))))));
    }
    for (const [label, text] of f.cmds || []) body.append(KD.codeBlock(text, label));
    if (f.note) body.append(h('div', { class: 'dim' }, f.note));
    return body;
  }

  KD.advisor = function (c) {
    c.append(h('h2', {}, 'Cluster optimizer'));
    c.append(h('div', { class: 'dim', style: 'margin-bottom:8px' }, 'Read-only analysis of how requests and usage are spread across nodes. Nothing is changed - you get commands to review and run.'));
    c.append(h('div', { class: 'toolbar', style: 'border:0;padding:0 0 8px' }, h('button', { class: 'primary', disabled: busy, onclick: run }, busy ? 'Analyzing…' : (result ? 'Re-analyze' : 'Analyze cluster'))));
    if (error) c.append(h('div', { class: 'card bad' }, error));
    if (!result || result.ctx !== S.cur.name) { if (!busy) c.append(h('div', { class: 'dim' }, 'Click “Analyze cluster” to start.')); return; }
    const r = result;
    c.append(h('div', { class: 'cards' },
      card2(r.score === null ? 'n/a' : r.score + '/100', 'Balance score', r.score === null ? '' : r.score >= 80 ? 'ok' : r.score >= 60 ? 'warn' : 'bad'),
      card2(r.nodes.length, 'Nodes'), card2(r.hot.length, 'Hot nodes', r.hot.length ? 'bad' : 'ok'),
      card2(r.removable, 'Nodes removable', r.removable ? 'warn' : 'ok'), card2(r.findings.filter((f) => f.sev === 'high').length, 'High-priority findings')));
    if (!r.hasMetrics) c.append(h('div', { class: 'card warn', style: 'margin-bottom:10px' }, 'metrics-server data unavailable: right-sizing and OOM checks are limited to request-based analysis.'));
    c.append(h('h2', {}, 'Nodes'));
    const rows = [...r.nodes].sort((a, b) => b.load - a.load).map((n) => h('tr', {},
      h('td', {}, n.name), h('td', { class: 'dim' }, n.group), h('td', { class: 'dim' }, n.zone),
      h('td', {}, KD.bar(n.cpuPct, n.cpuPct > 85 ? 'warn' : ''), ' ' + KD.pct(n.cpuPct)), h('td', {}, KD.bar(n.memPct, n.memPct > 85 ? 'warn' : ''), ' ' + KD.pct(n.memPct)),
      h('td', {}, `${n.pods.length}/${n.maxPods}`), h('td', {}, n.use ? `${KD.pct(n.use.cpuPct)} / ${KD.pct(n.use.memPct)}` : '–'),
      h('td', {}, h('span', { class: n.ready ? (n.cordoned ? 'warn' : 'ok') : 'bad' }, !n.ready ? 'NotReady' : n.cordoned ? 'Cordoned' : 'Ready'))));
    c.append(h('table', {}, h('thead', {}, h('tr', {}, ['Node', 'Group', 'Zone', 'CPU requested', 'Mem requested', 'Pods', 'Usage cpu/mem', 'State'].map((x) => h('th', {}, x)))), h('tbody', {}, rows)));
    c.append(h('h2', {}, `Recommendations (${r.findings.length})`));
    if (!r.findings.length) c.append(h('div', { class: 'ok' }, 'No issues found - the cluster looks well balanced.'));
    for (const f of r.findings) c.append(renderFinding(f));
    c.append(h('div', { class: 'dim' }, `Analyzed ${new Date(r.at).toLocaleTimeString()} · balance score = 100 − 2.5 × average std-dev of node load (CPU/mem requests) within each node group`));
  };
  const card2 = (n, l, cls) => h('div', { class: 'card' }, h('div', { class: 'n ' + (cls || '') }, n), h('div', { class: 'l' }, l));
  KD._analyze = analyze; // exposed for tests
})(window.KD);
