/**
 * ComputaCo-grade custom controls library for CommandAGI.
 *
 * Exports tactile custom primitives (`combo`, `stepper`, `checkbox`, `toggleSwitch`, `slider`, `segmented`)
 * plus `installCustomControls(root)` — a lightweight progressive-enhancement upgrader that automatically
 * replaces native OS `<select>` and `<input type="number">` widgets with custom `.cagi-combo` and
 * `.cagi-stepper` controls and keeps `<input type="range">` filled tracks in sync, without reparenting
 * backing elements (100% safe for React reconciliation, FormData, and DOM tests).
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(doc, tag, attrs = {}, ...children) {
  const node = doc.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'text') node.textContent = value;
    else if (key === 'disabled' || key === 'checked' || key === 'hidden' || key === 'readOnly' || key === 'tabIndex') node[key] = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof doc.defaultView.Node ? child : doc.createTextNode(String(child)));
  }
  return node;
}

const GLYPHS = {
  chevron: '<path d="m4 6 4 4 4-4"/>',
  check: '<path d="M3 8.2 6.4 11.5 13 4.5"/>',
  minus: '<path d="M3 8h10"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
};

function glyph(doc, name, size = 14) {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  const vb = name === 'chevron' ? '0 0 16 16' : '0 0 16 16';
  svg.setAttribute('viewBox', vb);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', name === 'check' ? '2' : '1.75');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.innerHTML = GLYPHS[name] ?? '';
  return svg;
}

function checkSvg(doc) {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<path class="cagi-chk__mark" d="M2 6.3 4.7 9 10 3.2"/><path class="cagi-chk__dash" d="M2.5 6h7"/>';
  return svg;
}

// ---------- Floating popup manager (one active popup per document, viewport-clamped) ----------

const wiredDocs = new WeakSet();
const activePopups = new WeakMap();

export function closePopups(doc = globalThis.document) {
  if (!doc) return;
  const current = activePopups.get(doc);
  if (!current) return;
  activePopups.delete(doc);
  const { el: popEl, anchor, onClose } = current;
  const hadFocus = popEl.contains(doc.activeElement);
  popEl.remove();
  if (anchor && anchor.isConnected) anchor.setAttribute('aria-expanded', 'false');
  if (hadFocus && anchor && anchor.isConnected) anchor.focus();
  onClose?.();
}

function placePopup(doc) {
  const current = activePopups.get(doc);
  if (!current) return;
  const { el: popEl, anchor, align } = current;
  const win = doc.defaultView;
  if (!win || !anchor.isConnected) {
    closePopups(doc);
    return;
  }
  const r = anchor.getBoundingClientRect();
  const s = popEl.getBoundingClientRect();
  const vw = win.innerWidth || 1024;
  const vh = win.innerHeight || 768;
  let left = align === 'end' ? r.right - s.width : r.left;
  left = Math.max(8, Math.min(left, vw - s.width - 8));
  let top = r.bottom + 5;
  if (top + s.height > vh - 8 && r.top - 5 - s.height >= 8) {
    top = r.top - 5 - s.height;
  }
  top = Math.min(top, vh - 8 - s.height);
  popEl.style.left = `${Math.round(left)}px`;
  popEl.style.top = `${Math.round(Math.max(8, top))}px`;
}

function ensureDocListeners(doc) {
  if (!doc || wiredDocs.has(doc)) return;
  wiredDocs.add(doc);
  const win = doc.defaultView;
  doc.addEventListener('click', (e) => {
    const current = activePopups.get(doc);
    if (!current) return;
    if (current.el.contains(e.target) || current.anchor.contains(e.target)) return;
    closePopups(doc);
  });
  doc.addEventListener('keydown', (e) => {
    const current = activePopups.get(doc);
    if (!current) return;
    if (e.key === 'Escape') {
      closePopups(doc);
      e.preventDefault();
      e.stopImmediatePropagation();
    } else if (e.key === 'Tab') {
      closePopups(doc);
    }
  });
  doc.addEventListener('scroll', (e) => {
    const current = activePopups.get(doc);
    if (current && !current.el.contains(e.target)) placePopup(doc);
  }, true);
  win?.addEventListener('resize', () => closePopups(doc));
}

export function openPopup(popEl, anchor, { align = 'fill', width = 0, onClose } = {}) {
  const doc = anchor?.ownerDocument ?? globalThis.document;
  if (!doc) return;
  ensureDocListeners(doc);
  closePopups(doc);
  const win = doc.defaultView;
  const vw = win?.innerWidth || 1024;
  const vh = win?.innerHeight || 768;
  const r = anchor.getBoundingClientRect();
  popEl.style.minWidth = `${Math.max(width, align === 'fill' ? r.width : 0)}px`;
  popEl.style.maxWidth = `${Math.min(vw - 16, 420)}px`;
  popEl.style.maxHeight = `${Math.min(vh - 16, 360)}px`;
  // Mount inside an open modal <dialog> or fullscreen element so top-layer dialogs never cover the popup.
  const host = doc.fullscreenElement || anchor.closest?.('dialog[open]') || doc.body;
  host.append(popEl);
  anchor.setAttribute('aria-expanded', 'true');
  activePopups.set(doc, { el: popEl, anchor, align, onClose });
  placePopup(doc);
}

/** Keyboard navigation for listbox/menu popovers: ArrowUp/Down, Home/End, and printable type-ahead. */
export function walk(e) {
  const container = e.currentTarget;
  if (!container) return;
  const items = [...container.querySelectorAll('[role="option"]:not(:disabled), [role="menuitem"]:not(:disabled)')];
  if (!items.length) return;
  const doc = container.ownerDocument ?? globalThis.document;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    const i = items.indexOf(doc.activeElement);
    const next = e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? items.length - 1
        : e.key === 'ArrowDown'
          ? (i + 1) % items.length
          : (i - 1 + items.length) % items.length;
    items[next].focus();
    items[next].scrollIntoView?.({ block: 'nearest' });
    return;
  }
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const now = Date.now();
    const state = container._cagiTypeAhead ?? (container._cagiTypeAhead = { q: '', at: 0 });
    state.q = now - state.at > 500 ? e.key.toLowerCase() : state.q + e.key.toLowerCase();
    state.at = now;
    const start = Math.max(0, items.indexOf(doc.activeElement));
    const ordered = [...items.slice(start + 1), ...items.slice(0, start + 1)];
    const hit = ordered.find((it) => (it.textContent || '').trim().toLowerCase().startsWith(state.q))
      ?? ordered.find((it) => (it.textContent || '').trim().toLowerCase().includes(state.q));
    if (hit) {
      e.preventDefault();
      hit.focus();
      hit.scrollIntoView?.({ block: 'nearest' });
    }
  }
}

