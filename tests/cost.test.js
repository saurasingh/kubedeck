'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { setup, load, text, sleep, FakeNode } = require('./helpers/env');

const nodes = { items: [{ metadata: { name: 'n1', labels: { 'node.kubernetes.io/instance-type': 'Standard_D4s_v5' } }, spec: { providerID: 'azure:///x' }, status: { allocatable: { cpu: '4', memory: '16Gi' } } }] };
const day = (d, t) => ({ ns1: { name: 'ns1', start: d + 'T00:00:00Z', totalCost: t, cpuCost: t / 2, ramCost: t / 4, pvCost: t / 8, networkCost: t / 8 }, __idle__: { name: '__idle__', start: d + 'T00:00:00Z', totalCost: 1 } });
setup({
  invoke: async (c, a) => {
    if (c === 'cost_info') return { execCommand: 'kubelogin', server: 'https://x.azmk8s.io' };
    if (c === 'kget') return a.resource === 'nodes' ? nodes : { items: [] };
    if (c === 'cost_opencost') return { source: { namespace: 'opencost', service: 'opencost', port: '9003', path: '/allocation/compute' }, data: [day('2026-11-27', 10), day('2026-11-28', 12), day('2026-11-29', 5)] };
    throw new Error('unexpected ' + c);
  },
});
load(['kd-util.js', 'metrics.js', 'cost.js']);

test('platform detection', () => {
  assert.strictEqual(KD.detectProvider([{ spec: { providerID: 'aws:///x' } }]), 'aws');
  assert.strictEqual(KD.detectProvider([{ spec: { providerID: 'azure:///x' } }]), 'azure');
  assert.strictEqual(KD.detectProvider([{ spec: { providerID: 'gce://p/z/n' } }]), 'gcp');
  assert.strictEqual(KD.detectProvider([], 'doctl', ''), 'digitalocean');
  assert.strictEqual(KD.detectProvider([], '', 'https://a.eks.amazonaws.com'), 'aws');
  assert.strictEqual(KD.detectProvider([{ spec: { providerID: 'k3s://x' } }]), 'onprem');
});

test('unit parsers', () => {
  assert.strictEqual(KD.cpu('250m'), 0.25);
  assert.strictEqual(KD.cpu('2'), 2);
  assert.strictEqual(KD.cpu('1500000000n'), 1.5);
  assert.strictEqual(KD.mem('1Gi'), 1073741824);
  assert.strictEqual(KD.mem('512Mi'), 536870912);
});

test('OpenCost flow: detects Azure, loads days, projects month/year', async () => {
  const c = new FakeNode('c');
  KD.cost(c);
  await sleep(30);
  const e = KD._t.entry();
  assert.strictEqual(e.provider, 'azure');
  assert.strictEqual(e.source, 'opencost');
  await KD._t.loadOC(e);
  assert.strictEqual(e.oc.days.length, 3);
  for (const tab of ['daily', 'monthly', 'yearly']) {
    e.tab = tab;
    const c2 = new FakeNode('c'); KD.cost(c2);
    assert.match(text(c2), /Projected/);
    if (tab !== 'daily') assert.match(text(c2), /PROJECTIONS/);
  }
});

test('rate card prices nodes and feeds unit prices to the optimizer', async () => {
  const e = KD._t.entry();
  e.source = 'rate';
  await KD._t.loadRate(e);
  assert.ok(Math.abs(e.rate.hourly - (4 * 0.031611 + 16 * 0.004237)) < 1e-9);
  assert.ok(KD.unitPrices() && KD.unitPrices().cpuCoreHr === 0.031611);
  const c = new FakeNode('c'); KD.cost(c);
  assert.match(text(c), /Nodes total/);
});
