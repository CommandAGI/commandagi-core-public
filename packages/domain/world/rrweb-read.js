// Reads an rrweb recording without a browser: rebuilds the DOM from its full snapshots and mutations, and says what
// happened (pages, clicks with what was clicked, inputs, gaps) and what the page said at a point in time. Pure: no DOM,
// no file system, so the api worker reads a session's recording with it (docs/site-analytics.md § reading a session)
// and scripts/research/rrweb-read.mjs is its command line.
//
// The DOM has no CSS, so "visible" is what the markup says: hidden, aria-hidden, display:none and inert subtrees are
// left out, and so are script, style, svg and template content.
export const EVENT = { DomContentLoaded: 0, Load: 1, FullSnapshot: 2, Incremental: 3, Meta: 4, Custom: 5, Plugin: 6 }
export const SOURCE = { Mutation: 0, MouseMove: 1, MouseInteraction: 2, Scroll: 3, ViewportResize: 4, Input: 5 }
export const NODE = { Document: 0, DocumentType: 1, Element: 2, Text: 3, CDATA: 4, Comment: 5 }
export const CLICK = 2
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg', 'head', 'link', 'meta', 'iframe'])
const BLOCK_TAGS = new Set(['div', 'p', 'li', 'ul', 'ol', 'section', 'article', 'header', 'footer', 'nav', 'main', 'aside',
  'form', 'table', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dialog', 'label', 'fieldset', 'legend', 'br', 'hr', 'option'])
const OUTLINE_ROLES = new Set(['button', 'link', 'tab', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'switch',
  'checkbox', 'radio', 'option', 'combobox', 'dialog', 'alertdialog', 'heading', 'textbox', 'listbox', 'navigation'])

export function loadEvents(text) {
  const parsed = JSON.parse(text)
  const events = Array.isArray(parsed) ? parsed : parsed?.events
  if (!Array.isArray(events) || !events.every((e) => e && typeof e.type === 'number' && typeof e.timestamp === 'number')) {
    throw new Error('not an rrweb recording: expected an event array or { events: [...] }')
  }
  return { session: Array.isArray(parsed) ? null : parsed.session ?? null, events }
}

// One page's DOM, by rrweb node id. A full snapshot replaces it; a mutation edits it.
export class Dom {
  constructor() { this.nodes = new Map(); this.root = null; this.inputs = new Map() }

  load(snapshotNode) {
    this.nodes.clear(); this.inputs.clear()
    this.root = this.#add(snapshotNode, null)
  }

  #add(sn, parent) {
    const node = { id: sn.id, type: sn.type, tag: sn.tagName ? String(sn.tagName).toLowerCase() : null,
      attrs: { ...(sn.attributes ?? {}) }, text: sn.textContent ?? '', children: [], parent }
    this.nodes.set(sn.id, node)
    for (const child of sn.childNodes ?? []) node.children.push(this.#add(child, node))
    return node
  }

  #detach(node) {
    if (!node?.parent) return
    const list = node.parent.children
    const i = list.indexOf(node)
    if (i >= 0) list.splice(i, 1)
    node.parent = null
  }

  #forget(node) {
    this.nodes.delete(node.id)
    for (const c of node.children) this.#forget(c)
  }

  mutate(data) {
    for (const r of data.removes ?? []) {
      const node = this.nodes.get(r.id)
      if (node) { this.#detach(node); this.#forget(node) }
    }
    // rrweb lists additions so that a node's next sibling may come later in the list; place what can be placed until
    // nothing moves, then append the rest.
    let pending = [...(data.adds ?? [])]
    for (let pass = 0; pending.length && pass < 50; pass++) {
      const rest = []
      for (const a of pending) if (!this.#place(a, false)) rest.push(a)
      if (rest.length === pending.length) break
      pending = rest
    }
    for (const a of pending) this.#place(a, true)
    for (const t of data.texts ?? []) {
      const node = this.nodes.get(t.id)
      if (node) node.text = t.value ?? ''
    }
    for (const a of data.attributes ?? []) {
      const node = this.nodes.get(a.id)
      if (!node) continue
      for (const [k, v] of Object.entries(a.attributes ?? {})) {
        if (v === null) delete node.attrs[k]
        else if (k === 'style' && typeof v === 'object') node.attrs.style = mergeStyle(node.attrs.style, v)
        else node.attrs[k] = v
      }
    }
  }

  #place(add, force) {
    const parent = this.nodes.get(add.parentId)
    if (!parent) return force
    let index = parent.children.length
    if (add.nextId != null) {
      const next = this.nodes.get(add.nextId)
      if (next && next.parent === parent) index = parent.children.indexOf(next)
      else if (!force) return false
    }
    const old = this.nodes.get(add.node.id)
    if (old) { this.#detach(old); this.#forget(old) }
    const node = this.#add(add.node, parent)
    parent.children.splice(index, 0, node)
    return true
  }

  input(data) { this.inputs.set(data.id, data) }

  hidden(node) {
    if (node.type !== NODE.Element) return false
    if (SKIP_TAGS.has(node.tag)) return true
    const a = node.attrs
    if ('hidden' in a || 'inert' in a || a['aria-hidden'] === 'true') return true
    const style = typeof a.style === 'string' ? a.style.replace(/\s+/g, '') : ''
    return /display:none|visibility:hidden/.test(style)
  }

  // Visible text, one line per block.
  text(node = this.root) {
    const out = []
    let line = ''
    const flush = () => { const t = line.replace(/\s+/g, ' ').trim(); if (t) out.push(t); line = '' }
    const walk = (n) => {
      if (!n || this.hidden(n)) return
      if (n.type === NODE.Text) { line += n.text; return }
      if (n.type === NODE.Element && (n.tag === 'input' || n.tag === 'textarea' || n.tag === 'select')) {
        const v = this.value(n)
        if (v) line += ` [${v}] `
      }
      const block = n.type === NODE.Element && BLOCK_TAGS.has(n.tag)
      if (block) flush()
      for (const c of n.children) walk(c)
      if (block) flush()
    }
    walk(node)
    flush()
    return out.filter((l, i) => l !== out[i - 1])
  }

  value(n) {
    const live = this.inputs.get(n.id)
    const type = String(n.attrs.type ?? '').toLowerCase()
    if (type === 'checkbox' || type === 'radio' || n.attrs.role === 'switch') {
      const on = live ? live.isChecked : ('checked' in n.attrs && n.attrs.checked !== false)
      return on ? 'x' : ' '
    }
    return String(live?.text ?? n.attrs.value ?? '')
  }

  // A short name for a node: what a person would call it.
  label(n) {
    if (!n) return ''
    const a = n.attrs ?? {}
    const own = a['aria-label'] || a.title || a.alt || a.placeholder || ''
    const text = this.text(n).join(' ').replace(/\s+/g, ' ').trim()
    return (text || own).slice(0, 120)
  }

  role(n) {
    if (n.type !== NODE.Element) return null
    const role = n.attrs.role
    if (role && OUTLINE_ROLES.has(role)) return role
    if (/^h[1-6]$/.test(n.tag)) return n.tag
    if (n.tag === 'button') return 'button'
    if (n.tag === 'a' && n.attrs.href != null) return 'link'
    if (n.tag === 'dialog') return 'dialog'
    if (n.tag === 'input') return `input:${n.attrs.type ?? 'text'}`
    if (n.tag === 'textarea') return 'textarea'
    if (n.tag === 'select') return 'select'
    if (n.tag === 'img' && n.attrs.alt) return 'img'
    return null
  }

  // Headings, controls, dialogs and the state of each control, indented by nesting of the outlined parts.
  outline(node = this.root) {
    const out = []
    const walk = (n, depth) => {
      if (!n || this.hidden(n)) return
      const role = this.role(n)
      let next = depth
      if (role) {
        const state = []
        const a = n.attrs
        if (a['aria-selected'] === 'true') state.push('selected')
        if (a['aria-checked'] === 'true' || a['data-state'] === 'checked') state.push('on')
        if (a['aria-expanded'] === 'true') state.push('open')
        if (a['aria-current'] && a['aria-current'] !== 'false') state.push('current')
        if ('disabled' in a || a['aria-disabled'] === 'true') state.push('disabled')
        const v = role.startsWith('input') || role === 'textarea' || role === 'select' ? this.value(n) : ''
        const name = this.label(n)
        out.push(`${'  '.repeat(depth)}${role}: ${name}${v && v !== name ? ` = ${JSON.stringify(v)}` : ''}${state.length ? ` (${state.join(', ')})` : ''}`)
        // A control's insides are its name; only dialogs, navigation and lists outline their contents.
        if (!['dialog', 'alertdialog', 'navigation', 'listbox'].includes(role)) return
        next = depth + 1
      }
      for (const c of n.children) walk(c, next)
    }
    walk(node, 0)
    return out
  }
}

function mergeStyle(current, diff) {
  const map = new Map(String(current ?? '').split(';').map((s) => s.split(':').map((x) => x.trim())).filter((p) => p[0]))
  for (const [k, v] of Object.entries(diff)) {
    if (v === false || v == null) map.delete(k)
    else map.set(k, Array.isArray(v) ? v[0] : v)
  }
  return [...map].map(([k, v]) => `${k}:${v}`).join(';')
}

// The page's stylesheets as rrweb inlined them (`_cssText` on <link>/<style>, or a style element's text), parsed into
// plain rules. Enough to answer "what does this class set" and "what is this custom property": no specificity, no
// cascade beyond "the last rule wins", which is how a utility-class stylesheet reads.
export class Styles {
  constructor(dom) {
    this.rules = []
    this.vars = { light: new Map(), dark: new Map() }
    // The page's root element as recorded, and the same element in the dark scheme, to decide which custom-property
    // rules apply to it.
    const html = [...dom.nodes.values()].find((n) => n.tag === 'html')
    const attrs = { ...(html?.attrs ?? {}) }
    this.root = {
      light: { classes: new Set(String(attrs.class ?? '').split(/\s+/).filter(Boolean)), attrs: { ...attrs, 'data-theme': 'light' } },
      dark: { classes: new Set([...String(attrs.class ?? '').split(/\s+/).filter(Boolean), 'dark']), attrs: { ...attrs, 'data-theme': 'dark' } },
    }
    const sheets = []
    for (const n of dom.nodes.values()) {
      if (n.attrs?._cssText) sheets.push(n.attrs._cssText)
      else if (n.type === NODE.Text && n.parent?.tag === 'style' && n.text) sheets.push(n.text)
    }
    for (const css of sheets) this.#parse(css.replace(/\/\*[\s\S]*?\*\//g, ''), [])
    const inline = dom.root && [...dom.nodes.values()].find((n) => n.tag === 'html')?.attrs?.style
    if (typeof inline === 'string') for (const [k, v] of declarations(inline)) if (k.startsWith('--')) { this.vars.light.set(k, v); this.vars.dark.set(k, v) }
  }

  #parse(css, at) {
    let i = 0
    while (i < css.length) {
      const open = css.indexOf('{', i)
      if (open < 0) break
      const head = css.slice(i, open).trim()
      let depth = 1, j = open + 1
      while (j < css.length && depth) { if (css[j] === '{') depth++; else if (css[j] === '}') depth--; j++ }
      const body = css.slice(open + 1, j - 1)
      const semi = head.lastIndexOf(';')
      const selector = semi >= 0 ? head.slice(semi + 1).trim() : head
      if (selector.startsWith('@media') || selector.startsWith('@supports') || selector.startsWith('@layer') || selector.startsWith('@container')) {
        this.#parse(body, [...at, selector])
      } else if (!selector.startsWith('@')) {
        // Nested rules (`&:hover { … }`) are left out; the rule's own declarations are what is read.
        const own = body.replace(/[^;{}]*\{[^{}]*\}/g, '')
        const decls = declarations(own)
        this.rules.push({ selector, at, decls })
        for (const scheme of ['light', 'dark']) {
          if (!selector.split(',').some((part) => matchesRoot(part, this.root[scheme], at))) continue
          for (const [k, v] of decls) if (k.startsWith('--')) this.vars[scheme].set(k, v)
        }
      }
      i = j
    }
  }

  // `var(--x, fallback)` resolved for one scheme. lightningcss writes light/dark pairs as
  // `var(--lightningcss-light, A) var(--lightningcss-dark, B)`; the scheme picks one.
  resolve(value, scheme = 'light', depth = 0) {
    if (depth > 20 || typeof value !== 'string' || !value.includes('var(')) return value
    let out = '', i = 0
    while (i < value.length) {
      const k = value.indexOf('var(', i)
      if (k < 0) { out += value.slice(i); break }
      out += value.slice(i, k)
      let d = 1, j = k + 4
      while (j < value.length && d) { if (value[j] === '(') d++; else if (value[j] === ')') d--; j++ }
      const inner = value.slice(k + 4, j - 1)
      const comma = inner.indexOf(',')
      const name = (comma < 0 ? inner : inner.slice(0, comma)).trim()
      const fallback = comma < 0 ? '' : inner.slice(comma + 1).trim()
      let v
      if (name === '--lightningcss-light') v = scheme === 'light' ? fallback : ''
      else if (name === '--lightningcss-dark') v = scheme === 'dark' ? fallback : ''
      else v = this.vars[scheme].get(name) ?? fallback
      out += this.resolve(v, scheme, depth + 1)
      i = j
    }
    return out.replace(/\s+/g, ' ').trim()
  }

  // What each of a node's classes sets, resolved, light and dark.
  forClasses(classList) {
    const out = []
    for (const c of String(classList ?? '').split(/\s+/).filter(Boolean)) {
      const base = `.${cssEscape(c)}`
      for (const r of this.rules) {
        if (!r.selector.split(',').some((s) => { const t = s.trim(); return t === base || t.startsWith(`${base}:`) || t.startsWith(`${base}::`) })) continue
        for (const [k, v] of r.decls) {
          if (k.startsWith('--tw-')) continue
          const light = this.resolve(v, 'light'), dark = this.resolve(v, 'dark')
          out.push({ cls: c, state: r.selector.slice(base.length).split(',')[0].trim() || null, at: r.at.join(' ') || null, prop: k, light, dark: dark !== light ? dark : null })
        }
      }
    }
    return out
  }
}

// Does one selector of a rule select the root element? Only compound selectors on the root count (`:root`, `html`,
// `.cls`, `[attr]`, `[attr=v]`, wrapped in :where/:is); anything with a combinator or another pseudo-class does not.
// A dark-scheme media query applies only to the dark root.
function matchesRoot(part, root, at) {
  const scheme = root.classes.has('dark') ? 'dark' : 'light'
  for (const a of at) {
    if (/prefers-color-scheme:\s*dark/.test(a) && scheme !== 'dark') return false
    if (/prefers-color-scheme:\s*light/.test(a) && scheme !== 'light') return false
  }
  let sel = part.trim()
  for (let k = 0; k < 4; k++) sel = sel.replace(/^:(where|is)\(([^()]*)\)$/, '$2').trim()
  if (/[\s>+~]/.test(sel.replace(/\[[^\]]*\]/g, ''))) return false
  const tokens = sel.match(/:root|^html|\.[A-Za-z0-9_-]+|\[[^\]]+\]|:[a-z-]+(\([^)]*\))?|^[a-z]+/g) ?? []
  if (tokens.join('') !== sel) return false
  for (const t of tokens) {
    if (t === ':root' || t === 'html') continue
    if (t.startsWith('.')) { if (!root.classes.has(t.slice(1))) return false; continue }
    if (t.startsWith('[')) {
      const m = t.slice(1, -1).match(/^([^=~|^$*]+)(?:[~|^$*]?=["']?([^"']*)["']?)?$/)
      if (!m || !(m[1] in root.attrs)) return false
      if (m[2] !== undefined && String(root.attrs[m[1]]) !== m[2]) return false
      continue
    }
    return false
  }
  return tokens.length > 0
}

