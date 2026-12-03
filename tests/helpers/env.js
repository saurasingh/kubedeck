'use strict';
// Minimal fake browser so the UI scripts in src/ can run under plain Node (no dependencies).
const fs = require('fs');
const path = require('path');
const vm = require('vm');

class FakeNode {
  constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; }
  append(...k) { this.kids.push(...k); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener() {}
  remove() {}
  set textContent(v) { this.kids = [String(v)]; }
  get scrollTop() { return 0; }
  set scrollTop(_v) {}
}

function setup(over) {
  global.window = global;
  global.Node = FakeNode;
  global.document = {
    createElement: (t) => new FakeNode(t),
    createTextNode: (t) => String(t),
    createElementNS: (_ns, t) => new FakeNode(t),
    body: new FakeNode('body'),
    hidden: false,
    querySelector: () => new FakeNode('c'),
  };
  global.localStorage = { getItem: () => null, setItem() {} };
  global.S = { view: 'cost', cur: { kubeconfig: '/k', name: 'ctx' } };
  global.tgt = () => ({});
  global.toast = () => {};
  global.renderContent = () => {};
  Object.assign(global, over || {});
  vm.runInThisContext(
    "function h(tag, props, ...kids) { const el = document.createElement(tag);" +
    " for (const [k, v] of Object.entries(props || {})) { if (v == null || v === false || typeof v === 'function') continue; el.setAttribute(k, v); }" +
    " for (const kid of kids.flat()) { if (kid == null || kid === false) continue; el.append(kid); } return el; }" +
    ' function clear() {}'
  );
}

function load(files) {
  for (const f of files) {
    vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', '..', 'src', f), 'utf8'), { filename: f });
  }
}

const text = (n) => (typeof n === 'string' ? n : (n.kids || []).map(text).join(' '));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const node = (name, extra) => ({
  metadata: { name, labels: Object.assign({ 'topology.kubernetes.io/zone': 'a', 'node.kubernetes.io/instance-type': 'm5.xlarge' }, (extra && extra.labels) || {}) },
  spec: (extra && extra.spec) || {},
  status: { allocatable: { cpu: '4', memory: '16Gi', pods: '58' }, conditions: [{ type: 'Ready', status: 'True' }] },
});
const pod = (name, ns, nodeName, cpu, mem, owner, ownerName) => ({
  metadata: { name, namespace: ns, labels: { app: (ownerName || name).replace(/-\d+$/, ''), 'pod-template-hash': 'abc' }, ownerReferences: [{ kind: owner || 'ReplicaSet', name: ownerName || name + '-5d8f7c9b4' }] },
  spec: { nodeName, containers: [{ name: 'c', resources: cpu ? { requests: { cpu, memory: mem }, limits: { memory: mem } } : {} }] },
  status: { phase: 'Running', containerStatuses: [{ name: 'c', restartCount: 0 }] },
});

module.exports = { setup, load, text, sleep, node, pod, FakeNode };