// ---------- Direct Primitives ----------

function normalizeOption(o) {
  if (Array.isArray(o)) return { value: String(o[0]), label: String(o[1] ?? o[0]), hint: o[2] ?? '', group: '', disabled: false };
  return {
    value: String(o.value ?? ''),
    label: String(o.label ?? o.value ?? ''),
    hint: o.hint ? String(o.hint) : '',
    group: o.group ? String(o.group) : '',
    disabled: !!o.disabled,
  };
}

/**
 * Custom Combo dropdown (replaces OS `<select>`).
 * `options`: array of `[value, label, hint?]` or `{ value, label, hint?, group?, disabled? }`.
 */
export function combo({
  id,
  label,
  options = [],
  value = '',
  onchange,
  placeholder = '',
  disabled = false,
  size = 'md',
  class: cls = '',
  align = 'fill',
  testid,
} = {}) {
  const doc = globalThis.document;
  let opts = [];
  let val = value == null ? '' : String(value);
  let typeQuery = '';
  let typeAt = 0;

  const textEl = el(doc, 'span', { class: 'cagi-combo__text' });
  const chevEl = el(doc, 'span', { class: 'cagi-combo__chev', 'aria-hidden': 'true' }, glyph(doc, 'chevron', 13));
  const sizeCls = size === 'sm' ? ' cagi-combo--sm' : size === 'xs' ? ' cagi-combo--xs' : '';
  const btn = el(doc, 'button', {
    type: 'button',
    class: `cagi-combo${sizeCls}${cls ? ` ${cls}` : ''}`,
    id,
    'aria-label': label || undefined,
    'aria-haspopup': 'listbox',
    'aria-expanded': 'false',
    'data-testid': testid,
    'data-cagi-control-part': 'combo',
    disabled: !!disabled,
  }, textEl, chevEl);

  const findCurrent = () => opts.find((o) => o.value === val) ?? null;

  const paint = () => {
    const cur = findCurrent();
    textEl.textContent = cur ? cur.label : placeholder;
    btn.classList.toggle('is-placeholder', !cur);
    btn.dataset.value = cur ? cur.value : '';
  };

  const commit = (nextVal) => {
    closePopups(doc);
    const str = nextVal == null ? '' : String(nextVal);
    if (str === val) return;
    val = str;
    paint();
    btn.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }));
    btn.dispatchEvent(new doc.defaultView.Event('change', { bubbles: true }));
    onchange?.(val, btn);
  };

  const open = () => {
    if (btn.disabled) return;
    const rows = [];
    let currentGroup = '';
    for (const o of opts) {
      if (o.group && o.group !== currentGroup) {
        rows.push(el(doc, 'div', { class: 'cagi-pop__group', role: 'presentation' }, o.group));
        currentGroup = o.group;
      } else if (!o.group && currentGroup) {
        currentGroup = '';
      }
      const isSelected = o.value === val;
      rows.push(el(doc, 'button', {
        type: 'button',
        role: 'option',
        class: 'cagi-combo__opt',
        'data-value': o.value,
        'aria-selected': String(isSelected),
        disabled: !!o.disabled,
        title: o.hint || undefined,
        onClick: (e) => { e.stopPropagation(); commit(o.value); },
      },
      el(doc, 'span', { class: 'cagi-combo__tick', 'aria-hidden': 'true' }, isSelected ? glyph(doc, 'check', 13) : null),
      el(doc, 'span', { class: 'cagi-combo__label' }, o.label),
      o.hint ? el(doc, 'span', { class: 'cagi-combo__hint' }, o.hint) : null));
    }
    const pop = el(doc, 'div', {
      class: 'cagi-pop cagi-combo__pop',
      role: 'listbox',
      'aria-label': label || undefined,
      'data-testid': testid ? `${testid}-list` : undefined,
      onClick: (e) => e.stopPropagation(),
      onKeydown: walk,
    }, rows);
    openPopup(pop, btn, { align, width: 168 });
    const focusTarget = pop.querySelector('[aria-selected="true"]:not(:disabled)') || pop.querySelector('[role="option"]:not(:disabled)');
    focusTarget?.focus();
    focusTarget?.scrollIntoView?.({ block: 'nearest' });
  };

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (btn.getAttribute('aria-expanded') === 'true') closePopups(doc);
    else open();
  });

  btn.addEventListener('keydown', (e) => {
    if (btn.disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      open();
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') {
      const now = Date.now();
      typeQuery = now - typeAt > 500 ? e.key.toLowerCase() : typeQuery + e.key.toLowerCase();
      typeAt = now;
      const enabled = opts.filter((o) => !o.disabled);
      const curIdx = enabled.findIndex((o) => o.value === val);
      const ordered = [...enabled.slice(curIdx + 1), ...enabled.slice(0, curIdx + 1)];
      const hit = ordered.find((o) => o.label.toLowerCase().startsWith(typeQuery));
      if (hit) {
        e.preventDefault();
        commit(hit.value);
      }
    }
  });

  Object.defineProperty(btn, 'value', {
    configurable: true,
    get: () => val,
    set: (v) => { val = v == null ? '' : String(v); paint(); },
  });
  btn.setOptions = (next, nextValue) => {
    opts = (next ?? []).map(normalizeOption);
    if (nextValue !== undefined) val = nextValue == null ? '' : String(nextValue);
    paint();
    return btn;
  };
  btn.options = () => opts.slice();
  btn.open = open;
  btn.close = () => {
    if (activePopups.get(doc)?.anchor === btn) closePopups(doc);
  };
  btn.setOptions(options);
  return btn;
}

