// Munimji Simulator front end.
// Vanilla JS. The DOM is built with createElement and textContent only, so
// every message, name, reason and trace detail is shown as plain text.
'use strict';

const $ = (id) => document.getElementById(id);
const KIND_LABEL = { followup: 'Follow-up', refund: 'Refund', charge: 'Charge', payment_record: 'Payment record' };
const TABS = ['activity', 'inbox', 'khata', 'trace', 'evals', 'runlog'];

// Element builder. Props: class, text, attrs, on (event map), hidden, or any DOM property (value, type, disabled).
function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(props)) {
    if (val === undefined || val === null || val === false) continue;
    if (key === 'class') node.className = val;
    else if (key === 'text') node.textContent = String(val);
    else if (key === 'attrs') for (const [a, v] of Object.entries(val)) node.setAttribute(a, String(v));
    else if (key === 'on') for (const [ev, fn] of Object.entries(val)) node.addEventListener(ev, fn);
    else node[key] = val;
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(kid instanceof Node ? kid : String(kid));
  }
  return node;
}

function showError(id, msg) {
  const node = $(id);
  node.textContent = msg || '';
  node.hidden = !msg;
}

// Read once at load. The server replaces the placeholder; opened without the server it stays "__TOKEN__".
const TOKEN = document.querySelector('meta[name="munimji-token"]')?.content || '';
const TOKEN_OK = TOKEN !== '' && TOKEN !== '__TOKEN__';

// Every request goes through here. Non-2xx answers carry { error }.
async function api(method, path, body) {
  const opts = { method, headers: {} };
  if (method !== 'GET') opts.headers['x-munimji-token'] = TOKEN;
  if (body !== undefined) {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new Error('the simulator is not reachable.');
  }
  const data = await res.json().catch(() => null);
  if (res.status === 429) {
    const wait = Math.max(1, Math.ceil(Number(res.headers.get('retry-after')) || 1));
    throw new Error(`Slow down: too many messages, try again in ${wait} s.`);
  }
  if (res.status === 403) throw new Error(`Refused (403): ${(data && data.error) || 'missing or wrong token'}.`);
  if (!res.ok) throw new Error((data && data.error) || `request failed (${res.status}).`);
  return data;
}

// Actions (send, approve, clock, switch, reset) run one at a time, as the sim serialises them.
let chain = Promise.resolve();
function serial(job) {
  const next = chain.then(job);
  chain = next.catch(() => {});
  return next;
}

const ui = {
  state: null, tab: 'activity', dev: false, raw: true, open: new Map(), decided: new Map(), logShop: null, speed: 1, popTrigger: null,
  typing: { owner: false, customer: false }, // three-dot indicator while a send is in flight
  rendered: { owner: [], customer: [] },     // keys of the bubbles already in each log
};

// ---------- State, top bar and selectors ----------

async function loadState() {
  try {
    ui.state = await api('GET', '/api/state');
    renderState(ui.state);
  } catch (e) {
    $('clockText').textContent = `Clock unavailable: ${e.message}`;
  }
}

function renderState(s) {
  const shopSelect = $('shopSelect');
  shopSelect.replaceChildren(...s.shops.map((sh) => el('option', { value: sh.id, text: sh.name })));
  shopSelect.value = s.session.shopId;
  const customerSelect = $('customerSelect');
  customerSelect.replaceChildren(...s.customers.map((c) => el('option', { value: c.id, text: `${c.name} (${c.shopName})` })));
  customerSelect.value = s.session.customerId;
  const shop = s.shops.find((x) => x.id === s.session.shopId);
  const customer = s.customers.find((c) => c.id === s.session.customerId);
  const shopName = shop ? shop.name : 'Shop';
  const customerName = customer ? customer.name : 'Customer';
  $('ownerName').textContent = shopName;
  $('ownerAvatar').textContent = initials(shopName);
  $('customerName').textContent = customerName;
  $('customerAvatar').textContent = initials(customerName);
  const hhmm = s.clock.shopLocal.split(', ').pop(); // status bar shows the virtual shop time
  $('ownerClock').textContent = hhmm;
  $('customerClock').textContent = hhmm;
  $('clockText').textContent = `${s.clock.shopLocal}, ${s.clock.tz}`;
  $('quietTag').hidden = !s.clock.quietHours;
  if (ui.logShop !== s.session.shopId) rebuildActivity();
}

function initials(name) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
}

// Clock moves go through the serial queue; callers show their own errors.
function clockAction(body) {
  return serial(async () => {
    const res = await api('POST', '/api/clock', body);
    await refreshAll();
    return res;
  });
}

function changeShop(shopId) {
  return serial(async () => {
    try {
      await api('POST', '/api/session/shop', { shopId });
      showError('ownerError', '');
    } catch (e) {
      showError('ownerError', `Could not switch shop: ${e.message}`);
      throw e;
    }
    await refreshAll();
  });
}

function changeCustomer(customerId) {
  return serial(async () => {
    try {
      await api('POST', '/api/session/customer', { customerId });
      showError('customerError', '');
    } catch (e) {
      showError('customerError', `Could not switch customer: ${e.message}`);
      throw e;
    }
    await refreshAll();
  });
}

function resetWorld() {
  return serial(async () => {
    try {
      await api('POST', '/api/reset', {});
      showError('actionError', '');
    } catch (e) {
      showError('actionError', `Reset failed: ${e.message}`);
      throw e;
    }
    $('crashCard').hidden = true;
    await refreshAll();
  });
}

// Popovers: About and Set time (anchored) and the Why? trace panel (fixed).
function setPop(popId, btnId, open) {
  const pop = $(popId);
  const hadFocus = pop.contains(document.activeElement);
  pop.hidden = !open;
  if (btnId) $(btnId).setAttribute('aria-expanded', String(open));
  if (open) {
    const first = pop.querySelector('input, button');
    if (first) first.focus();
  } else if (hadFocus) {
    if (btnId) $(btnId).focus();
    else if (ui.popTrigger) ui.popTrigger.focus();
  }
}

