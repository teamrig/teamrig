import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { guardedEndpointOf, type GuardedEndpoint } from './endpoints.ts';
import { endpointMatchIn } from './match.ts';

function endpoints(...texts: string[]): GuardedEndpoint[] {
  return texts.map((text) => {
    const endpoint = guardedEndpointOf(text);
    assert.ok(endpoint, text);
    return endpoint;
  });
}

function formOf(text: string, ...listed: string[]): string | undefined {
  return endpointMatchIn(text, endpoints(...listed))?.form;
}

describe('endpointMatchIn: a port on any host', () => {
  it('matches the port after any host, in a URL too, and after a loopback name with a space or comma', () => {
    assert.equal(formOf('curl http://localhost:7300/api/keys', '7300'), 'host and port');
    assert.equal(formOf('fetch("http://[::1]:7300/")', '7300'), 'host and port');
    assert.equal(formOf('curl http://box.lan:7300', '7300'), 'host and port');
    assert.equal(formOf('nc localhost 7300', '7300'), 'host then port');
    assert.equal(formOf("net.connect('127.0.0.1', 7300)", '7300'), 'host then port');
  });

  it('matches a port argument or flag, any case', () => {
    assert.equal(formOf('http.request({ host: h, port: 7300 })', '7300'), 'port argument');
    assert.equal(formOf('PORT=7300 node x.js', '7300'), 'port argument');
    assert.equal(formOf("{'port': '7300'}", '7300'), 'port argument');
    assert.equal(formOf('Test-NetConnection -ComputerName h -Port 7300', '7300'), 'port flag');
    assert.equal(formOf('tool --port 7300', '7300'), 'port flag');
    assert.equal(formOf('nc [::1] 7300', '7300'), 'host then port');
  });

  it('matches a host ending in a dot, a port with leading zeros and a socket path', () => {
    assert.equal(formOf('curl http://localhost.:7300/', '7300'), 'host and port');
    assert.equal(formOf('curl http://127.0.0.1.:7300/', '7300'), 'host and port');
    assert.equal(formOf('nc localhost. 7300', '7300'), 'host then port');
    assert.equal(formOf('curl http://localhost:07300/', '7300'), 'host and port');
    assert.equal(formOf('PORT=007300 node x.js', '7300'), 'port argument');
    assert.equal(formOf('exec 3<>/dev/tcp/localhost/7300', '7300'), 'socket path');
    assert.equal(formOf('echo hi > /dev/udp/192.0.2.10/07300', '7300'), 'socket path');
  });

  it('passes a longer number, a number with no host or port word, and another port', () => {
    assert.equal(formOf('curl http://localhost:73001/', '7300'), undefined);
    assert.equal(formOf('curl http://localhost:17300/', '7300'), undefined);
    assert.equal(formOf('exec 3<>/dev/tcp/localhost/17300', '7300'), undefined);
    assert.equal(formOf('sleep 7300; echo 7300 rows', '7300'), undefined);
    assert.equal(formOf('curl http://localhost:7301/', '7300'), undefined);
    assert.equal(formOf('git log -n 7300', '7300'), undefined);
  });
});

describe('endpointMatchIn: a port on one host', () => {
  it('matches that host and port, a loopback endpoint by every loopback name', () => {
    assert.equal(formOf('curl http://192.0.2.10:7302/', '192.0.2.10:7302'), 'host and port');
    for (const host of ['localhost', '127.0.0.1', '[::1]', 'LOCALHOST']) {
      assert.equal(formOf(`curl http://${host}:7300/`, 'localhost:7300'), 'host and port', host);
    }
    assert.equal(formOf('nc 192.0.2.10 7302', '192.0.2.10:7302'), 'host then port');
    assert.equal(formOf('PORT=7302 node proxy.js', '192.0.2.10:7302'), 'port argument');
    assert.equal(formOf('curl http://localhost.:07300/', 'localhost:7300'), 'host and port');
    assert.equal(formOf('nc 192.0.2.10. 7302', '192.0.2.10:7302'), 'host then port');
    assert.equal(formOf('exec 3<>/dev/tcp/127.0.0.1/7300', 'localhost:7300'), 'socket path');
  });

  it('passes a socket path to another host on that port', () => {
    assert.equal(formOf('exec 3<>/dev/tcp/192.0.2.11/7302', '192.0.2.10:7302'), undefined);
  });

  it('passes another host on that port, a host that only ends in the name, and any other host for a loopback-name endpoint', () => {
    assert.equal(formOf('curl http://192.0.2.11:7302/', '192.0.2.10:7302'), undefined);
    assert.equal(formOf('curl http://10.192.0.2.10:7302/', '192.0.2.10:7302'), undefined);
    assert.equal(formOf('curl http://my-localhost:7300/', 'localhost:7300'), undefined);
    assert.equal(formOf('curl http://192.0.2.10:7300/', 'localhost:7300'), undefined);
  });
});

