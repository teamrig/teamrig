import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { guardedEndpointOf } from './endpoints.ts';

describe('guardedEndpointOf', () => {
  it('reads a bare number as a port, never as a resource name', () => {
    assert.deepEqual(guardedEndpointOf('7300'), { kind: 'port', port: 7300, text: '7300' });
    assert.deepEqual(guardedEndpointOf('1'), { kind: 'port', port: 1, text: '1' });
    assert.deepEqual(guardedEndpointOf('65535'), { kind: 'port', port: 65_535, text: '65535' });
  });

  it('reads a host and port, the host in lower case, an IPv6 host in brackets', () => {
    assert.deepEqual(guardedEndpointOf('192.0.2.10:7302'), { kind: 'host-port', host: '192.0.2.10', port: 7302, text: '192.0.2.10:7302' });
    assert.deepEqual(guardedEndpointOf('LocalHost:7300'), { kind: 'host-port', host: 'localhost', port: 7300, text: 'LocalHost:7300' });
    assert.deepEqual(guardedEndpointOf('[::1]:7300'), { kind: 'host-port', host: '[::1]', port: 7300, text: '[::1]:7300' });
  });

  it('reads a Kubernetes name as a resource', () => {
    assert.deepEqual(guardedEndpointOf('admin-proxy'), { kind: 'resource', name: 'admin-proxy', text: 'admin-proxy' });
    assert.deepEqual(guardedEndpointOf('a1'), { kind: 'resource', name: 'a1', text: 'a1' });
  });

  it('refuses a port out of range, a host with no port, a name that is no DNS label, and an empty item', () => {
    for (const text of ['0', '65536', '99999', 'host:0', 'host:70000', '::1', 'Admin-Proxy', '-proxy', 'proxy-', 'a_b', 'a.b', '', ' 7300', 'http://x:1', 'a'.repeat(64)]) {
      assert.equal(guardedEndpointOf(text), undefined, text);
    }
  });
});