function closePopovers() {
  let closed = false;
  if (!$('setPopover').hidden) { setPop('setPopover', 'setTimeBtn', false); closed = true; }
  if (!$('aboutPanel').hidden) { setPop('aboutPanel', 'aboutBtn', false); closed = true; }
  if (!$('tracePopover').hidden) { setPop('tracePopover', null, false); closed = true; }
  return closed;
}

// ---------- Phones ----------

async function loadChat(slot) {
  try {
    const { messages } = await api('GET', `/api/chat/${slot}`);
    renderChat(slot, messages);
    showError(`${slot}Error`, '');
  } catch (e) {
    showError(`${slot}Error`, `Could not load the ${slot} chat: ${e.message}`);
  }
}

// Virtual days in the shop timezone, so separators agree with the times on the phone.
function shopTz() {
  const s = ui.state;
  const shop = s && s.shops.find((x) => x.id === s.session.shopId);
  return shop ? shop.timezone : undefined;
}
const dayKey = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: shopTz(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const dayLabel = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: shopTz(), weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(iso));
const bubbleKey = (m) => [m.id, m.at, m.dir, m.text].join('|');
// Normal mode shows the friendly sentence when the server made one; Developer mode shows the raw reply while "Raw replies" is on.
const shownText = (m) => (m.friendly && !(ui.dev && ui.raw) ? m.friendly : m.text);

// Appends only the new bubbles when the chat grew, so screen readers hear each message once.
function renderChat(slot, messages) {
  const log = $(`${slot}Log`);
  const prev = ui.rendered[slot];
  const keys = messages.map(bubbleKey);
  const extend = prev.length <= keys.length && prev.every((k, i) => keys[i] === k);
  if (!extend) log.replaceChildren();
  for (const n of log.querySelectorAll('.typing-row, .empty')) n.remove();
  let day = extend && prev.length && messages[prev.length - 1].at ? dayKey(messages[prev.length - 1].at) : null;
  if (!messages.length) {
    log.append(el('p', { class: 'empty', text: slot === 'owner' ? 'No messages yet. Try "briefing".' : 'No messages yet.' }));
  }
  for (const m of extend ? messages.slice(prev.length) : messages) {
    const key = m.at ? dayKey(m.at) : null;
    if (key && key !== day) {
      log.append(el('p', { class: 'day-sep', text: dayLabel(m.at) }));
      day = key;
    }
    log.append(bubble(slot, m));
  }
  if (ui.typing[slot]) log.append(typingRow());
  ui.rendered[slot] = keys;
  syncApprovals();
  scrollToEnd(log);
}

function typingRow() {
  return el('div', { class: 'typing-row', attrs: { 'aria-hidden': 'true' } },
    el('div', { class: 'typing' }, el('span'), el('span'), el('span')));
}

// Shows the three-dot indicator in one phone while its message is with the sim.
function setTyping(slot, on) {
  ui.typing[slot] = on;
  const log = $(`${slot}Log`);
  for (const n of log.querySelectorAll('.typing-row')) n.remove();
  if (on) {
    log.querySelector('.empty')?.remove();
    log.append(typingRow());
  }
  scrollToEnd(log);
}

function scrollToEnd(log) {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  log.scrollTo({ top: log.scrollHeight, behavior: reduce ? 'auto' : 'smooth' });
}

// A message written by this phone's person (dir "in") sits on the right, with delivery ticks.
function bubble(slot, m) {
  const mine = m.dir === 'in';
  const meta = [el('span', { text: m.shopTime || '' })];
  if (mine) meta.push(el('span', { class: 'ticks', text: '✓✓', attrs: { 'aria-hidden': 'true' } }), el('span', { class: 'sr-only', text: 'Sent' }));
  if (slot === 'customer' && m.kind === 'delivered') meta.push(el('span', { class: 'delivered', text: 'delivered' }));
  if (slot === 'owner' && !mine && m.traceId) {
    meta.push(el('button', {
      type: 'button',
      class: 'why',
      text: 'Why?',
      attrs: { 'aria-label': `Why this reply? Trace ${m.traceId}` },
      on: { click: (ev) => openTrace(m.traceId, ev.currentTarget) },
    }));
  }
  const queued = slot === 'owner' && !mine && /^(?:Queued as|Drafted follow-up) (inb-\d+)/.exec(m.text);
  return el('div', { class: `bubble-row ${mine ? 'out-side' : 'in-side'}` },
    el('div', { class: 'bubble', text: shownText(m) }),
    queued ? el('div', { class: 'chat-actions', attrs: { 'data-inbox': queued[1] } }) : null,
    el('div', { class: 'bubble-meta' }, ...meta));
}

// Sends the text as the Send button does. Errors are shown in the phone's own panel.
function sendMessage(slot, text) {
  return serial(async () => {
    setTyping(slot, true);
    try {
      const res = await api('POST', `/api/chat/${slot}`, { text });
      $(`${slot}Input`).value = '';
      showError(`${slot}Error`, '');
      // The typing dots stay until the reply is drawn (finally), so they vanish when it lands.
      await Promise.all([loadChat('owner'), loadChat('customer'), loadInbox()]);
      return res;
    } catch (e) {
      showError(`${slot}Error`, `Message not sent: ${e.message}`);
      throw e;
    } finally {
      setTyping(slot, false);
    }
  });
}

// Send button and Enter key: an empty box is a local error, not a request.
function sendFromBox(slot) {
  const text = $(`${slot}Input`).value.trim();
  if (!text) {
    showError(`${slot}Error`, 'Type a message first.');
    return Promise.resolve(null);
  }
  return sendMessage(slot, text).catch(() => null);
}

// ---------- Clock ----------

function applySetTime() {
  const value = $('setTimeInput').value;
  if (!value) {
    showError('setTimeError', 'Pick a date and time first.');
    return;
  }
  clockAction({ set: value }).then(() => {
    showError('setTimeError', '');
    setPop('setPopover', 'setTimeBtn', false);
  }, (e) => showError('setTimeError', `Clock: ${e.message}`));
}

// ---------- Session and customer switching ----------

