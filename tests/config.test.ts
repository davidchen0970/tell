import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ACCOUNT_ADMIN_RESET_PATH,
  ACCOUNT_LOGIN_PATH,
  ACCOUNT_NICKNAME_PATH,
  ACCOUNT_PASSWORD_PATH,
  ACCOUNT_PATH_PREFIX,
  ACCOUNT_SESSION_REVOKE_PATH,
  ACCOUNT_SESSIONS_PATH,
  DEV_HOST,
  DEV_PORT,
  DEV_SAME_MACHINE_ORIGINS,
  ROOM_PATHS,
  ROOM_PATH_PREFIX,
  VERIFY_CONFIRM_PATH,
  VERIFY_PATH_PREFIX,
  VERIFY_REQUEST_PATH,
  VERIFY_SESSION_PATH,
  WS_PATH,
} from '../shared/protocol';
import { reasonLabel } from '../src/lib/rooms-api';
import { codespaceHosts, devProxy, devServerOf, httpTargetOf } from '../vite.config';

describe('development proxy wiring', () => {
  it('the proxy paths are exactly the 4 prefixes the client and the server share', () => {
    assert.deepEqual(Object.keys(devProxy({})), [WS_PATH, VERIFY_PATH_PREFIX, ACCOUNT_PATH_PREFIX, ROOM_PATH_PREFIX]);
  });

  it('with nothing configured the proxy points at local port 4000', () => {
    assert.equal(devProxy({})[WS_PATH]?.target, 'ws://127.0.0.1:4000');
  });

  it('when PORT changes the proxy target follows it, and no 2nd place has to be edited', () => {
    assert.equal(devProxy({ PORT: '4321' })[WS_PATH]?.target, 'ws://127.0.0.1:4321');
  });

  it('an explicitly given proxy target wins over PORT', () => {
    const proxy = devProxy({ PORT: '4321', WS_PROXY_TARGET: 'ws://10.0.0.7:9000' });
    assert.equal(proxy[WS_PATH]?.target, 'ws://10.0.0.7:9000');
  });

  it('the proxy must declare that it forwards upgrade requests, or the connection never finishes the handshake', () => {
    assert.equal(devProxy({})[WS_PATH]?.ws, true);
  });

  it('the verification endpoints use the same target, but over http and without upgrade', () => {
    const proxy = devProxy({});
    assert.equal(proxy[VERIFY_PATH_PREFIX]?.target, 'http://127.0.0.1:4000');
    assert.equal(proxy[VERIFY_PATH_PREFIX]?.ws, false);
  });

  it('an address prefix is swapped for the matching http prefix, and the encrypted one is no exception', () => {
    assert.equal(httpTargetOf('ws://127.0.0.1:4000'), 'http://127.0.0.1:4000');
    assert.equal(httpTargetOf('wss://bmc.example/tls'), 'https://bmc.example/tls');
    assert.equal(httpTargetOf('http://already'), 'http://already');
  });

  it('when WS_PROXY_TARGET changes the verification endpoints follow it, and no 2nd variable is needed', () => {
    const proxy = devProxy({ WS_PROXY_TARGET: 'wss://10.0.0.7:9443' });
    assert.equal(proxy[WS_PATH]?.target, 'wss://10.0.0.7:9443');
    assert.equal(proxy[VERIFY_PATH_PREFIX]?.target, 'https://10.0.0.7:9443');
  });

  it('outside a codespace no extra host is trusted', () => {
    assert.deepEqual(codespaceHosts({}), []);
    assert.deepEqual(devServerOf({}).allowedHosts, []);
  });

  it('inside a codespace only this codespace host is trusted', () => {
    assert.deepEqual(codespaceHosts({ CODESPACE_NAME: 'abc-1x2y' }), ['abc-1x2y-5173.github.dev']);
  });

  it('the forwarding domain is taken from the environment, not hardcoded', () => {
    const hosts = codespaceHosts({
      CODESPACE_NAME: 'abc-1x2y',
      GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: 'app.github.dev',
    });
    assert.deepEqual(hosts, ['abc-1x2y-5173.app.github.dev']);
  });

  it('an empty CODESPACE_NAME is not a codespace', () => {
    assert.deepEqual(codespaceHosts({ CODESPACE_NAME: '  ' }), []);
  });

  it('an invalid PORT never assembles half a URL', () => {
    const proxy = devProxy({ PORT: '' });
    assert.equal(proxy[WS_PATH]?.target, 'ws://127.0.0.1:4000');
  });
});

