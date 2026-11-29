'use strict';
// Shared by every view. MCP Apps (spec 2026-01-26): a small JSON-RPC conversation with the host over postMessage.
// Text from feeds, cards and file names is only ever set as text, never as markup.

const view = (() => {
  const pending = new Map();
  let nextId = 1;
  const post = message => window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
  const notify = (method, params) => post({ method, params });
  const request = (method, params) => {
    const id = nextId++;
    post({ id, method, params });
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  };

  const api = {
    host: {},
    /** Calls one of this server's tools. Rejects with the tool's own message when it fails. */
    async call(name, args) {
      const result = await request('tools/call', { name, arguments: args ?? {} });
      if (result?.isError) throw new Error(api.text(result).split('\n')[0].replace(/^Error \([a-z_]+\): /, '') || 'That did not work.');
      return result;
    },
    text: result => (result?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n'),
    /** The JSON that follows a tool's summary line. */
    json(result) {
      const text = api.text(result);
      const at = text.indexOf('\n\n');
      return at < 0 ? undefined : JSON.parse(text.slice(at + 2));
    },
    openLink: url => request('ui/open-link', { url }),
    say: text => request('ui/message', { role: 'user', content: [{ type: 'text', text }] }),
    /** Tells the model what the parent did here, so it does not do it again. */
    remember(text) {
      if (api.host.updateModelContext) request('ui/update-model-context', { content: [{ type: 'text', text }] }).catch(() => {});
    },
    start(name, onResult) {
      window.addEventListener('message', event => {
        if (event.source !== window.parent) return;
        const m = event.data;
        if (!m || m.jsonrpc !== '2.0') return;
        if (m.method === undefined) {
          const waiting = pending.get(m.id);
          if (!waiting) return;
          pending.delete(m.id);
          return m.error ? waiting.reject(new Error(m.error.message || 'The app refused the request.')) : waiting.resolve(m.result);
        }
        if (m.method === 'ui/notifications/tool-result') {
          document.getElementById('content').replaceChildren(); // the loading placeholder
          return onResult(m.params);
        }
        if (m.method === 'ui/notifications/tool-cancelled') return status('This was cancelled.');
        if (m.method === 'ui/notifications/host-context-changed') return applyContext(m.params);
        if (m.id !== undefined) {
          if (m.method === 'ping' || m.method === 'ui/resource-teardown') return post({ id: m.id, result: {} });
          post({ id: m.id, error: { code: -32601, message: 'Method not found' } });
        }
      });
      new ResizeObserver(() => notify('ui/notifications/size-changed', { height: Math.ceil(document.documentElement.getBoundingClientRect().height) }))
        .observe(document.documentElement);
      request('ui/initialize', {
        protocolVersion: '2026-01-26',
        appInfo: { name, version: '1.0.0' },
        appCapabilities: { availableDisplayModes: ['inline'] },
      }).then(result => {
        api.host = result?.hostCapabilities ?? {};
        applyContext(result?.hostContext);
        notify('ui/notifications/initialized', {});
      }).catch(() => status('This app could not show the screen. Carry on in the chat.'));
    },
  };

  function applyContext(context) {
    if (!context) return;
    if (context.theme) document.documentElement.dataset.theme = context.theme;
  }
  return api;
})();

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(c => c !== undefined && c !== null && c !== false));
  return node;
}

// Drawn icons, so they look the same on every computer.
// The rounded font travels inside the page as bytes, so no network or font permission is needed.
(() => {
  const encoded = '/*font-base64*/';
  if (encoded.startsWith('/*') || !window.FontFace) return;
  const bytes = Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));
  new FontFace('Yoto Cards Round', bytes).load().then(font => document.fonts.add(font)).catch(() => {});
})();

// Our mark: a pixel music note, as on the extension's icon.
(() => {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({ width: 28, height: 28, viewBox: '0 0 8 8', 'aria-hidden': 'true', 'shape-rendering': 'crispEdges' })) svg.setAttribute(k, v);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M4 0h1v7h-1z M5 1h1v1h1v2h-1v-1h-1z M2 5h2v3h-2z M1 6h1v1h-1z');
  path.setAttribute('fill', 'currentColor');
  svg.append(path);
  const header = document.querySelector('header');
  const words = document.createElement('div');
  words.className = 'words';
  words.append(...header.childNodes);
  const mark = document.createElement('span');
  mark.className = 'brand';
  mark.append(svg);
  header.append(mark, words);
})();