function decimalsOf(step) {
  if (!Number.isFinite(step) || step <= 0) return 0;
  const s = String(step);
  if (s.includes('e-')) return Number(s.split('e-')[1]) || 0;
  const dot = s.indexOf('.');
  return dot >= 0 ? s.length - dot - 1 : 0;
}

function roundToStep(n, step) {
  const dec = decimalsOf(step);
  return dec ? Number(n.toFixed(dec)) : Math.round(n * 1e10) / 1e10;
}

/**
 * Custom number stepper (replaces native `<input type="number">` spinboxes).
 * Supports `ArrowUp`/`ArrowDown` (+ Shift 10×), `PageUp`/`PageDown`, `Home`/`End`,
 * click & hold-to-repeat stepping, clamping, and optional `unit` suffix.
 */
export function stepper({
  id,
  label = '',
  value = 0,
  min = -Infinity,
  max = Infinity,
  step = 1,
  unit = '',
  onchange,
  disabled = false,
  size = 'md',
  class: cls = '',
  placeholder = '',
  allowEmpty = false,
  testid,
} = {}) {
  const doc = globalThis.document;
  let lo = Number.isFinite(Number(min)) && min !== '' && min !== null ? Number(min) : -Infinity;
  let hi = Number.isFinite(Number(max)) && max !== '' && max !== null ? Number(max) : Infinity;
  let st = Number.isFinite(Number(step)) && Number(step) > 0 ? Number(step) : 1;
  let anyStep = step === 'any';
  let isDisabled = !!disabled;

  const clampNum = (raw) => {
    if (allowEmpty && (raw === '' || raw === null || raw === undefined)) return '';
    let n = Number(raw);
    if (!Number.isFinite(n)) n = Number.isFinite(lo) ? lo : 0;
    if (Number.isFinite(lo)) n = Math.max(lo, n);
    if (Number.isFinite(hi)) n = Math.min(hi, n);
    return anyStep ? n : roundToStep(n, st);
  };

  let val = clampNum(value);

  const input = el(doc, 'input', {
    class: 'cagi-stepper__input',
    type: 'text',
    inputmode: anyStep || decimalsOf(st) > 0 ? 'decimal' : 'numeric',
    id,
    placeholder: placeholder || undefined,
    'aria-label': label || undefined,
    'data-testid': testid,
    'data-cagi-control-part': 'stepper',
    disabled: isDisabled,
  });
  input.value = val === '' ? '' : String(val);

  const decBtn = el(doc, 'button', {
    class: 'cagi-stepper__btn cagi-stepper__dec',
    type: 'button',
    tabIndex: -1,
    'aria-label': label ? `${label} −` : '−',
    'data-cagi-control-part': 'stepper-dec',
    disabled: isDisabled,
  }, glyph(doc, 'minus', 11));

  const incBtn = el(doc, 'button', {
    class: 'cagi-stepper__btn cagi-stepper__inc',
    type: 'button',
    tabIndex: -1,
    'aria-label': label ? `${label} +` : '+',
    'data-cagi-control-part': 'stepper-inc',
    disabled: isDisabled,
  }, glyph(doc, 'plus', 11));

  const sizeCls = size === 'sm' ? ' cagi-stepper--sm' : size === 'xs' ? ' cagi-stepper--xs' : '';
  const unitEl = unit ? el(doc, 'span', { class: 'cagi-stepper__unit' }, unit) : null;
  const wrap = el(doc, 'div', {
    class: `cagi-stepper${sizeCls}${isDisabled ? ' is-disabled' : ''}${cls ? ` ${cls}` : ''}`,
    'data-cagi-control-part': 'stepper-wrap',
  },
  decBtn,
  el(doc, 'span', { class: 'cagi-stepper__sep', 'aria-hidden': 'true' }),
  input,
  unitEl,
  el(doc, 'span', { class: 'cagi-stepper__sep', 'aria-hidden': 'true' }),
  incBtn);

  const syncBtns = () => {
    const num = val === '' ? null : Number(val);
    decBtn.disabled = isDisabled || input.readOnly || (num !== null && Number.isFinite(lo) && num <= lo);
    incBtn.disabled = isDisabled || input.readOnly || (num !== null && Number.isFinite(hi) && num >= hi);
  };

  const set = (next, emit = false) => {
    const c = clampNum(next);
    const changed = c !== val;
    val = c;
    input.value = val === '' ? '' : String(val);
    syncBtns();
    if (emit && changed) {
      wrap.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }));
      wrap.dispatchEvent(new doc.defaultView.Event('change', { bubbles: true }));
      onchange?.(val, wrap);
    }
  };

  const nudge = (dir, mult = 1) => {
    const base = val === '' ? (Number.isFinite(lo) && dir > 0 ? lo - st * mult : 0) : Number(val);
    const delta = dir * st * mult;
    const next = anyStep ? Number((base + delta).toPrecision(12)) : roundToStep(base + delta, st);
    set(next, true);
  };

  // Click + hold-to-repeat (does not double-step on normal click or programmatic .click()).
  function wireHoldButton(btn, dir) {
    let holdTimer = null;
    let repeatTimer = null;
    let repeated = false;
    const stop = () => {
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
      if (repeatTimer) { clearInterval(repeatTimer); repeatTimer = null; }
    };
    btn.addEventListener('pointerdown', (e) => {
      if (btn.disabled || e.button !== 0) return;
      repeated = false;
      stop();
      holdTimer = setTimeout(() => {
        repeated = true;
        nudge(dir, e.shiftKey ? 10 : 1);
        repeatTimer = setInterval(() => {
          if (btn.disabled || !btn.isConnected) { stop(); return; }
          nudge(dir, e.shiftKey ? 10 : 1);
        }, 65);
      }, 380);
    });
    btn.addEventListener('pointerup', stop);
    btn.addEventListener('pointerleave', stop);
    btn.addEventListener('pointercancel', stop);
    btn.addEventListener('click', (e) => {
      stop();
      if (repeated) { repeated = false; return; }
      if (btn.disabled) return;
      nudge(dir, e.shiftKey ? 10 : 1);
    });
  }
  wireHoldButton(decBtn, -1);
  wireHoldButton(incBtn, 1);

  input.addEventListener('change', () => set(input.value.trim(), true));
  input.addEventListener('blur', () => {
    const trimmed = input.value.trim();
    if (trimmed !== (val === '' ? '' : String(val))) set(trimmed, true);
    else input.value = val === '' ? '' : String(val);
  });
  input.addEventListener('keydown', (e) => {
    if (isDisabled || input.readOnly) return;
    if (e.key === 'ArrowUp') { e.preventDefault(); nudge(1, e.shiftKey ? 10 : 1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); nudge(-1, e.shiftKey ? 10 : 1); }
    else if (e.key === 'PageUp') { e.preventDefault(); nudge(1, 10); }
    else if (e.key === 'PageDown') { e.preventDefault(); nudge(-1, 10); }
    else if (e.key === 'Home' && Number.isFinite(lo)) { e.preventDefault(); set(lo, true); }
    else if (e.key === 'End' && Number.isFinite(hi)) { e.preventDefault(); set(hi, true); }
    else if (e.key === 'Enter') { set(input.value.trim(), true); }
  });

  Object.defineProperty(wrap, 'value', {
    configurable: true,
    get: () => val,
    set: (v) => set(v, false),
  });
  Object.defineProperty(wrap, 'disabled', {
    configurable: true,
    get: () => isDisabled,
    set: (v) => {
      isDisabled = !!v;
      input.disabled = isDisabled;
      wrap.classList.toggle('is-disabled', isDisabled);
      syncBtns();
    },
  });
  wrap.input = input;
  wrap.setBounds = ({ min: nextMin, max: nextMax, step: nextStep } = {}) => {
    if (nextMin !== undefined) lo = Number.isFinite(Number(nextMin)) && nextMin !== '' && nextMin !== null ? Number(nextMin) : -Infinity;
    if (nextMax !== undefined) hi = Number.isFinite(Number(nextMax)) && nextMax !== '' && nextMax !== null ? Number(nextMax) : Infinity;
    if (nextStep !== undefined) {
      anyStep = nextStep === 'any';
      st = Number.isFinite(Number(nextStep)) && Number(nextStep) > 0 ? Number(nextStep) : 1;
      input.setAttribute('inputmode', anyStep || decimalsOf(st) > 0 ? 'decimal' : 'numeric');
    }
    syncBtns();
  };
  syncBtns();
  return wrap;
}