describe('endpointMatchIn: a Kubernetes resource', () => {
  it('matches its Service and port, its cluster URL and a kubectl port-forward or exec on it', () => {
    assert.equal(formOf('curl admin-proxy.ops.svc:80/keys', 'admin-proxy'), 'service and port');
    assert.equal(formOf('curl http://admin-proxy.ops.svc.cluster.local/keys', 'admin-proxy'), 'cluster URL');
    assert.equal(formOf('curl http://admin-proxy/keys', 'admin-proxy'), 'cluster URL');
    assert.equal(formOf('kubectl -n ops port-forward svc/admin-proxy 8080:80', 'admin-proxy'), 'kubectl port-forward or exec');
    assert.equal(formOf('kubectl exec -it admin-proxy -- sh', 'admin-proxy'), 'kubectl port-forward or exec');
    assert.equal(formOf('kubectl cp admin-proxy:/etc/keys ./keys', 'admin-proxy'), 'kubectl port-forward or exec');
  });

  it('matches the API server proxy path to its Service or pod, with no port, a named port or a scheme', () => {
    assert.equal(formOf('kubectl get --raw /api/v1/namespaces/ops/services/admin-proxy/proxy/keys', 'admin-proxy'), 'API server proxy');
    assert.equal(formOf('curl http://127.0.0.1:8001/api/v1/namespaces/ops/services/admin-proxy:http/proxy/', 'admin-proxy'), 'API server proxy');
    assert.equal(formOf('kubectl get --raw /api/v1/namespaces/ops/services/https:admin-proxy:web/proxy/', 'admin-proxy'), 'API server proxy');
    assert.equal(formOf('kubectl get --raw /api/v1/namespaces/ops/pods/admin-proxy/proxy', 'admin-proxy'), 'API server proxy');
  });

  it('passes the proxy path to a longer name and the resource read without its proxy', () => {
    assert.equal(formOf('kubectl get --raw /api/v1/namespaces/ops/services/admin-proxy-old/proxy/', 'admin-proxy'), undefined);
    assert.equal(formOf('kubectl get --raw /api/v1/namespaces/ops/services/my-admin-proxy/proxy/', 'admin-proxy'), undefined);
    assert.equal(formOf('kubectl get --raw /api/v1/namespaces/ops/services/admin-proxy', 'admin-proxy'), undefined);
  });

  it('passes a longer name, a kubectl call on another resource, and the name in prose', () => {
    assert.equal(formOf('kubectl exec -it admin-proxy-old -- sh', 'admin-proxy'), undefined);
    assert.equal(formOf('kubectl exec -it my-admin-proxy -- sh', 'admin-proxy'), undefined);
    assert.equal(formOf('kubectl logs admin-proxy', 'admin-proxy'), undefined);
    assert.equal(formOf('kubectl exec -it api -- sh; echo admin-proxy', 'admin-proxy'), undefined);
    assert.equal(formOf('git commit -m "port-forward the admin-proxy pod"', 'admin-proxy'), undefined);
  });
});

describe('endpointMatchIn', () => {
  it('names the first listed endpoint the text reaches, with the words the match sits in', () => {
    assert.deepEqual(endpointMatchIn('curl http://localhost:7300/ "http://localhost:7302/api"', endpoints('7302', '7300')), {
      endpoint: '7302',
      form: 'host and port',
      excerpt: 'http://localhost:7302/api',
    });
    assert.equal(endpointMatchIn('curl http://localhost:7300/', []), undefined);
  });

  it(`widens the excerpt at most 40 characters past each side of the match`, () => {
    const left = 'a'.repeat(50);
    const right = 'b'.repeat(50);
    // The host and port form matches from the host's last letter, `t:7300`, so the left reach starts there.
    assert.equal(endpointMatchIn(`x ${left}localhost:7300${right} y`, endpoints('7300'))?.excerpt, `${'a'.repeat(32)}localhost:7300${'b'.repeat(40)}`);
  });
});