const PATHS = {
  tick: 'M3 8.5l3.2 3.2L13 4.8',
  up: 'M4 10l4-4 4 4',
  down: 'M4 6l4 4 4-4',
  trash: 'M3 4.5h10M6.5 4.5V3h3v1.5M5 4.5l.6 8.5h4.8l.6-8.5',
  pencil: 'M3 13l.7-2.8 6.8-6.8 2.1 2.1-6.8 6.8L3 13z',
};
function icon(name, size = 18) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({ width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  const path = document.createElementNS(ns, 'path');
  for (const [k, v] of Object.entries({ d: PATHS[name], fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) path.setAttribute(k, v);
  svg.append(path);
  return svg;
}

/** A line of status text; kind is 'busy', 'done', 'bad' or 'question'. */
function note(text, kind) {
  const span = el('span', { className: ['status', kind === 'busy' ? '' : (kind ?? '')].join(' ').trim(), dir: 'auto' });
  if (kind === 'busy') span.append(el('span', { className: 'spinner' }));
  if (kind === 'done') span.append(icon('tick'));
  span.append(el('span', {}, text));
  return span;
}

function action(label, onClick, variant) {
  const button = el('button', { type: 'button', className: variant ? `action ${variant}` : 'action' }, label);
  button.addEventListener('click', onClick);
  return button;
}

function iconButton(name, label, onClick) {
  const button = el('button', { type: 'button', className: 'icon-button', title: label }, icon(name));
  button.setAttribute('aria-label', label);
  button.addEventListener('click', onClick);
  return button;
}

const bar = (...children) => {
  const node = document.getElementById('bar');
  node.replaceChildren(...children);
  node.hidden = children.length === 0;
};
const status = (text, kind) => bar(note(text, kind));
const heading = (title, sub) => {
  document.getElementById('title').textContent = title;
  const line = document.getElementById('sub');
  line.textContent = sub ?? '';
  line.dir = 'auto';
};

const ITEM_STATUS = { pending: 'Waiting', downloading: 'Downloading', uploading: 'Uploading', transcoding: 'Yoto is preparing it', ready: 'Ready', added: 'Added', duplicate: 'Already on the card', failed: 'Failed' };
const DONE = ['completed', 'partial', 'failed', 'interrupted'];

// "3 / 100" or "7:00 / 5:00:00" as a share of the limit, for the meters.
const amount = text => {
  const parts = text.trim().split(':').map(Number);
  return parts.length > 1 ? parts.reduce((total, p) => total * 60 + p, 0) : parseFloat(text) * (/MB/.test(text) ? 1048576 : /KB/.test(text) ? 1024 : 1);
};

/** Shows an upload job and follows it to the end, with a progress bar and Cancel. */
async function followJob(container, job) {
  for (;;) {
    const items = job.items ?? [];
    const finished = items.filter(i => ['added', 'duplicate', 'failed'].includes(i.status)).length;
    const halfway = items.filter(i => !['pending', 'added', 'duplicate', 'failed'].includes(i.status)).length;
    const done = DONE.includes(job.status);
    const share = done ? 1 : (finished + halfway * 0.5) / Math.max(1, items.length);
    const meter = el('div', { className: job.status === 'failed' ? 'meter over' : 'meter' }, el('i'));
    meter.firstChild.style.width = `${Math.round(share * 100)}%`;
    meter.setAttribute('role', 'progressbar');
    meter.setAttribute('aria-valuenow', String(Math.round(share * 100)));
    const list = el('ol', { className: 'list' }, ...items.map((item, i) =>
      el('li', { className: 'row' }, el('span', { className: 'number' }, String(i + 1)),
        el('span', { className: 'grow' }, el('span', { className: 'title', dir: 'auto' }, item.title ?? item.source ?? 'Track'),
          el('span', { className: item.status === 'failed' ? 'sub bad' : item.status === 'added' ? 'sub good' : 'sub' }, item.error ?? item.note ?? ITEM_STATUS[item.status] ?? item.status)))));
    container.replaceChildren(meter, el('div', { style: 'height:12px' }), list);

    if (done) {
      document.getElementById('title').textContent = job.status === 'failed' ? 'Upload failed' : 'Upload finished';
      const added = items.filter(i => i.status === 'added').length;
      if (job.status === 'failed') status(job.error?.message ?? 'Nothing was added.', 'bad');
      else status(`${added} track${added === 1 ? '' : 's'} added${job.status === 'partial' ? '; some failed (see above)' : ''}`, 'done');
      view.remember(`The upload the parent approved on screen has finished (job ${job.jobId}, ${job.status}, ${added} added). Do not upload it again.`);
      return;
    }
    bar(note('Uploading… you can keep chatting', 'busy'), action('Cancel', () => view.call('cancel_job', { job_id: job.jobId }).catch(() => {}), 'secondary'));
    try {
      const next = await view.call('get_job', { job_id: job.jobId, wait_seconds: 2 });
      job = next.structuredContent?.job ?? view.json(next);
      await new Promise(resolve => setTimeout(resolve, 600));
    } catch (error) {
      status(`Lost track of the upload: ${error.message}. Ask in the chat.`, 'bad');
      return;
    }
  }
}

/**
 * A host may draw an old screen again from its first result, so the server is asked what has
 * happened since. When the button was already used, shows that instead and returns true.
 */
async function alreadyDone(container, kind, id, token) {
  if (!view.host.serverTools) return false;
  status('One moment…', 'busy');
  let was;
  try {
    was = (await view.call('screen_state', { kind, id, token })).structuredContent;
  } catch {
    return false;
  }
  if (!was || was.state === 'waiting') return false;
  container.replaceChildren();
  if (was.job) {
    heading('Uploading', was.job.summary);
    followJob(container, was.job);
  } else if (was.state === 'declined') {
    heading('Not uploaded', '');
    status('You chose not to upload this. Nothing changed.');
  } else {
    heading('This screen is out of date', '');
    status('Ask again in the chat.');
  }
  return true;
}