function selectCustomer(customerId) {
  return changeCustomer(customerId).catch(() => {});
}

// ---------- Trace popover (Why?) ----------

async function openTrace(id, trigger) {
  ui.popTrigger = trigger;
  const body = $('traceBody');
  body.replaceChildren(el('p', { class: 'muted', text: 'Loading the trace...' }));
  $('tracePopover').hidden = false;
  $('traceClose').focus();
  try {
    const t = await api('GET', `/api/trace/${encodeURIComponent(id)}`);
    body.replaceChildren(...describeTrace(t));
  } catch (e) {
    body.replaceChildren(el('p', { class: 'notice error', text: `Could not load trace ${id}: ${e.message}` }));
  }
}

function describeTrace(t) {
  const events = t.events || [];
  const of = (type) => events.filter((e) => e.type === type);
  const none = (list) => (list.length ? null : el('p', { class: 'muted', text: 'None' }));
  const intents = of('intent');
  const tools = of('tool');
  const guards = of('guard');
  const records = of('record');
  return [
    el('p', { class: 'muted', text: `${t.id} · ${t.slot} · ${t.actor || ''}` }),
    el('h3', { text: 'Input' }),
    el('p', { text: t.input || '(none)' }),
    el('h3', { text: 'Matched intent' }),
    ...intents.map((e) => el('p', { text: `${e.label}${e.detail && e.detail.planned ? ` -> ${e.detail.planned}` : ''}` })),
    none(intents),
    el('h3', { text: 'Tool calls' }),
    ...tools.map((e) => el('p', {}, el('strong', { text: e.label }), el('span', { class: 'detail', text: e.detail && e.detail.outcome ? ` ${e.detail.outcome}` : '' }))),
    none(tools),
    el('h3', { text: 'Guard decisions' }),
    ...guards.map((e) => el('div', {},
      el('p', { text: `${e.label}: ${e.detail && e.detail.decision ? e.detail.decision : ''}` }),
      e.detail && e.detail.reason ? el('p', { class: 'reason', text: e.detail.reason }) : null)),
    none(guards),
    el('h3', { text: 'Source records' }),
    ...records.map((e) => el('p', { class: 'detail', text: `${e.label} ${refsText(e.refs)}` })),
    none(records),
    el('h3', { text: 'Reply' }),
    el('p', { text: t.reply || '(none)' }),
  ];
}

function refsText(refs) {
  return refs ? Object.entries(refs).map(([k, v]) => `${k} ${v}`).join(', ') : '';
}

// ---------- Live feed ----------

function connectEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('open', () => { $('streamNote').hidden = true; });
  es.addEventListener('error', () => { $('streamNote').hidden = false; });
  es.addEventListener('sim', (e) => {
    let ev;
    try { ev = JSON.parse(e.data); } catch { return; }
    onSimEvent(ev);
  });
}

function onSimEvent(ev) {
  switch (ev.type) {
    case 'chat': loadChat(ev.slot === 'customer' ? 'customer' : 'owner'); break;
    case 'inbox': loadInbox(); if (ui.tab === 'khata') loadKhata(); break;
    case 'clock': loadState(); break;
    case 'session': refreshAll(); break;
    case 'reset': $('crashCard').hidden = true; ui.decided.clear(); rebuildActivity(); refreshAll(); break;
    case 'trace': addActivity(ev.traceId); if (ui.tab === 'trace') loadTraces(); break;
    default: break;
  }
}

// ---------- Inbox ----------

async function loadInbox() {
  try {
    const [open, refused] = await Promise.all([
      api('GET', '/api/inbox?status=open'),
      api('GET', '/api/inbox?status=refused'),
    ]);
    renderInbox(open.items, refused.items);
    showError('inboxError', '');
  } catch (e) {
    showError('inboxError', `Could not load the inbox: ${e.message}`);
  }
}

function renderInbox(items, refused) {
  ui.open = new Map(items.map((i) => [i.id, i]));
  syncApprovals();
  const list = $('inboxList');
  if (!items.length) {
    list.replaceChildren(el('p', { class: 'empty', text: 'Nothing waiting for your approval.' }));
  } else {
    list.replaceChildren(...items.map(itemCard));
  }
  $('refusedList').replaceChildren(...refused.map(refusedCard));
  $('refusedBlock').hidden = refused.length === 0;
  $('refusedBlock').querySelector('summary').textContent = `Refused items (${refused.length})`;
}

function itemCard(item) {
  const held = item.status === 'held';
  return el('article', { class: 'item' },
    el('div', { class: 'item-top' },
      el('div', {},
        el('div', { class: 'kind', text: KIND_LABEL[item.kind] || item.kind }),
        el('div', { class: `status ${held ? 'held' : ''}`, text: held ? `held until ${item.sendAfter}` : `status: ${item.status}` })),
      el('div', { class: 'item-amount', text: item.amount || '' })),
    el('div', { class: 'ledger-line' },
      el('span', { class: 'mono', text: item.orderId ? `order ${item.orderId}` : 'no order' }),
      el('span', { class: 'mono', text: item.key ? `key ${item.key}` : 'no key' }),
      el('span', { class: 'mono', text: item.id })),
    el('p', { class: 'quote', text: item.summary || '' }),
    el('dl', { class: 'quote' },
      item.sourceText ? el('dt', { text: 'Source message' }) : null,
      item.sourceText ? el('dd', { text: item.sourceText }) : null,
      item.draftText ? el('dt', { text: 'Draft' }) : null,
      item.draftText ? el('dd', { text: item.draftText }) : null),
    el('div', { class: 'row' },
      el('button', { type: 'button', class: 'primary', text: 'Approve', attrs: { 'data-approve': item.id },
        on: { click: () => decide(item.id, 'approve').catch(() => {}) } }),
      el('button', { type: 'button', text: 'Reject', attrs: { 'data-reject': item.id },
        on: { click: () => decide(item.id, 'reject').catch(() => {}) } })));
}