/**
 * Custom Checkbox primitive: rounded-5px 16×16 box with animated SVG checkmark stroke.
 */
export function checkbox({
  id,
  label = '',
  hint = '',
  checked = false,
  indeterminate = false,
  disabled = false,
  onchange,
  class: cls = '',
  testid,
} = {}) {
  const doc = globalThis.document;
  const input = el(doc, 'input', {
    type: 'checkbox',
    id,
    class: 'cagi-chk__native',
    checked: !!checked,
    disabled: !!disabled,
    'data-testid': testid,
    'data-cagi-control-part': 'checkbox',
    onChange: (e) => onchange?.(input.checked, e),
  });
  input.indeterminate = !!indeterminate;

  const box = el(doc, 'span', { class: 'cagi-chk__box', 'aria-hidden': 'true' }, checkSvg(doc));
  const textNode = (label || hint)
    ? el(doc, 'span', { class: 'cagi-chk__text' },
      label ? el(doc, 'span', { class: 'cagi-chk__label' }, label) : null,
      hint ? el(doc, 'span', { class: 'cagi-chk__hint' }, hint) : null)
    : null;

  const wrap = el(doc, 'label', {
    class: `cagi-chk${disabled ? ' is-disabled' : ''}${cls ? ` ${cls}` : ''}`,
  }, input, box, textNode);

  Object.defineProperty(wrap, 'checked', {
    configurable: true,
    get: () => input.checked,
    set: (v) => { input.checked = !!v; },
  });
  Object.defineProperty(wrap, 'indeterminate', {
    configurable: true,
    get: () => input.indeterminate,
    set: (v) => { input.indeterminate = !!v; },
  });
  Object.defineProperty(wrap, 'disabled', {
    configurable: true,
    get: () => input.disabled,
    set: (v) => { input.disabled = !!v; wrap.classList.toggle('is-disabled', !!v); },
  });
  wrap.input = input;
  return wrap;
}