function declarations(text) {
  const out = []
  for (const part of String(text).split(/;(?![^(]*\))/)) {
    const c = part.indexOf(':')
    if (c < 0) continue
    const k = part.slice(0, c).trim(), v = part.slice(c + 1).trim()
    if (k) out.push([k, v])
  }
  return out
}

function cssEscape(c) { return c.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`) }

// Plays the events in order and calls `visit` after each one, with the DOM as it then is.
export function play(events, visit) {
  const dom = new Dom()
  const start = events[0]?.timestamp ?? 0
  let href = ''
  for (const e of events) {
    const at = e.timestamp - start
    if (e.type === EVENT.Meta) href = e.data?.href ?? href
    else if (e.type === EVENT.FullSnapshot) dom.load(e.data.node)
    else if (e.type === EVENT.Incremental && dom.root) {
      if (e.data.source === SOURCE.Mutation) dom.mutate(e.data)
      else if (e.data.source === SOURCE.Input) dom.input(e.data)
    }
    if (visit(e, at, dom, href) === false) break
  }
  return dom
}

export function stateAt(events, ms) {
  let href = ''
  const dom = play(events, (e, at, _dom, h) => { if (at > ms) return false; href = h })
  return { dom, href }
}

// What happened, in order: page loads, clicks (with what was clicked), inputs.
export function timeline(events) {
  const lines = []
  play(events, (e, at, dom, href) => {
    const t = `${(at / 1000).toFixed(1).padStart(6)}s`
    if (e.type === EVENT.Meta) lines.push(`${t}  page ${href}`)
    else if (e.type === EVENT.Custom && e.data?.tag === 'cagi-gap') {
      // A part of the recording that was not sent or never came (docs/site-analytics.md § the script, "Leaving").
      const p = e.data.payload ?? {}
      lines.push(`${t}  gap: ${((Math.max(0, (p.to ?? 0) - (p.from ?? 0))) / 1000).toFixed(1)} s of the recording are missing`)
    } else if (e.type === EVENT.FullSnapshot) lines.push(`${t}  snapshot (${dom.nodes.size} nodes) ${dom.text().slice(0, 3).join(' | ').slice(0, 160)}`)
    else if (e.type === EVENT.Incremental && e.data.source === SOURCE.MouseInteraction && e.data.type === CLICK) {
      const n = dom.nodes.get(e.data.id)
      let target = n
      while (target && !dom.role(target) && target.parent) target = target.parent
      const what = target && dom.role(target) ? `${dom.role(target)} "${dom.label(target)}"` : `"${dom.label(n)}"`
      lines.push(`${t}  click ${what}`)
    } else if (e.type === EVENT.Incremental && e.data.source === SOURCE.Input) {
      const n = dom.nodes.get(e.data.id)
      lines.push(`${t}  input ${n ? dom.label(n) || n.attrs.name || n.tag : e.data.id} = ${JSON.stringify(e.data.text)}${e.data.isChecked ? ' (checked)' : ''}`)
    }
  })
  return lines
}