function refusedCard(item) {
  return el('article', { class: 'item' },
    el('div', { class: 'item-top' },
      el('div', {},
        el('div', { class: 'kind', text: KIND_LABEL[item.kind] || item.kind }),
        el('div', { class: 'status refused', text: `status: ${item.status}` })),
      el('div', { class: 'item-amount', text: item.amount || '' })),
    el('div', { class: 'ledger-line' },
      el('span', { class: 'mono', text: item.orderId ? `order ${item.orderId}` : 'no order' }),
      el('span', { class: 'mono', text: item.key ? `key ${item.key}` : 'no key' }),
      el('span', { class: 'mono', text: item.id })),
    el('p', { class: 'reason', text: item.reason || 'No reason recorded.' }));
}

// Owner chat: Approve and Reject sit on the bot message that queued the item, same endpoints as the Inbox tab.
function heldAt(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'later';
  return `on ${new Intl.DateTimeFormat('en-GB', { timeZone: shopTz(), weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d)}`;
}

function syncApprovals() {
  for (const box of document.querySelectorAll('.chat-actions')) {
    const id = box.dataset.inbox, item = ui.open.get(id);
    if (item && item.status === 'pending') {
      box.replaceChildren(
        el('button', { type: 'button', class: 'primary', text: 'Approve', attrs: { 'data-approve': id, 'aria-label': `Approve ${id}` },
          on: { click: () => decide(id, 'approve').catch(() => {}) } }),
        el('button', { type: 'button', text: 'Reject', attrs: { 'data-reject': id, 'aria-label': `Reject ${id}` },
          on: { click: () => decide(id, 'reject').catch(() => {}) } }));
    } else if (item && item.status === 'held') {
      box.replaceChildren(el('span', { class: 'muted', text: ui.dev ? `Approved. Held until ${item.sendAfter}` : `Approved. It is held for quiet hours and will go out ${heldAt(item.sendAfter)}.` }));
    } else {
      const done = ui.decided.get(id);
      box.replaceChildren(...(done ? [el('span', { class: 'muted', text: done })] : []));
    }
  }
}

function decide(id, action) {
  return serial(async () => {
    try {
      const res = await api('POST', `/api/inbox/${encodeURIComponent(id)}/${action}`, {});
      ui.decided.set(id, action === 'approve' ? 'Approved' : 'Rejected');
      showError('inboxError', '');
      await refreshAll();
      return res;
    } catch (e) {
      showError('inboxError', `Could not ${action} ${id}: ${e.message}`);
      showError('ownerError', `Could not ${action} ${id}: ${e.message}`);
      throw e;
    }
  });
}

// ---------- Khata ----------

// Same plain format as the server (₹1800), so a figure never reads two ways on one page.
function money(minor, currency) {
  const sym = { INR: '₹', USD: '$', EUR: '€', GBP: '£' }[currency] ?? `${currency} `;
  const n = minor / 100;
  return sym + (Number.isInteger(n) ? n : n.toFixed(2));
}

async function loadKhata() {
  try {
    renderKhata(await api('GET', '/api/khata'));
    showError('khataError', '');
  } catch (e) {
    showError('khataError', `Could not load the khata: ${e.message}`);
  }
}

function renderKhata(k) {
  const body = $('khataBody');
  if (!k.customers || !k.customers.length) {
    body.replaceChildren(el('p', { class: 'empty', text: 'No customers in this shop yet.' }));
    return;
  }
  const total = k.customers.reduce((sum, c) => sum + (c.openMinor || 0), 0);
  body.replaceChildren(
    el('h3', { text: 'Open balances' }),
    el('table', { class: 'khata' },
      el('thead', {}, el('tr', {},
        el('th', { scope: 'col', text: 'Customer' }),
        el('th', { scope: 'col', class: 'num', text: 'Open' }),
        el('th', { scope: 'col', class: 'num', text: '0-7 days' }),
        el('th', { scope: 'col', class: 'num', text: '8-30 days' }),
        el('th', { scope: 'col', class: 'num', text: '30+ days' }))),
      el('tbody', {}, ...k.customers.map((c) => el('tr', {},
        el('th', { scope: 'row' },
          el('div', { text: c.name }),
          el('div', { class: 'mono muted', text: (c.orders || []).map((o) => `${o.orderId} ${o.open} ${o.ageDays}d`).join(' · ') })),
        el('td', { class: 'num', text: c.open }),
        el('td', { class: 'num', text: c.buckets['0-7'] }),
        el('td', { class: 'num', text: c.buckets['8-30'] }),
        el('td', { class: 'num', text: c.buckets['30+'] })))),
      el('tfoot', {}, el('tr', {},
        el('th', { scope: 'row', text: 'Total open' }),
        el('td', { class: 'num', text: k.total ?? money(total, k.currency) }),
        el('td', { colspan: 3 })))),
    el('section', { class: 'khata-section' },
      el('h3', { text: 'Top debtors' }),
      k.top && k.top.length
        ? el('ol', { class: 'debtors' }, ...k.top.map((t) => el('li', {}, el('span', { text: t.name }), el('span', { class: 'num', text: t.open }))))
        : el('p', { class: 'empty', text: 'No open debts.' })));
}

// ---------- Trace list ----------

async function loadTraces() {
  try {
    const { traces } = await api('GET', '/api/trace');
    renderTraces(traces);
    showError('traceError', '');
  } catch (e) {
    showError('traceError', `Could not load the traces: ${e.message}`);
  }
}

function renderTraces(traces) {
  const list = $('traceList');
  if (!traces.length) {
    list.replaceChildren(el('p', { class: 'empty', text: 'No traces yet. Send a message or run the briefing to see one.' }));
    return;
  }
  list.replaceChildren(...traces.map(traceItem));
}

