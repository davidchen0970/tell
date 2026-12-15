import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { PageShell } from '../src/components/PageShell.tsx';
import { PresenceList, PresenceStrip } from '../src/components/PresenceList.tsx';
import type { Member } from '../shared/protocol.ts';

function member(id: string, name: string): Member {
  return { id, name, joinedAt: 1_700_000_000_000 };
}

const members = [member('m1', '小明'), member('m2', '小安')];

function said(html: string): string {
  return html.replaceAll('<!-- -->', '');
}

describe('the page frame every screen shares', () => {
  it('paints the whole viewport, because a dark card on a white page is the bug this prevents', () => {
    const html = renderToString(createElement(PageShell, { children: '內容' }));

    assert.match(html, /<main class="[^"]*bg-zinc-950/);
    assert.match(html, /<main class="[^"]*h-full/);
    assert.match(html, /<main class="[^"]*overflow-y-auto/);
    assert.match(html, /max-w-2xl/, 'the reading column is part of the frame, not each page s choice');
  });

  it('keeps a full height column for the screens that scroll inside themselves', () => {
    const html = renderToString(createElement(PageShell, { layout: 'fill', children: '內容' }));

    assert.match(html, /<main class="[^"]*flex flex-col/);
    assert.match(html, /<main class="[^"]*overflow-hidden/);
    assert.equal(html.includes('max-w-2xl'), false, 'a chat screen sizes its own columns');
  });

  it('is the same paint on the home page and on the waiting line of the room page', () => {
    const home = renderToString(createElement(PageShell, { children: '首頁' }));
    const filling = renderToString(createElement(PageShell, { layout: 'fill', children: '房間' }));

    for (const html of [home, filling]) {
      assert.match(html, /bg-zinc-950 text-zinc-100/, 'text color belongs to the frame, so no screen forgets it');
    }
  });
});

describe('who is in the room, on every width', () => {
  it('keeps the side rail from the small breakpoint up', () => {
    const html = said(renderToString(createElement(PresenceList, { members, myId: 'm1' })));

    assert.match(html, /class="hidden[^"]*sm:block/);
    assert.match(html, /在場 2 人/);
    assert.match(html, /小明/);
    assert.match(html, /（你）/, 'the marker is its own element, but it has to be on screen');
  });

  it('answers the same question below that breakpoint, where the rail is gone', () => {
    const html = said(renderToString(createElement(PresenceStrip, { members, myId: 'm2' })));

    assert.match(html, /class="[^"]*sm:hidden/, 'the strip exists precisely for the widths that lose the rail');
    assert.match(html, /在場 2 人/);
    assert.match(html, /小安（你）/);
    assert.match(html, /小明/, 'every name is listed, not just a count');
  });

  it('says nobody is in rather than showing an empty separator', () => {
    const html = said(renderToString(createElement(PresenceStrip, { members: [], myId: null })));

    assert.match(html, /在場 0 人/);
    assert.equal(html.includes('、'), false);
  });
});
