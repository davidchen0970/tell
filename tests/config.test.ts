import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { WS_PATH } from '../shared/protocol';
import { devProxy } from '../vite.config';

describe('開發期代理的接線', () => {
  it('代理路徑就是前後端共用的那個路徑', () => {
    assert.deepEqual(Object.keys(devProxy({})), [WS_PATH]);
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

  it('無效的 PORT 不會拼出半個網址', () => {
    const proxy = devProxy({ PORT: '' });
    assert.equal(proxy[WS_PATH]?.target, 'ws://127.0.0.1:4000');
  });
});