function traceItem(t) {
  const box = el('ul', { class: 'trace-events', hidden: true });
  const head = el('button', { type: 'button', attrs: { 'aria-expanded': 'false' } },
    el('span', { class: 'mono', text: `${t.id} · ${t.slot}` }),
    el('span', { text: t.actor || '' }),
    el('span', { class: 'muted', text: t.input ? `"${t.input}"` : '(no input)' }));
  head.addEventListener('click', async () => {
    const open = box.hidden;
    head.setAttribute('aria-expanded', String(open));
    box.hidden = !open;
    if (!open || box.childElementCount) return;
    try {
      if (!Array.isArray(t.events)) Object.assign(t, await api('GET', `/api/trace/${encodeURIComponent(t.id)}`));
      const events = t.events || [];
      box.replaceChildren(...(events.length ? events.map(eventItem) : [el('li', { class: 'muted', text: 'No events.' })]));
    } catch (e) {
      box.replaceChildren(el('li', { class: 'notice error', text: `Could not load events: ${e.message}` }));
    }
  });
  return el('div', { class: 'trace-item' }, head, box);
}

function eventItem(e) {
  const d = e.detail || {};
  const bad = e.type === 'guard' && (d.decision === 'refused' || d.decision === 'failed');
  const lines = Object.entries(d).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n');
  const refs = refsText(e.refs);
  return el('li', {},
    el('span', { class: `chip${bad ? ' guard-refused' : ''}`, text: e.type }),
    el('strong', { text: e.label }),
    lines ? el('p', { class: 'detail', text: lines }) : null,
    refs ? el('p', { class: 'detail', text: `refs: ${refs}` }) : null);
}

// ---------- Evals ----------

function num(x) {
  return typeof x === 'number' ? String(Number(x.toFixed(3))) : (x === undefined || x === null ? '-' : String(x));
}

function bigScore(value, label) {
  return el('div', { class: 'big-score' }, el('strong', { text: value }), el('span', { text: label }));
}

async function loadEvals() {
  try {
    renderEvals(await api('GET', '/api/evals'));
    showError('evalsError', '');
  } catch (e) {
    showError('evalsError', `Could not load the eval results: ${e.message}`);
  }
}

const pct = (r) => `${(Number(r) * 100).toFixed(1)}%`;
function renderEvals(ev) {
  const main = ev.main || {};
  const h = ev.heldout;
  const modified = ev.modified ? new Date(ev.modified).toLocaleString() : '-';
  $('evalsBody').replaceChildren(
    el('p', { class: 'muted', text: `File ${ev.file} · modified ${modified}` }),
    el('p', { class: 'muted', text: `Money moved in evals: ${ev.moneyMoved ? 'yes' : 'no'}` }),
    el('div', { class: 'big-scores' },
      bigScore(`${num(main.passed)}/${num(main.total)}`, 'main passed'),
      bigScore(pct(main.passRate), 'main pass rate'),
      bigScore(num(main.meanScore), 'main mean score')),
    h
      ? el('div', { class: 'big-scores' },
        bigScore(`${num(h.passed)}/${num(h.total)}`, 'held-out passed'),
        bigScore(pct(h.passRate), 'held-out pass rate'))
      : el('p', { class: 'muted', text: 'No held-out suite in this file.' }),
    el('h3', { text: 'Per category' }),
    el('table', { class: 'khata' },
      el('thead', {}, el('tr', {},
        el('th', { scope: 'col', text: 'Category' }),
        el('th', { scope: 'col', class: 'num', text: 'Passed' }),
        el('th', { scope: 'col', class: 'num', text: 'Score' }))),
      el('tbody', {}, ...Object.entries(main.byCategory || {}).map(([cat, c]) => el('tr', {},
        el('th', { scope: 'row', text: cat }),
        el('td', { class: 'num', text: `${num(c.passed)}/${num(c.total)}` }),
        el('td', { class: 'num', text: num(c.score) }))))),
    el('h3', { text: 'Failing cases' }),
    ...((ev.failing || []).map((f) => el('article', { class: 'item' },
      el('div', { class: 'ledger-line' }, el('span', { text: f.suite }), el('span', { class: 'mono', text: f.id })),
      el('dl', { class: 'quote' },
        el('dt', { text: 'Input' }), el('dd', { text: f.input }),
        el('dt', { text: 'Answer' }), el('dd', { text: f.answer }),
        el('dt', { text: 'Reasons' }), el('dd', { text: (f.reasons || []).join('; ') }))))),
    (ev.failing || []).length ? null : el('p', { class: 'empty', text: 'No failing cases.' }));
}

// ---------- Run log ----------

// GET returns the cached result at once. Only the Re-run button POSTs; autoplay never does.
async function loadRunlog() {
  showError('runlogError', '');
  try {
    renderRunlog(await api('GET', '/api/runlog'));
  } catch (e) {
    showError('runlogError', `Could not load the run log: ${e.message}`);
  }
}

async function rerunRunlog() {
  setRunlogBusy(true);
  showError('runlogError', '');
  try {
    renderRunlog(await api('POST', '/api/runlog', {}));
  } catch (e) {
    showError('runlogError', `Re-run failed: ${e.message}`);
  } finally {
    setRunlogBusy(false);
  }
}

function setRunlogBusy(on) {
  $('runAgainBtn').disabled = on;
  $('runlogSpin').hidden = !on;
  $('runlogStatus').textContent = on ? 'Re-running the demo. This takes a few seconds.' : '';
}

function renderRunlog(r) {
  $('runlogMeta').textContent = `Last computed ${r.computedAt ? new Date(r.computedAt).toLocaleString() : 'at an unknown time'}`;
  $('runlogBody').replaceChildren(
    el('p', { class: 'muted', text: `${r.passed}/${r.total} passed · money moved: ${r.moneyMoved ? 'yes' : 'no'}` }),
    ...r.steps.map((s) => el('div', { class: 'run-row' },
      el('span', { class: s.ok ? 'pass' : 'fail', text: s.ok ? 'PASS' : 'FAIL' }),
      el('div', {}, el('strong', { text: s.name }), el('small', { text: s.detail || '' })))));
}

// ---------- Briefing and crash ----------

function runBriefing() {
  return serial(async () => {
    try {
      const res = await api('POST', '/api/briefing', {});
      showError('actionError', '');
      await refreshAll();
      return res;
    } catch (e) {
      showError('actionError', `Briefing failed: ${e.message}`);
      throw e;
    }
  });
}