describe('dev server bind address', () => {
  it('is an address literal, because 2 machines can disagree about which family localhost means', () => {
    assert.equal(devServerOf({}).host, '127.0.0.1');
  });

  it('is an IPv4 literal and not a name each host resolves on its own', () => {
    assert.match(devServerOf({}).host, /^(?:\d{1,3}\.){3}\d{1,3}$/);
  });

  it('is not a wildcard, which would trade a bind bug for an exposed dev server', () => {
    assert.notEqual(devServerOf({}).host, '0.0.0.0');
    assert.notEqual(devServerOf({}).host, '::');
  });

  it('the probe, the e2e client and the bind read 1 source, so no family can split them', () => {
    const server = devServerOf({});
    assert.equal(server.host, DEV_HOST);
    assert.equal(server.port, DEV_PORT);
  });
});

describe('same-machine origins trusted by default', () => {
  it('https is trusted beside http, because the editor forwards a port over https too', () => {
    assert.ok(DEV_SAME_MACHINE_ORIGINS.includes(`https://localhost:${String(DEV_PORT)}`));
    assert.ok(DEV_SAME_MACHINE_ORIGINS.includes(`http://localhost:${String(DEV_PORT)}`));
  });

  it('both spellings are listed, because a browser keeps their cookie stores apart', () => {
    assert.ok(DEV_SAME_MACHINE_ORIGINS.includes(`https://127.0.0.1:${String(DEV_PORT)}`));
    assert.ok(DEV_SAME_MACHINE_ORIGINS.includes(`http://127.0.0.1:${String(DEV_PORT)}`));
  });

  it('no origin in the set names a machine other than this one', () => {
    for (const origin of DEV_SAME_MACHINE_ORIGINS) {
      assert.match(origin, /^https?:\/\/(?:localhost|127\.0\.0\.1):\d+$/);
    }
  });
});

describe('every path the client calls is forwarded by the development proxy', () => {
  const forwarded = Object.keys(devProxy({}));

  function covered(path: string): boolean {
    return forwarded.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
  }

  it('covers the account endpoints, because the home page calls them before any room', () => {
    const called = [
      VERIFY_SESSION_PATH,
      VERIFY_REQUEST_PATH,
      VERIFY_CONFIRM_PATH,
      ACCOUNT_LOGIN_PATH,
      ACCOUNT_NICKNAME_PATH,
      ACCOUNT_PASSWORD_PATH,
      ACCOUNT_SESSIONS_PATH,
      ACCOUNT_SESSION_REVOKE_PATH,
      ACCOUNT_ADMIN_RESET_PATH,
    ];
    assert.deepEqual(called.filter((one) => !covered(one)), [], 'the browser would get index.html instead of JSON');
  });

  it('covers all 8 room endpoints, which is the list this test exists to keep honest', () => {
    assert.equal(ROOM_PATHS.length, 8, 'a new room endpoint has to be reachable through the proxy too');
    assert.deepEqual(ROOM_PATHS.filter((one) => !covered(one)), [], 'the browser would get index.html instead of JSON');
  });

  it('answers a non-JSON body as its own failure, never as "cannot reach the server"', () => {
    assert.notEqual(reasonLabel('unexpected_answer'), reasonLabel('network'),
      '2 different faults must not share 1 misleading message');
    assert.match(reasonLabel('unexpected_answer'), /代理/);
  });
});