/**
 * Custom Toggle Switch primitive: 34×20px pill switch with smooth sliding thumb.
 */
export function toggleSwitch({
  id,
  label = '',
  hint = '',
  checked = false,
  disabled = false,
  onchange,
  class: cls = '',
  testid,
} = {}) {
  const doc = globalThis.document;
  const input = el(doc, 'input', {
    type: 'checkbox',
    role: 'switch',
    id,
    class: 'cagi-switch__native',
    checked: !!checked,
    disabled: !!disabled,
    'data-testid': testid,
    'data-cagi-control-part': 'switch',
    onChange: (e) => onchange?.(input.checked, e),
  });
  const track = el(doc, 'span', { class: 'cagi-switch__track', 'aria-hidden': 'true' },
    el(doc, 'span', { class: 'cagi-switch__thumb' }));
  const textNode = (label || hint)
    ? el(doc, 'span', { class: 'cagi-switch__text' },
      label ? el(doc, 'span', { class: 'cagi-switch__label' }, label) : null,
      hint ? el(doc, 'span', { class: 'cagi-switch__hint' }, hint) : null)
    : null;

  const wrap = el(doc, 'label', {
    class: `cagi-switch${disabled ? ' is-disabled' : ''}${cls ? ` ${cls}` : ''}`,
  }, input, track, textNode);

  Object.defineProperty(wrap, 'checked', {
    configurable: true,
    get: () => input.checked,
    set: (v) => { input.checked = !!v; },
  });
  Object.defineProperty(wrap, 'disabled', {
    configurable: true,
    get: () => input.disabled,
    set: (v) => { input.disabled = !!v; wrap.classList.toggle('is-disabled', !!v); },
  });
  wrap.input = input;
  return wrap;
}

/**
 * Custom Slider primitive: hairline rail with filled progress track, circular thumb, and tabular-nums readout.
 */
export function slider({
  id,
  label = '',
  value = 50,
  min = 0,
  max = 100,
  step = 1,
  fmt = (v) => String(v),
  onchange,
  disabled = false,
  class: cls = '',
  testid,
} = {}) {
  const doc = globalThis.document;
  const lo = Number(min);
  const hi = Number(max);
  const clamp = (v) => Math.max(lo, Math.min(hi, Number.isFinite(Number(v)) ? Number(v) : lo));
  const pct = (v) => `${Math.max(0, Math.min(100, ((v - lo) / Math.max(1e-9, hi - lo)) * 100))}%`;

  let current = clamp(value);
  const valEl = el(doc, 'span', { class: 'cagi-slider__val' }, fmt(current));
  const fillEl = el(doc, 'span', { class: 'cagi-slider__fill', style: { width: pct(current) } });
  const input = el(doc, 'input', {
    type: 'range',
    id,
    class: 'cagi-slider__input',
    min: lo,
    max: hi,
    step,
    'aria-label': label || undefined,
    'data-testid': testid,
    'data-cagi-control-part': 'slider',
    disabled: !!disabled,
  });
  input.value = String(current);

  const sync = (v) => {
    current = clamp(v);
    valEl.textContent = fmt(current);
    fillEl.style.width = pct(current);
  };

  input.addEventListener('input', () => {
    sync(input.value);
    onchange?.(current, wrap);
  });

  const head = label
    ? el(doc, 'div', { class: 'cagi-slider__head' },
      el(doc, 'label', { class: 'cagi-slider__label', for: id || undefined }, label),
      valEl)
    : el(doc, 'div', { class: 'cagi-slider__head' }, el(doc, 'span'), valEl);

  const wrap = el(doc, 'div', {
    class: `cagi-slider${disabled ? ' is-disabled' : ''}${cls ? ` ${cls}` : ''}`,
  }, head, el(doc, 'div', { class: 'cagi-slider__track' }, fillEl, input));

  Object.defineProperty(wrap, 'value', {
    configurable: true,
    get: () => current,
    set: (v) => {
      const next = clamp(v);
      input.value = String(next);
      sync(next);
    },
  });
  Object.defineProperty(wrap, 'disabled', {
    configurable: true,
    get: () => input.disabled,
    set: (v) => { input.disabled = !!v; wrap.classList.toggle('is-disabled', !!v); },
  });
  wrap.input = input;
  return wrap;
}

/**
 * Custom Segmented Toggle (ComputaCo `.seg` rounded-pill toggle).
 * `options`: array of `[value, label]` or `{ value, label, disabled?, title? }`.
 */
