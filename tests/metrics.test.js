'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { setup, load, text, sleep, node, pod, FakeNode } = require('./helpers/env');

let tick = 0;
setup({
  S: { view: 'mnodes', cur: { kubeconfig: '/k', name: 'ctx' } },
  invoke: async (c, a) => {
    if (c === 'kget') return a.resource === 'nodes' ? { items: [node('n1'), node('n2')] } : { items: [pod('api-1', 'prod', 'n1', '500m', '1Gi'), pod('api-2', 'prod', 'n2', '500m', '1Gi'), pod('db-0', 'data', 'n2', '1', '4Gi')] };
    if (c === 'ktop') {
      tick++;
      return a.kind === 'nodes'
        ? `n1 ${1000 + tick * 50}m ${25 + tick}% ${6000 + tick * 100}Mi 40%\nn2 800m 20% 5000Mi 31%`
        : `prod api-1 ${200 + tick * 10}m ${300 + tick}Mi\nprod api-2 150m 280Mi\ndata db-0 700m 3500Mi`;
    }
    throw new Error('unexpected ' + c);
  },
});
load(['kd-util.js', 'metrics.js']);

test('sampler collects time series and aggregates per namespace', async () => {
  KD.mx.start();
  await sleep(50);
  for (let i = 0; i < 4; i++) await KD.mx.sample();
  assert.ok(KD.mx.samples.length >= 4);
  const l = KD.mx.latest();
  assert.strictEqual(l.podCount, 3);
  assert.deepStrictEqual(Object.keys(l.ns).sort(), ['data', 'prod']);
  assert.ok(l.cpu > 1.5 && l.cpu < 3);
});

test('overview shows pods vs max pods and three graphs', () => {
  const ov = { nodes: [node('n1'), node('n2')], pods: [pod('a', 'p', 'n1', '500m', '1Gi'), pod('b', 'p', 'n2', '1', '2Gi')], top: {} };
  const c = new FakeNode('c');
  KD.overviewCharts(c, ov);
  const t = text(c);
  assert.match(t, /Capacity/);
  assert.match(t, /max pods 116/);           // 2 nodes x 58
  assert.match(t, /Pods reporting metrics/);
});

test('node and pod metric pages render', async () => {
  S.view = 'mnodes';
  KD.mnodes(new FakeNode('c'));
  await sleep(30);
  const c1 = new FakeNode('c'); KD.mnodes(c1);
  assert.match(text(c1), /Pods running vs max/);
  S.view = 'mpods';
  const c2 = new FakeNode('c'); KD.mpods(c2);
  await sleep(30);
  const c3 = new FakeNode('c'); KD.mpods(c3);
  assert.match(text(c3), /Top pods by CPU/);
});

test('drawer charts render for pod and node', () => {
  assert.ok(KD.mx.drawer('pod', 'prod', 'api-1', pod('api-1', 'prod', 'n1', '500m', '1Gi')).kids.length >= 3);
  assert.ok(KD.mx.drawer('node', '', 'n1', {}).kids.length >= 3);
});

test('missing metrics-server is reported, not thrown', async () => {
  KD.mx.stop();
  global.invoke = async (c) => { if (c === 'ktop') throw new Error('Metrics API not available'); return { items: [node('n1')] }; };
  KD.mx.start();
  await sleep(50);
  const c = new FakeNode('c');
  KD.overviewCharts(c, { nodes: [node('n1')], pods: [], top: {} });
  assert.match(text(c), /No usage data/);
  KD.mx.stop();
});
