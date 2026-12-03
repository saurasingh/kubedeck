'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { setup, load, node, pod } = require('./helpers/env');

setup();
load(['kd-util.js', 'advisor.js']);
KD.unitPrices = () => ({ cpuCoreHr: 0.02, gibHr: 0.003, nodePrice: { n1: 0.2, n2: 0.2, n3: 0.2, n4: 0.2 } });

function cluster() {
  const nodes = [node('n1'), node('n2', { labels: { 'topology.kubernetes.io/zone': 'b' } }), node('n3', { labels: { 'topology.kubernetes.io/zone': 'c' } }), node('n4')]
    .map((n) => { n.metadata.labels['eks.amazonaws.com/nodegroup'] = 'ng1'; return n; });
  const pods = [];
  for (let i = 0; i < 6; i++) pods.push(pod('api-' + i, 'prod', 'n1', '500m', '2Gi', 'ReplicaSet', 'api-5d8f7c9b4'));
  pods.push(pod('web-0', 'prod', 'n2', '100m', '128Mi', 'ReplicaSet', 'web-5d8f7c9b4'));
  pods.push(pod('web-1', 'prod', 'n3', '100m', '128Mi', 'ReplicaSet', 'web-5d8f7c9b4'));
  pods.push(pod('batch-0', 'prod', 'n1', null, null, 'ReplicaSet', 'batch-5d8f7c9b4'));
  pods.push(pod('ds-0', 'prod', 'n1', '100m', '100Mi', 'DaemonSet', 'ds'));
  const topP = {};
  for (let i = 0; i < 6; i++) topP['prod/api-' + i] = { cpu: 0.05, mem: 300 * 1048576 };
  return { nodes, pods, topP };
}

test('flags the hot node and gives a drain command', () => {
  const { nodes, pods, topP } = cluster();
  const r = KD._analyze(nodes, pods, {}, topP);
  assert.deepStrictEqual(r.hot.map((n) => n.name), ['n1']);
  const hot = r.findings.find((f) => f.title === 'Hot node: n1');
  assert.ok(hot, 'hot node finding');
  assert.match(hot.cmds[0][1], /kubectl drain n1 --ignore-daemonsets/);
});

test('finds concentrated workload and builds a valid topology-spread patch', () => {
  const { nodes, pods, topP } = cluster();
  const r = KD._analyze(nodes, pods, {}, topP);
  const f = r.findings.find((x) => x.title.includes('api (prod) is concentrated'));
  assert.ok(f, 'concentration finding');
  const m = /-p '(.*)'$/.exec(f.cmds[0][1]);
  assert.ok(m, 'patch command');
  const patch = JSON.parse(m[1]);
  const c = patch.spec.template.spec.topologySpreadConstraints;
  assert.strictEqual(c.length, 2);
  assert.strictEqual(c[0].topologyKey, 'kubernetes.io/hostname');
  assert.strictEqual(c[0].labelSelector.matchLabels['pod-template-hash'], undefined);
});

test('flags pods without requests, over-provisioning and consolidation', () => {
  const { nodes, pods, topP } = cluster();
  const r = KD._analyze(nodes, pods, {}, topP);
  assert.ok(r.findings.some((f) => /no CPU\/memory requests/.test(f.title)));
  const rs = r.findings.find((f) => /request far more than they use/.test(f.title));
  assert.ok(rs && rs.table[0].cmd.startsWith('kubectl set resources deployment/api -n prod'));
  assert.ok(r.removable >= 1);
});

test('platform-specific consolidation advice', () => {
  const { nodes, pods, topP } = cluster();
  const gke = nodes.map((n) => ({ ...n, spec: { providerID: 'gce://p/z/n' } }));
  const r = KD._analyze(gke, pods, {}, topP);
  const f = r.findings.find((x) => /Consolidation/.test(x.title));
  assert.ok(f && /optimize-utilization/.test(f.cmds[0][1]));
});

test('a balanced cluster has no high-priority findings', () => {
  const nodes = [node('a'), node('b')].map((n) => { n.metadata.labels['eks.amazonaws.com/nodegroup'] = 'ng'; return n; });
  const pods = [pod('p1', 'x', 'a', '1', '4Gi', 'ReplicaSet', 'p1-5d8f7c9b4'), pod('p2', 'x', 'b', '1', '4Gi', 'ReplicaSet', 'p2-5d8f7c9b4')];
  const r = KD._analyze(nodes, pods, {}, {});
  assert.strictEqual(r.hot.length, 0);
  assert.ok(!r.findings.some((f) => f.sev === 'high'));
});
