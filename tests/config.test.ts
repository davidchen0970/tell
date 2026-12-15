import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { VERIFY_PATH_PREFIX, WS_PATH } from '../shared/protocol';
import { devProxy, httpTargetOf } from '../vite.config';

describe('開發期代理的接線', () => {
  it('代理路徑就是前後端共用的那 2 條路徑', () => {
    assert.deepEqual(Object.keys(devProxy({})), [WS_PATH, VERIFY_PATH_PREFIX]);
  });

  it('沒設定時代理指向本地 4000', () => {
    assert.equal(devProxy({})[WS_PATH]?.target, 'ws://127.0.0.1:4000');
  });

  it('PORT 改變時代理目標跟著走，不用改第 2 處', () => {
    assert.equal(devProxy({ PORT: '4321' })[WS_PATH]?.target, 'ws://127.0.0.1:4321');
  });

  it('明確指定代理目標時勝過 PORT', () => {
    const proxy = devProxy({ PORT: '4321', WS_PROXY_TARGET: 'ws://10.0.0.7:9000' });
    assert.equal(proxy[WS_PATH]?.target, 'ws://10.0.0.7:9000');
  });

  it('代理必須聲明轉發升級請求，否則連線永遠握不上手', () => {
    assert.equal(devProxy({})[WS_PATH]?.ws, true);
  });

  it('驗證端點走同一個目標，但用 http 且不要升級', () => {
    const proxy = devProxy({});
    assert.equal(proxy[VERIFY_PATH_PREFIX]?.target, 'http://127.0.0.1:4000');
    assert.equal(proxy[VERIFY_PATH_PREFIX]?.ws, false);
  });

  it('位址前綴換成對應的 http 前綴，加密的那個也不例外', () => {
    assert.equal(httpTargetOf('ws://127.0.0.1:4000'), 'http://127.0.0.1:4000');
    assert.equal(httpTargetOf('wss://bmc.example/tls'), 'https://bmc.example/tls');
    assert.equal(httpTargetOf('http://already'), 'http://already');
  });

  it('WS_PROXY_TARGET 換了，驗證端點跟著換，不需要第 2 個變數', () => {
    const proxy = devProxy({ WS_PROXY_TARGET: 'wss://10.0.0.7:9443' });
    assert.equal(proxy[WS_PATH]?.target, 'wss://10.0.0.7:9443');
    assert.equal(proxy[VERIFY_PATH_PREFIX]?.target, 'https://10.0.0.7:9443');
  });

  it('無效的 PORT 不會拼出半個網址', () => {
    const proxy = devProxy({ PORT: '' });
    assert.equal(proxy[WS_PATH]?.target, 'ws://127.0.0.1:4000');
  });
});