export function segmented({
  options = [],
  value = '',
  onchange,
  fill = false,
  disabled = false,
  size = 'md',
  class: cls = '',
  label,
  testid,
} = {}) {
  const doc = globalThis.document;
  let opts = [];
  let val = value == null ? '' : String(value);
  let isDisabled = !!disabled;

  const sizeCls = size === 'sm' ? ' cagi-seg--sm' : '';
  const wrap = el(doc, 'div', {
    class: `cagi-seg${fill ? ' cagi-seg--fill' : ''}${sizeCls}${isDisabled ? ' is-disabled' : ''}${cls ? ` ${cls}` : ''}`,
    role: 'group',
    'aria-label': label || undefined,
    'data-testid': testid,
  });

  const paint = () => {
    for (const b of wrap.querySelectorAll('.cagi-seg__btn')) {
      b.setAttribute('aria-pressed', String(b.dataset.value === val));
    }
  };

  const select = (nextVal, emit = true) => {
    const str = String(nextVal);
    if (str === val) return;
    val = str;
    paint();
    if (emit) {
      wrap.dispatchEvent(new doc.defaultView.Event('change', { bubbles: true }));
      onchange?.(val, wrap);
    }
  };

  const render = () => {
    wrap.replaceChildren(...opts.map((o) => el(doc, 'button', {
      type: 'button',
      class: 'cagi-seg__btn',
      'data-value': o.value,
      'aria-pressed': String(o.value === val),
      disabled: isDisabled || !!o.disabled,
      title: o.hint || undefined,
      'data-cagi-control-part': 'seg',
      onClick: () => select(o.value, true),
    }, o.label)));
  };

  wrap.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const btns = [...wrap.querySelectorAll('.cagi-seg__btn:not(:disabled)')];
    if (!btns.length) return;
    e.preventDefault();
    const cur = btns.indexOf(doc.activeElement);
    const nextIdx = e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? btns.length - 1
        : e.key === 'ArrowRight'
          ? (cur + 1) % btns.length
          : (cur - 1 + btns.length) % btns.length;
    btns[nextIdx].focus();
    select(btns[nextIdx].dataset.value, true);
  });

  Object.defineProperty(wrap, 'value', {
    configurable: true,
    get: () => val,
    set: (v) => { val = v == null ? '' : String(v); paint(); },
  });
  Object.defineProperty(wrap, 'disabled', {
    configurable: true,
    get: () => isDisabled,
    set: (v) => {
      isDisabled = !!v;
      wrap.classList.toggle('is-disabled', isDisabled);
      render();
    },
  });
  wrap.setOptions = (next, nextValue) => {
    opts = (next ?? []).map(normalizeOption);
    if (nextValue !== undefined) val = nextValue == null ? '' : String(nextValue);
    render();
    return wrap;
  };
  wrap.setOptions(options);
  return wrap;
}

// ---------- Automatic Global Progressive-Enhancement Upgrader ----------

const installedRoots = new WeakMap();
const protoHooks = new WeakMap();
const syncCallbacks = new WeakMap();

function ensureProtoHooks(win) {
  const existing = protoHooks.get(win);
  if (existing) return existing;

  const selectProto = win.HTMLSelectElement?.prototype;
  const inputProto = win.HTMLInputElement?.prototype;
  const selectValDesc = selectProto ? Object.getOwnPropertyDescriptor(selectProto, 'value') : null;
  const selectIdxDesc = selectProto ? Object.getOwnPropertyDescriptor(selectProto, 'selectedIndex') : null;
  const inputValDesc = inputProto ? Object.getOwnPropertyDescriptor(inputProto, 'value') : null;

  if (selectValDesc?.get && selectValDesc?.set) {
    Object.defineProperty(selectProto, 'value', {
      configurable: true,
      get() { return selectValDesc.get.call(this); },
      set(v) { selectValDesc.set.call(this, v); syncCallbacks.get(this)?.(); },
    });
  }
  if (selectIdxDesc?.get && selectIdxDesc?.set) {
    Object.defineProperty(selectProto, 'selectedIndex', {
      configurable: true,
      get() { return selectIdxDesc.get.call(this); },
      set(v) { selectIdxDesc.set.call(this, v); syncCallbacks.get(this)?.(); },
    });
  }
  if (inputValDesc?.get && inputValDesc?.set) {
    Object.defineProperty(inputProto, 'value', {
      configurable: true,
      get() { return inputValDesc.get.call(this); },
      set(v) { inputValDesc.set.call(this, v); syncCallbacks.get(this)?.(); },
    });
  }

  const hooks = {
    setSelectValue(node, v) {
      if (selectValDesc?.set) selectValDesc.set.call(node, v);
      else node.value = v;
    },
    setInputValue(node, v) {
      if (inputValDesc?.set) inputValDesc.set.call(node, v);
      else node.value = v;
    },
  };
  protoHooks.set(win, hooks);
  return hooks;
}

function shouldSkip(node) {
  if (!node || node.nodeType !== 1) return true;
  if (node.hasAttribute('data-native-control') || node.hasAttribute('data-cagi-control-part')) return true;
  if (node.closest?.('[data-native-control], [data-step-slider]')) return true;
  return false;
}

function readSelectOptions(select) {
  const out = [];
  for (const child of select.children) {
    if (child.tagName === 'OPTGROUP') {
      const group = child.label || '';
      for (const opt of child.children) {
        if (opt.tagName !== 'OPTION') continue;
        out.push({
          value: opt.value,
          label: opt.textContent?.trim() ?? opt.value,
          hint: opt.title || '',
          group,
          disabled: child.disabled || opt.disabled,
        });
      }
    } else if (child.tagName === 'OPTION') {
      out.push({
        value: child.value,
        label: child.textContent?.trim() ?? child.value,
        hint: child.title || '',
        group: '',
        disabled: child.disabled,
      });
    }
  }
  return out;
}

function isHiddenNative(node) {
  return node.hidden || node.style?.display === 'none';
}