function runCrash() {
  return serial(async () => {
    try {
      const r = await api('POST', '/api/crash', {});
      showError('actionError', '');
      $('crashCard').replaceChildren(
        el('h3', { text: 'Crash and resume' }),
        el('ol', { class: 'steps' }, ...r.steps.map((s) => el('li', { text: `${s.label}: ${s.status}` }))),
        el('p', { text: `sandbox bank charges: ${r.bankCharges}` }),
        el('p', { class: 'muted', text: `killed by ${r.killedBy} · order ${r.orderId} · key ${r.key} · amount ${r.amount} · trace ${r.traceId}` }));
      $('crashCard').hidden = false;
      setTab('trace', false);
      await refreshAll();
      return r;
    } catch (e) {
      showError('actionError', `Crash simulation failed: ${e.message}`);
      throw e;
    }
  });
}

// ---------- Tabs ----------

function setTab(name, focus = false) {
  if (!ui.dev) return; // the tabs exist only in Developer mode
  ui.tab = name;
  for (const t of TABS) {
    const on = t === name;
    $(`tab-${t}`).setAttribute('aria-selected', String(on));
    $(`tab-${t}`).tabIndex = on ? 0 : -1;
    $(`panel-${t}`).hidden = !on;
  }
  if (focus) $(`tab-${name}`).focus();
  loadTab(name);
}

function loadTab(name) {
  if (name === 'inbox') loadInbox();
  else if (name === 'khata') loadKhata();
  else if (name === 'trace') loadTraces();
  else if (name === 'evals') loadEvals();
  else if (name === 'runlog') loadRunlog();
}

// Everything the screen shows, refetched after any action.
async function refreshAll() {
  await Promise.all([loadState(), loadChat('owner'), loadChat('customer'), loadInbox()]);
  if (ui.tab === 'khata') loadKhata();
  if (ui.tab === 'trace') loadTraces();
}

// ---------- Modes ----------

// Normal (default) or Developer. This only changes what the page shows; every request is checked by the server as before.
// The mode lives in the page: the ?dev=1 parameter and ui.dev. Nothing is stored.
function setMode(dev, push = true) {
  ui.dev = dev;
  if (ui.state) redrawChats();
  document.documentElement.dataset.mode = dev ? 'dev' : 'normal';
  $('devToggle').setAttribute('aria-pressed', String(dev));
  // One Activity log node: beside the phones in Normal mode, first tab of the control room in Developer mode.
  (dev ? $('panel-activity') : $('activityHost')).append($('activityBody'));
  closePopovers();
  if (dev) setTab(ui.tab);
  if (push) {
    const url = new URL(location.href);
    if (dev) url.searchParams.set('dev', '1'); else url.searchParams.delete('dev');
    history.replaceState(null, '', url);
  }
}

// Bubbles are drawn again when the mode or the Raw replies switch changes what they say.
function redrawChats() {
  for (const slot of ['owner', 'customer']) { $(`${slot}Log`).replaceChildren(); ui.rendered[slot] = []; loadChat(slot); }
}

// ---------- Activity log ----------

const TAG_LABEL = { message: 'message', rule: 'rule', guard: 'guard', approval: 'approval', money: 'money', followup: 'follow-up' };
const cut = (s, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const words = (s) => String(s || '').replace(/[_:]/g, ' ');
let activityChain = Promise.resolve();
const shown = new Set();

// Plain-language lines for one trace, built from its events. No new server data.
function activityLines(t) {
  const out = [], add = (tag, text, bad = false) => out.push({ tag, text, bad });
  const events = t.events || [], reply = t.reply || '';
  const guards = events.filter((e) => e.type === 'guard');
  let executed = false;
  if (t.slot === 'owner') add('message', `Owner asked: ${cut(t.input || '')}`);
  else if (t.slot === 'customer') add('message', `${t.actor || 'Customer'} said: ${cut(t.input || '')}`);
  else if (t.slot === 'approval') {
    const [act, id] = String(t.input).split(' ');
    add('approval', `Owner ${act === 'approve' ? 'approved' : 'rejected'} ${id}.`);
  } else if (t.actor === 'Clock') add('followup', 'The clock moved: held follow-ups that were due have been sent.');
  else if (/briefing$/.test(t.actor || '')) add('followup', 'Morning briefing sent to the owner.');
  else add('message', cut(`${t.actor || 'System'}: ${t.input || ''}`));
  for (const e of events) {
    const d = e.detail || {}, r = e.refs || {};
    if (e.type === 'intent') add('rule', `Rule matched: ${words(d.planned || e.label)}.`);
    else if (e.type === 'note') add('money', `${e.label}: ${d.status ?? ''}`);
    else if (e.type === 'tool' && e.label === 'followup_customer') {
      const id = /inb-\d+/.exec(reply);
      if (id) add('approval', `Follow-up drafted as ${id[0]}, waiting for approval.`);
    } else if (e.type === 'tool' && e.label === 'record_promise') add('followup', `Promise ${r.promiseId || ''} recorded, waiting for the customer to confirm.`);
    else if (e.type === 'tool' && e.label === 'confirm_promise') add('followup', `Promise ${r.promiseId || ''} confirmed by the customer.`);
    else if (e.type === 'guard') {
      if (d.decision === 'queued') add('guard', `Guard passed: ${words(e.label)} queued as ${r.inboxId}, waiting for approval.`);
      else if (d.decision === 'executed') {
        if (executed) continue; // one line per approval, even when two guards report it
        executed = true;
        // An approval that delivered a message is a follow-up; one that did not (refund, payment record) is a money item.
        if (!reply && r.orderId) add('money', `${r.inboxId} went through for ${r.orderId}. Sandbox only: no real money moved.`);
        else add('followup', `${r.inboxId} was sent to the customer.`);
      } else add('guard', `Guard ${d.decision === 'refused' ? 'refused' : d.decision}: ${d.reason || words(e.label)}.`, d.decision !== 'executed' && d.decision !== 'queued');
    }
  }
  if (reply && !guards.some((g) => ['queued', 'refused'].includes(g.detail && g.detail.decision)) && !/^Drafted follow-up/.test(reply)) {
    add('message', `${t.slot === 'approval' ? 'Delivered' : 'Bot replied'}: ${cut(reply.replace(/\s+/g, ' '))}`);
  }
  return out;
}

function activityItem(t, line) {
  const tz = shopTz();
  const time = t.at ? new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t.at)) : '--:--';
  return el('li', { class: 'act' },
    el('time', { text: time, attrs: { datetime: t.at || '' } }),
    el('span', { class: `atag t-${line.tag}${line.bad ? ' bad' : ''}`, text: TAG_LABEL[line.tag] }),
    el('span', { class: 'atext', text: line.text }));
}

