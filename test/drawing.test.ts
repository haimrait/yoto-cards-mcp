import { describe, expect, it } from 'vitest';

import { readDrawing } from '../src/covers/drawing.js';
import { buildServer } from '../src/mcp/server.js';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { makeTestApp } from './fakes.js';

const wrap = (inside: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 638 1011">${inside}</svg>`;
const scene =
  '<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#123"/><stop offset="1" stop-color="#456"/></linearGradient></defs>' +
  '<!-- sea & sky --><rect width="638" height="1011" fill="url(#sky)"/><g transform="translate(10 20)"><circle cx="319" cy="700" r="180" fill="#f66"/></g>';

describe('a drawing made by the agent', () => {
  it('keeps shapes and gradients, renaming ids so they cannot clash with the cover', () => {
    const { viewBox, body } = readDrawing(wrap(scene));
    expect(viewBox).toBe('0 0 638 1011');
    expect(body).toContain('id="drawn-sky"');
    expect(body).toContain('fill="url(#drawn-sky)"');
    expect(body).toContain('<circle');
    expect(body).not.toContain('<!--');
  });

  it.each([
    ['a picture from a file', '<image href="/etc/passwd" width="10" height="10"/>'],
    ['a script', '<script>alert(1)</script>'],
    ['a reference that can explode', '<use href="#a"/>'],
    ['text', '<text x="1" y="1">hi</text>'],
    ['a style block', '<style>rect{}</style>'],
    ['a style attribute', '<rect style="fill:url(https://x.example/y)" width="1" height="1"/>'],
    ['a link', '<rect href="https://x.example" width="1" height="1"/>'],
    ['an outside paint', '<rect fill="url(https://x.example/y.svg#a)" width="1" height="1"/>'],
    ['an entity', '<rect fill="&x;" width="1" height="1"/>'],
    ['too many shapes', '<rect width="1" height="1"/>'.repeat(1600)],
    ['nothing at all', ''],
  ])('refuses %s', (_name, inside) => {
    expect(() => readDrawing(wrap(inside))).toThrow(/cannot be used/);
  });

  it('refuses a doctype, a missing viewBox and broken XML', () => {
    expect(() => readDrawing(`<!DOCTYPE svg [<!ENTITY a "b">]>${wrap(scene)}`)).toThrow(/cannot be used/);
    expect(() => readDrawing('<svg><rect width="1" height="1"/></svg>')).toThrow(/viewBox/);
    expect(() => readDrawing('<svg viewBox="0 0 1 1"><rect></svg>')).toThrow(/well-formed/);
  });

  it('becomes the first cover options, topped up to four with ready-made layouts', async () => {
    const { app } = await makeTestApp();
    const client = new Client({ name: 't', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await buildServer(app).connect(b);
    await client.connect(a);
    const result = await client.callTool({
      name: 'design_cover',
      arguments: { title: 'ים בלילה', drawings: [{ svg: wrap(scene), idea: 'Night sea' }, { svg: wrap(scene), idea: 'Again', title_at: 'bottom' }] },
    });
    const text = (result.content as { type: string; text?: string }[]).find(c => c.type === 'text')!.text!;
    const options = JSON.parse(text.slice(text.indexOf('\n\n') + 2)) as { style: string; idea?: string }[];
    expect(options.map(o => o.style)).toEqual(['drawing', 'drawing', 'poster', 'framed']);
    expect(options[0]!.idea).toBe('Night sea');

    const bad = await client.callTool({ name: 'design_cover', arguments: { title: 'x', drawings: [{ svg: wrap('<script/>'), idea: 'no' }] } });
    expect(bad.isError).toBe(true);
  });
});