function updateRangePct(input) {
  const min = Number.isFinite(Number(input.min)) && input.min !== '' ? Number(input.min) : 0;
  const max = Number.isFinite(Number(input.max)) && input.max !== '' ? Number(input.max) : 100;
  const val = Number.isFinite(Number(input.value)) && input.value !== '' ? Number(input.value) : min;
  const pct = Math.max(0, Math.min(100, ((val - min) / Math.max(1e-9, max - min)) * 100));
  input.style.setProperty('--range-pct', `${pct}%`);
}

function upgradeSelect(select, registry) {
  if (registry.has(select) || shouldSkip(select)) return;
  if (select.multiple || (select.size && select.size > 1)) return;
  const doc = select.ownerDocument;
  const win = doc?.defaultView;
  if (!doc || !win || !select.parentNode) return;

  const hooks = ensureProtoHooks(win);
  const prevTabIndex = select.getAttribute('tabindex');

  select.classList.add('cagi-native-hidden');
  select.setAttribute('data-cagi-upgraded', 'combo');
  select.tabIndex = -1;

  let syncingFromCombo = false;
  const widget = combo({
    label: select.getAttribute('aria-label') || undefined,
    options: readSelectOptions(select),
    value: select.value,
    disabled: select.disabled,
    size: 'sm',
    onchange: (nextVal) => {
      if (select.value === nextVal) return;
      syncingFromCombo = true;
      try {
        hooks.setSelectValue(select, nextVal);
        select.dispatchEvent(new win.Event('input', { bubbles: true }));
        select.dispatchEvent(new win.Event('change', { bubbles: true }));
      } finally {
        syncingFromCombo = false;
      }
    },
  });
  widget.setAttribute('data-cagi-proxy-for', 'select');
  if (select.getAttribute('aria-labelledby')) widget.setAttribute('aria-labelledby', select.getAttribute('aria-labelledby'));
  if (select.title) widget.title = select.title;
  widget.hidden = isHiddenNative(select);

  select.after(widget);

  const sync = () => {
    if (syncingFromCombo) return;
    widget.setOptions(readSelectOptions(select), select.value);
    widget.disabled = select.disabled;
    widget.hidden = isHiddenNative(select);
    const al = select.getAttribute('aria-label');
    if (al) widget.setAttribute('aria-label', al);
    const alb = select.getAttribute('aria-labelledby');
    if (alb) widget.setAttribute('aria-labelledby', alb);
    if (select.title) widget.title = select.title;
  };

  syncCallbacks.set(select, sync);

  const onNativeChange = () => sync();
  const onNativeClick = () => {
    if (!widget.disabled) {
      widget.focus();
      widget.open();
    }
  };
  select.addEventListener('change', onNativeChange);
  select.addEventListener('input', onNativeChange);
  select.addEventListener('click', onNativeClick);

  const observer = new win.MutationObserver(sync);
  observer.observe(select, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['disabled', 'hidden', 'style', 'aria-label', 'aria-labelledby', 'title', 'selected', 'label', 'value'],
  });

  const record = {
    el: select,
    widget,
    teardown() {
      observer.disconnect();
      syncCallbacks.delete(select);
      select.removeEventListener('change', onNativeChange);
      select.removeEventListener('input', onNativeChange);
      select.removeEventListener('click', onNativeClick);
      select.classList.remove('cagi-native-hidden');
      select.removeAttribute('data-cagi-upgraded');
      if (prevTabIndex === null) select.removeAttribute('tabindex');
      else select.setAttribute('tabindex', prevTabIndex);
      widget.close?.();
      widget.remove();
      registry.delete(select);
    },
  };
  registry.set(select, record);
}

function upgradeNumberInput(input, registry) {
  if (registry.has(input) || shouldSkip(input)) return;
  const doc = input.ownerDocument;
  const win = doc?.defaultView;
  if (!doc || !win || !input.parentNode) return;

  const hooks = ensureProtoHooks(win);
  const prevTabIndex = input.getAttribute('tabindex');

  input.classList.add('cagi-native-hidden');
  input.setAttribute('data-cagi-upgraded', 'stepper');
  input.tabIndex = -1;

  let syncingFromStepper = false;
  const stepAttr = input.getAttribute('step');
  const minAttr = input.getAttribute('min');
  const maxAttr = input.getAttribute('max');

  const widget = stepper({
    label: input.getAttribute('aria-label') || undefined,
    value: input.value,
    min: minAttr ?? -Infinity,
    max: maxAttr ?? Infinity,
    step: stepAttr ?? 1,
    placeholder: input.placeholder || '',
    disabled: input.disabled,
    allowEmpty: true,
    size: 'sm',
    onchange: (nextVal) => {
      const str = nextVal === '' ? '' : String(nextVal);
      if (input.value === str) return;
      syncingFromStepper = true;
      try {
        hooks.setInputValue(input, str);
        input.dispatchEvent(new win.Event('input', { bubbles: true }));
        input.dispatchEvent(new win.Event('change', { bubbles: true }));
      } finally {
        syncingFromStepper = false;
      }
    },
  });
  widget.setAttribute('data-cagi-proxy-for', 'number');
  widget.input.readOnly = input.readOnly;
  if (input.getAttribute('aria-labelledby')) widget.input.setAttribute('aria-labelledby', input.getAttribute('aria-labelledby'));
  if (input.title) widget.title = input.title;
  widget.hidden = isHiddenNative(input);

  input.after(widget);

  const sync = () => {
    if (syncingFromStepper) return;
    widget.setBounds({
      min: input.getAttribute('min') ?? -Infinity,
      max: input.getAttribute('max') ?? Infinity,
      step: input.getAttribute('step') ?? 1,
    });
    widget.disabled = input.disabled;
    widget.input.readOnly = input.readOnly;
    widget.input.placeholder = input.placeholder || '';
    widget.hidden = isHiddenNative(input);
    const al = input.getAttribute('aria-label');
    if (al) widget.input.setAttribute('aria-label', al);
    const alb = input.getAttribute('aria-labelledby');
    if (alb) widget.input.setAttribute('aria-labelledby', alb);
    if (input.title) widget.title = input.title;
    const raw = input.value;
    widget.value = raw === '' ? '' : raw;
  };

  syncCallbacks.set(input, sync);

  const onNativeEvent = () => sync();
  const onNativeClick = () => {
    if (!widget.disabled) widget.input.focus();
  };
  input.addEventListener('input', onNativeEvent);
  input.addEventListener('change', onNativeEvent);
  input.addEventListener('click', onNativeClick);

  const observer = new win.MutationObserver(() => {
    if (input.type !== 'number') {
      record.teardown();
      return;
    }
    sync();
  });
  observer.observe(input, {
    attributes: true,
    attributeFilter: ['type', 'min', 'max', 'step', 'value', 'disabled', 'readonly', 'hidden', 'placeholder', 'aria-label', 'aria-labelledby', 'title', 'style'],
  });

  const record = {
    el: input,
    widget,
    teardown() {
      observer.disconnect();
      syncCallbacks.delete(input);
      input.removeEventListener('input', onNativeEvent);
      input.removeEventListener('change', onNativeEvent);
      input.removeEventListener('click', onNativeClick);
      input.classList.remove('cagi-native-hidden');
      input.removeAttribute('data-cagi-upgraded');
      if (prevTabIndex === null) input.removeAttribute('tabindex');
      else input.setAttribute('tabindex', prevTabIndex);
      widget.remove();
      registry.delete(input);
    },
  };
  registry.set(input, record);
}