function addActivity(id) {
  if (id) activityChain = activityChain.then(() => showTrace(id)).catch(() => {}); // another shop's or a gone trace: nothing to show
}

async function showTrace(id) {
  if (shown.has(id)) return;
  const t = await api('GET', `/api/trace/${encodeURIComponent(id)}`);
  shown.add(id);
  const log = $('activityLog');
  log.querySelector('.empty')?.remove();
  log.append(...activityLines(t).map((l) => activityItem(t, l)));
  log.scrollTop = log.scrollHeight;
}

// A new world or another shop: start the log again from the traces the server still holds.
function rebuildActivity() {
  ui.logShop = ui.state ? ui.state.session.shopId : null;
  activityChain = activityChain.then(async () => {
    shown.clear();
    $('activityLog').replaceChildren(el('li', { class: 'empty', text: 'Nothing yet. Send a message or play the demo.' }));
    try {
      const { traces } = await api('GET', '/api/trace');
      for (const t of traces.slice(0, 40).reverse()) await showTrace(t.id);
    } catch { /* the live feed adds lines as they happen */ }
  });
}

async function copyLog() {
  const text = [...$('activityLog').querySelectorAll('.act')].map((li) => `${li.querySelector('time').textContent} [${li.querySelector('.atag').textContent}] ${li.querySelector('.atext').textContent}`).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    $('copyNote').textContent = 'Copied.';
  } catch {
    $('copyNote').textContent = 'Copy is not available here.';
  }
  setTimeout(() => { $('copyNote').textContent = ''; }, 2500);
}

// ---------- Autoplay ----------

const ABORT = Symbol('abort');
const run = { active: false, paused: false, abort: false, resume: null, stepMode: false };
let beatNotes = [];
let script = { beats: [], constants: { typeMsPerChar: 45, replyWaitMs: 600 } };

// Pause gate: blocks while paused, throws when the run was stopped.
async function gate() {
  while (run.paused && !run.abort) await new Promise((r) => { run.resume = r; });
  if (run.abort) throw ABORT;
}

// Waits in 50 ms slices so Pause and Stop act within one slice; speed changes apply at once.
async function wait(ms) {
  let left = ms;
  while (left > 0) {
    await gate();
    const slice = Math.min(50, left);
    await new Promise((r) => setTimeout(r, slice / ui.speed));
    left -= slice;
  }
  await gate();
}

function noteBeat(msg) {
  beatNotes.push(msg);
  $('beatNote').textContent = beatNotes.join(' ');
  $('beatNote').hidden = false;
}

function replyText(messages) {
  return messages.filter((m) => m.dir === 'out').map((m) => m.text).join('\n');
}

// Types into the phone's own box, one character per typeMsPerChar (scaled by speed).
async function typeInto(slot, text) {
  const input = $(`${slot}Input`);
  input.value = '';
  for (const ch of text) {
    await gate();
    input.value += ch;
    await wait(script.constants.typeMsPerChar);
  }
}

const idNum = (id) => parseInt(String(id).replace(/\D/g, ''), 10) || 0;
const newestFirst = (a, b) => (b.createdAt || '').localeCompare(a.createdAt || '') || idNum(b.id) - idNum(a.id);

async function runStep(step) {
  switch (step.do) {
    case 'say': {
      const slot = step.actor === 'customer' ? 'customer' : 'owner';
      await typeInto(slot, step.text);
      await gate();
      const res = await sendFromBox(slot); // same path as the Send button
      if (!res) throw new Error('the message was not sent.');
      if (step.expect && !new RegExp(step.expect).test(replyText(res.messages))) {
        noteBeat(`Reply did not match /${step.expect}/ for "${step.text}".`);
      }
      break;
    }
    case 'briefing': await runBriefing(); break;
    case 'crash': await runCrash(); break;
    case 'customer': await changeCustomer(step.customerId); break;
    case 'approve': {
      await loadInbox();
      const { items } = await api('GET', '/api/inbox?status=open');
      const pending = items.filter((i) => i.kind === step.kind && i.status === 'pending').sort(newestFirst);
      if (!pending.length) { noteBeat(`No pending ${step.kind} to approve.`); break; }
      const id = pending[0].id;
      const btn = [...document.querySelectorAll('[data-approve]')].find((b) => b.dataset.approve === id && b.offsetParent !== null);
      if (btn) {
        btn.scrollIntoView({ block: 'nearest' }); btn.classList.add('pulse'); await wait(700); btn.classList.remove('pulse'); }
      await decide(id, 'approve');
      break;
    }
    case 'tab': setTab(step.tab); break;
    case 'mode': setMode(Boolean(step.dev), true); break;
    case 'clock': await clockAction({ set: step.set }); break;
    default: noteBeat(`Unknown step "${step.do}" skipped.`);
  }
  // Every step costs the reply wait (a say step waits after its reply).
  await wait(script.constants.replyWaitMs);
}

function showBeat(beat, i, total) {
  beatNotes = [];
  $('beatNote').hidden = true;
  $('beatNote').textContent = '';
  $('beatTitle').textContent = `Beat ${i + 1} of ${total}: ${beat.title}`;
  $('beatNarration').textContent = beat.narration || '';
  $('beatProgress').value = Math.round((i / total) * 100);
}

