/**
 * A cover picture drawn by the agent, as SVG. It is never used as written: it is
 * parsed and written out again with only shapes, groups and gradients, so it
 * cannot read files, fetch links, run anything or take unbounded time to draw.
 */
import { XMLParser, XMLValidator } from 'fast-xml-parser';

import { UserFacingError } from '../util/errors.js';

export const MAX_DRAWING_CHARS = 60_000;
const MAX_ELEMENTS = 1500;
const MAX_DEPTH = 20;

/** No <image>, <use>, <text>, <style>, <script>, <pattern> or <filter>. */
const ELEMENTS = new Set(['g', 'defs', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'linearGradient', 'radialGradient', 'stop', 'clipPath']);
const ATTRIBUTES = new Set([
  'd', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy', 'width', 'height', 'points', 'transform',
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
  'stroke-dasharray', 'stroke-dashoffset', 'opacity', 'id', 'offset', 'stop-color', 'stop-opacity', 'gradientUnits', 'gradientTransform',
  'spreadMethod', 'clip-path', 'clip-rule', 'clipPathUnits', 'paint-order',
]);
/** Harmless attributes that are simply left out. */
const IGNORED = /^(xmlns(:.*)?|version|class|data-.*|aria-.*|role|xml:space)$/;

export interface Drawing {
  /** "minX minY width height" of the drawing's own coordinates. */
  viewBox: string;
  /** Cleaned markup, ready to place inside an <svg>. */
  body: string;
}

const refuse = (why: string) =>
  new UserFacingError(
    'bad_drawing',
    `That drawing cannot be used: ${why}.`,
    `Send one <svg viewBox="0 0 638 1011"> using only ${[...ELEMENTS].join(', ')}, with colours as attributes (fill="#…"), no style, text or images.`,
  );

type Node = Record<string, unknown> & { ':@'?: Record<string, string> };

export function readDrawing(source: string): Drawing {
  if (source.length > MAX_DRAWING_CHARS) throw refuse(`it is longer than ${MAX_DRAWING_CHARS} characters`);
  const svg = source.replace(/<!--[\s\S]*?-->/g, '').trim();
  if (/<!|&/.test(svg)) throw refuse('declarations and "&" entities are not allowed');
  if (XMLValidator.validate(svg) !== true) throw refuse('it is not well-formed XML');

  const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false, parseAttributeValue: false });
  const roots = (parser.parse(svg) as Node[]).filter(node => !Object.keys(node).some(k => k.startsWith('?') || k === '#text'));
  const root = roots[0];
  if (roots.length !== 1 || !root || !('svg' in root)) throw refuse('it must be a single <svg> element');

  const viewBox = (root[':@']?.viewBox ?? '').trim().split(/[\s,]+/).map(Number);
  if (viewBox.length !== 4 || !viewBox.every(Number.isFinite) || viewBox[2]! <= 0 || viewBox[3]! <= 0) throw refuse('the <svg> needs a viewBox such as "0 0 638 1011"');

  let elements = 0;
  const value = (name: string, raw: string): string => {
    if (/[<>"'\\{};@]|javascript:/i.test(raw)) throw refuse(`the value of "${name}" has characters that are not allowed`);
    // Only references to things inside this drawing; ids are renamed so they cannot clash with the cover's own.
    const local = raw.replace(/url\(\s*#([A-Za-z_][\w.-]*)\s*\)/g, 'url(#drawn-$1)');
    if (/url\((?!#drawn-)/i.test(local)) throw refuse(`"${name}" may only point at something inside the drawing, as url(#id)`);
    return name === 'id' ? `drawn-${local}` : local;
  };
  const write = (nodes: Node[], depth: number): string => {
    if (depth > MAX_DEPTH) throw refuse('it is nested too deeply');
    let out = '';
    for (const node of nodes) {
      const tag = Object.keys(node).find(k => k !== ':@');
      if (!tag || tag === '#text' || tag === 'title' || tag === 'desc') continue;
      if (!ELEMENTS.has(tag)) throw refuse(`<${tag}> is not allowed`);
      if (++elements > MAX_ELEMENTS) throw refuse(`it has more than ${MAX_ELEMENTS} shapes`);
      let attributes = '';
      for (const [name, raw] of Object.entries(node[':@'] ?? {})) {
        if (IGNORED.test(name)) continue;
        if (!ATTRIBUTES.has(name)) throw refuse(`the attribute "${name}" on <${tag}> is not allowed`);
        attributes += ` ${name}="${value(name, String(raw))}"`;
      }
      const inside = write((node[tag] as Node[] | undefined) ?? [], depth + 1);
      out += inside ? `<${tag}${attributes}>${inside}</${tag}>` : `<${tag}${attributes}/>`;
    }
    return out;
  };
  const body = write(root.svg as Node[], 0);
  if (!body) throw refuse('it is empty');
  return { viewBox: viewBox.join(' '), body };
}