function upgradeRangeInput(input, registry) {
  if (registry.has(input) || shouldSkip(input)) return;
  const doc = input.ownerDocument;
  const win = doc?.defaultView;
  if (!doc || !win) return;

  ensureProtoHooks(win);
  input.setAttribute('data-cagi-upgraded', 'range');
  updateRangePct(input);

  const sync = () => updateRangePct(input);
  syncCallbacks.set(input, sync);
  input.addEventListener('input', sync);
  input.addEventListener('change', sync);

  const observer = new win.MutationObserver(() => {
    if (input.type !== 'range') {
      record.teardown();
      return;
    }
    sync();
  });
  observer.observe(input, { attributes: true, attributeFilter: ['type', 'min', 'max', 'value'] });

  const record = {
    el: input,
    widget: null,
    teardown() {
      observer.disconnect();
      syncCallbacks.delete(input);
      input.removeEventListener('input', sync);
      input.removeEventListener('change', sync);
      input.removeAttribute('data-cagi-upgraded');
      registry.delete(input);
    },
  };
  registry.set(input, record);
}

function upgradeSubtree(node, registry) {
  if (!node || node.nodeType !== 1) return;
  if (node.tagName === 'SELECT') {
    upgradeSelect(node, registry);
    return;
  }
  if (node.tagName === 'INPUT') {
    if (node.type === 'number') upgradeNumberInput(node, registry);
    else if (node.type === 'range') upgradeRangeInput(node, registry);
    return;
  }
  if (!node.querySelectorAll) return;
  for (const s of node.querySelectorAll('select')) upgradeSelect(s, registry);
  for (const n of node.querySelectorAll('input[type="number"]')) upgradeNumberInput(n, registry);
  for (const r of node.querySelectorAll('input[type="range"]')) upgradeRangeInput(r, registry);
}

function cleanupSubtree(node, registry) {
  if (!node || node.nodeType !== 1) return;
  const direct = registry.get(node);
  if (direct && !node.isConnected) direct.teardown();
  if (!node.querySelectorAll) return;
  for (const elNode of node.querySelectorAll('[data-cagi-upgraded]')) {
    const rec = registry.get(elNode);
    if (rec && !elNode.isConnected) rec.teardown();
  }
}

/**
 * Installs the global progressive-enhancement upgrader on `root` (defaults to `document.body`).
 * Idempotent per root; returns `{ disconnect(), upgrade(node) }`.
 */
export function installCustomControls(root = globalThis.document?.body) {
  if (!root) return { disconnect() {}, upgrade() {} };
  const existing = installedRoots.get(root);
  if (existing) return existing;

  const doc = root.ownerDocument ?? globalThis.document;
  const win = doc?.defaultView;
  if (!doc || !win) return { disconnect() {}, upgrade() {} };

  ensureDocListeners(doc);
  const registry = new Map();
  upgradeSubtree(root, registry);

  const observer = new win.MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const removed of m.removedNodes) cleanupSubtree(removed, registry);
      for (const added of m.addedNodes) upgradeSubtree(added, registry);
    }
  });
  observer.observe(root, { childList: true, subtree: true });

  const onPageHide = () => handle.disconnect();
  win.addEventListener('pagehide', onPageHide, { once: true });

  const handle = {
    upgrade(node = root) {
      upgradeSubtree(node, registry);
    },
    disconnect() {
      win.removeEventListener('pagehide', onPageHide);
      observer.disconnect();
      for (const rec of [...registry.values()]) rec.teardown();
      registry.clear();
      installedRoots.delete(root);
    },
  };
  installedRoots.set(root, handle);
  return handle;
}