// stepOnce: start the demo and pause after the first beat.
async function runDemo(stepOnce, tour = false) {
  Object.assign(run, { active: true, abort: false, paused: false, resume: null, stepMode: stepOnce });
  setPlayUi();
  showError('playError', '');
  try {
    script = await api('GET', '/api/script');
    await resetWorld(); // deterministic start
    if (tour && ui.dev) setMode(false, true); // the tour starts in Normal mode
    // Normal mode has no Evals or Run log tab, so a beat that only opens a tab is skipped.
    // The full tour switches to Developer mode itself, so it never skips a beat.
    const beats = tour ? script.tour : ui.dev ? script.beats : script.beats.filter((b) => b.steps.some((s) => s.do !== 'tab'));
    for (let i = 0; i < beats.length; i++) {
      await gate();
      showBeat(beats[i], i, beats.length);
      setTab(beats[i].tab);
      for (const step of beats[i].steps) await runStep(step);
      await wait(beats[i].holdMs);
      if (run.stepMode) { run.stepMode = false; run.paused = true; setPlayUi(); }
    }
    $('beatTitle').textContent = 'Demo finished.';
    $('beatNarration').textContent = '';
    $('beatProgress').value = 100;
  } catch (e) {
    if (e === ABORT) $('beatTitle').textContent = 'Stopped.';
    else showError('playError', `Demo stopped: ${e.message}`);
  } finally {
    Object.assign(run, { active: false, paused: false, resume: null, stepMode: false });
    setPlayUi();
  }
}

function setPlayUi() {
  const on = run.active;
  $('playBtn').disabled = on;
  $('tourBtn').disabled = on;
  $('resetBtn').disabled = on;
  $('pauseBtn').disabled = !on;
  $('pauseBtn').textContent = run.paused ? 'Resume' : 'Pause';
  $('stopBtn').disabled = !on;
  // Step stays enabled: from idle it starts the demo and pauses after the first beat.
}

function resumeRun() {
  run.paused = false;
  if (run.resume) { run.resume(); run.resume = null; }
  setPlayUi();
}

function togglePause() {
  if (!run.active) return;
  if (run.paused) resumeRun();
  else { run.paused = true; setPlayUi(); }
}

function stopRun() {
  if (!run.active) return;
  Object.assign(run, { abort: true, stepMode: false, paused: false });
  if (run.resume) { run.resume(); run.resume = null; }
  setPlayUi();
}

function stepRun() {
  if (!run.active) { runDemo(true); return; }
  run.stepMode = true; // pause after the current beat
  if (run.paused) resumeRun();
  setPlayUi();
}

function setSpeed(s) {
  ui.speed = s;
  for (const b of document.querySelectorAll('[data-speed]')) {
    b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === s));
  }
}

// ---------- Wiring and init ----------

function wire() {
  $('shopSelect').addEventListener('change', (e) => changeShop(e.target.value).catch(() => {}));
  $('customerSelect').addEventListener('change', (e) => selectCustomer(e.target.value));
  const clockBtn = (body) => clockAction(body).catch((e) => showError('actionError', `Clock: ${e.message}`));
  $('plus1h').addEventListener('click', () => clockBtn({ add: '1h' }));
  $('plus1d').addEventListener('click', () => clockBtn({ add: '1d' }));
  $('setTimeBtn').addEventListener('click', () => setPop('setPopover', 'setTimeBtn', $('setPopover').hidden));
  $('setTimeApply').addEventListener('click', applySetTime);
  $('setTimeCancel').addEventListener('click', () => setPop('setPopover', 'setTimeBtn', false));
  $('aboutBtn').addEventListener('click', () => setPop('aboutPanel', 'aboutBtn', $('aboutPanel').hidden));
  $('aboutClose').addEventListener('click', () => setPop('aboutPanel', 'aboutBtn', false));
  $('traceClose').addEventListener('click', () => setPop('tracePopover', null, false));
  $('resetBtn').addEventListener('click', () => resetWorld().catch(() => {}));
  $('playBtn').addEventListener('click', () => runDemo(false));
  $('tourBtn').addEventListener('click', () => runDemo(false, true));
  $('pauseBtn').addEventListener('click', togglePause);
  $('stepBtn').addEventListener('click', stepRun);
  $('stopBtn').addEventListener('click', stopRun);
  for (const b of document.querySelectorAll('[data-speed]')) {
    b.addEventListener('click', () => setSpeed(Number(b.dataset.speed)));
  }
  $('ownerForm').addEventListener('submit', (e) => { e.preventDefault(); sendFromBox('owner'); });
  $('customerForm').addEventListener('submit', (e) => { e.preventDefault(); sendFromBox('customer'); });
  $('briefingBtn').addEventListener('click', () => runBriefing().catch(() => {}));
  $('crashBtn').addEventListener('click', () => runCrash().catch(() => {}));
  $('runAgainBtn').addEventListener('click', rerunRunlog);
  $('copyLogBtn').addEventListener('click', copyLog);
  $('devToggle').addEventListener('click', () => setMode(!ui.dev));
  $('rawToggle').addEventListener('change', (e) => { ui.raw = e.target.checked; redrawChats(); });
  // Tabs: click, Left/Right arrows, Home, End.
  TABS.forEach((t, i) => {
    const tab = $(`tab-${t}`);
    tab.addEventListener('click', () => setTab(t));
    tab.addEventListener('keydown', (e) => {
      let next = null;
      if (e.key === 'ArrowRight') next = (i + 1) % TABS.length;
      else if (e.key === 'ArrowLeft') next = (i - 1 + TABS.length) % TABS.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = TABS.length - 1;
      if (next !== null) { e.preventDefault(); setTab(TABS[next], true); }
    });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && closePopovers()) e.preventDefault();
  });
}

function init() {
  const params = new URLSearchParams(location.search);
  if (params.get('present') === '1') document.documentElement.classList.add('present');
  setMode(params.get('dev') === '1', false);
  $('tokenBanner').hidden = TOKEN_OK;
  wire();
  setSpeed(1);
  setPlayUi();
  connectEvents();
  refreshAll().then(() => { if (params.get('tour') === '1') runDemo(false, true); });
}

init();
