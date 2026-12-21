import test from 'node:test'
import assert from 'node:assert/strict'
import { LinWebUiClient } from './lin_webui.mjs'

// Minimal DOM stub covering the APIs used by LinWebUiClient.
class StubNode {
  constructor(nodeType, ownerDocument) {
    this.nodeType = nodeType
    this.ownerDocument = ownerDocument
    this.childNodes = []
    this.parentNode = null
    this.attributes = []
    this._listeners = new Map()
    this._textContent = ''
    this.value = ''
    this.checked = false
    this.disabled = false
  }

  get firstChild() {
    return this.childNodes[0] || null
  }

  get textContent() {
    if (this.nodeType === 3) return this._textContent
    return this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value) {
    if (this.nodeType === 3) {
      this._textContent = String(value)
      return
    }
    for (const child of this.childNodes) child.parentNode = null
    this.childNodes = []
    const text = String(value)
    if (text.length > 0) {
      const textNode = this.ownerDocument.createTextNode(text)
      textNode.parentNode = this
      this.childNodes.push(textNode)
    }
  }

  appendChild(node) {
    if (node.nodeType === 11) {
      for (const child of node.childNodes.slice()) {
        node.removeChild(child)
        this.appendChild(child)
      }
      return node
    }
    if (node.parentNode) node.parentNode.removeChild(node)
    this.childNodes.push(node)
    node.parentNode = this
    return node
  }

  insertBefore(node, ref) {
    if (node.nodeType === 11) {
      for (const child of node.childNodes.slice()) {
        node.removeChild(child)
        this.insertBefore(child, ref)
      }
      return node
    }
    if (node.parentNode) node.parentNode.removeChild(node)
    let idx = ref ? this.childNodes.indexOf(ref) : this.childNodes.length
    if (idx < 0) idx = this.childNodes.length
    this.childNodes.splice(idx, 0, node)
    node.parentNode = this
    return node
  }

  removeChild(node) {
    const idx = this.childNodes.indexOf(node)
    if (idx >= 0) {
      this.childNodes.splice(idx, 1)
      node.parentNode = null
    }
    return node
  }

  replaceChild(newNode, oldNode) {
    const idx = this.childNodes.indexOf(oldNode)
    if (idx < 0) throw new Error('replaceChild: old node is not a child')
    if (newNode === oldNode) return oldNode
    oldNode.parentNode = null
    this.childNodes.splice(idx, 1)
    this.insertBefore(newNode, this.childNodes[idx] || null)
    return oldNode
  }

  setAttribute(name, value) {
    const existing = this.attributes.find((attr) => attr.name === name)
    if (existing) {
      existing.value = String(value)
    } else {
      this.attributes.push({ name, value: String(value) })
    }
  }

  getAttribute(name) {
    const attr = this.attributes.find((entry) => entry.name === name)
    return attr ? attr.value : null
  }

  removeAttribute(name) {
    this.attributes = this.attributes.filter((attr) => attr.name !== name)
  }

  addEventListener(eventName, listener) {
    let listeners = this._listeners.get(eventName)
    if (!listeners) {
      listeners = []
      this._listeners.set(eventName, listeners)
    }
    listeners.push(listener)
  }

  removeEventListener(eventName, listener) {
    const listeners = this._listeners.get(eventName)
    if (!listeners) return
    const idx = listeners.indexOf(listener)
    if (idx >= 0) listeners.splice(idx, 1)
    if (listeners.length === 0) this._listeners.delete(eventName)
  }

  listenerCount(eventName) {
    if (eventName) return (this._listeners.get(eventName) || []).length
    let total = 0
    for (const listeners of this._listeners.values()) total += listeners.length
    return total
  }

  listener(eventName) {
    return (this._listeners.get(eventName) || [])[0] || null
  }

  dispatch(eventName, event = {}) {
    const ev = {
      target: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      },
      ...event,
    }
    for (const listener of (this._listeners.get(eventName) || []).slice()) {
      listener(ev)
    }
    return ev
  }
}

class StubDocument {
  createElement(tag) {
    const el = new StubNode(1, this)
    el.tagName = String(tag).toUpperCase()
    el.localName = String(tag)
    return el
  }

  createTextNode(text) {
    const node = new StubNode(3, this)
    node._textContent = String(text)
    return node
  }

  createDocumentFragment() {
    return new StubNode(11, this)
  }
}

globalThis.document = new StubDocument()

function buttonVNode(handlerId, text = '+1') {
  return {
    kind: 'element',
    tag: 'button',
    attrs: [],
    events: [{ event: 'click', handlerId }],
    children: [{ kind: 'text', text }],
  }
}

function divVNode(children) {
  return { kind: 'element', tag: 'div', attrs: [], events: [], children }
}

test('mount attaches listeners; unmount/dispose detach them and are idempotent', () => {
  const container = document.createElement('div')
  const calls = []
  const client = new LinWebUiClient(container, (handlerId, eventName, payload) => {
    calls.push({ handlerId, eventName, payload })
    return []
  })

  const root = client.mount(divVNode([buttonVNode('inc')]))
  assert.equal(root.tagName, 'DIV')
  assert.equal(container.childNodes.length, 1)
  const button = root.childNodes[0]
  assert.equal(button.listenerCount('click'), 1)

  button.dispatch('click')
  assert.deepEqual(calls, [{ handlerId: 'inc', eventName: 'click', payload: '' }])

  client.unmount()
  assert.equal(container.childNodes.length, 0)
  assert.equal(button.listenerCount(), 0)
  assert.equal(client.rootNode, null)

  // Repeated teardown and post-unmount events are inert.
  client.unmount()
  client.dispose()
  button.dispatch('click')
  assert.equal(calls.length, 1)

  // The client can be reused after unmount.
  client.mount(divVNode([buttonVNode('fresh')]))
  assert.equal(container.childNodes.length, 1)
  const freshButton = container.childNodes[0].childNodes[0]
  assert.equal(freshButton.listenerCount('click'), 1)
  freshButton.dispatch('click')
  assert.equal(calls.length, 2)
  assert.equal(calls[1].handlerId, 'fresh')
  client.dispose()
  assert.equal(freshButton.listenerCount(), 0)
})

test('remount detaches listeners bound to the previous tree', () => {
  const container = document.createElement('div')
  const calls = []
  const client = new LinWebUiClient(container, (handlerId) => {
    calls.push(handlerId)
    return []
  })

  const oldRoot = client.mount(divVNode([buttonVNode('old')]))
  const oldButton = oldRoot.childNodes[0]
  assert.equal(oldButton.listenerCount('click'), 1)

  const newRoot = client.mount(divVNode([buttonVNode('new')]))
  const newButton = newRoot.childNodes[0]
  assert.notEqual(newRoot, oldRoot)
  assert.equal(container.childNodes.length, 1)
  assert.equal(container.childNodes[0], newRoot)
  assert.equal(oldButton.listenerCount(), 0)
  assert.equal(newButton.listenerCount('click'), 1)

  oldButton.dispatch('click')
  assert.deepEqual(calls, [])
  newButton.dispatch('click')
  assert.deepEqual(calls, ['new'])
})

test('remove and replace patches detach listeners on removed/replaced subtrees', () => {
  const container = document.createElement('div')
  const calls = []
  const client = new LinWebUiClient(container, (handlerId) => {
    calls.push(handlerId)
    return []
  })

  const root = client.mount({
    kind: 'element',
    tag: 'ul',
    attrs: [],
    events: [],
    children: [
      { kind: 'element', tag: 'li', attrs: [], events: [], children: [buttonVNode('first')] },
      { kind: 'element', tag: 'li', attrs: [], events: [], children: [buttonVNode('second')] },
    ],
  })
  const firstButton = root.childNodes[0].childNodes[0]
  const secondButton = root.childNodes[1].childNodes[0]
  assert.equal(firstButton.listenerCount('click'), 1)
  assert.equal(secondButton.listenerCount('click'), 1)

  client.applyPatches([{ op: 'remove', path: [0] }])
  assert.equal(root.childNodes.length, 1)
  assert.equal(firstButton.listenerCount(), 0)
  assert.equal(secondButton.listenerCount('click'), 1)
  firstButton.dispatch('click')
  assert.deepEqual(calls, [])
  secondButton.dispatch('click')
  assert.deepEqual(calls, ['second'])

  client.applyPatches([
    {
      op: 'replace',
      path: [0],
      node: { kind: 'element', tag: 'li', attrs: [], events: [], children: [buttonVNode('replaced')] },
    },
  ])
  const replacedButton = root.childNodes[0].childNodes[0]
  assert.equal(secondButton.listenerCount(), 0)
  assert.equal(replacedButton.listenerCount('click'), 1)
  secondButton.dispatch('click')
  assert.deepEqual(calls, ['second'])
  replacedButton.dispatch('click')
  assert.deepEqual(calls, ['second', 'replaced'])

  // Root replacement detaches the entire previous tree.
  client.applyOne({
    op: 'replace',
    path: [],
    node: {
      kind: 'element',
      tag: 'section',
      attrs: [],
      events: [],
      children: [buttonVNode('root-new')],
    },
  })
  assert.equal(container.childNodes.length, 1)
  assert.equal(container.childNodes[0].tagName, 'SECTION')
  assert.equal(replacedButton.listenerCount(), 0)
  const rootNewButton = container.childNodes[0].childNodes[0]
  assert.equal(rootNewButton.listenerCount('click'), 1)
  replacedButton.dispatch('click')
  assert.deepEqual(calls, ['second', 'replaced'])
  rootNewButton.dispatch('click')
  assert.deepEqual(calls, ['second', 'replaced', 'root-new'])

  // Root creation follows the same rule: newly attached listeners must not be detached by cleanup.
  client.applyOne({
    op: 'create',
    path: [],
    node: {
      kind: 'element',
      tag: 'article',
      attrs: [],
      events: [],
      children: [buttonVNode('root-created')],
    },
  })
  assert.equal(container.childNodes.length, 1)
  assert.equal(container.childNodes[0].tagName, 'ARTICLE')
  assert.equal(rootNewButton.listenerCount(), 0)
  const createdButton = container.childNodes[0].childNodes[0]
  assert.equal(createdButton.listenerCount('click'), 1)
  createdButton.dispatch('click')
  assert.deepEqual(calls, ['second', 'replaced', 'root-new', 'root-created'])
})

test('hydrate binds SSR listeners and repeated hydrate is idempotent', () => {
  const container = document.createElement('div')
  const rootEl = document.createElement('div')
  rootEl.setAttribute('data-lin-on-click', 'hydrated-btn')
  const child = document.createElement('span')
  rootEl.appendChild(child)
  container.appendChild(rootEl)

  const calls = []
  const client = new LinWebUiClient(container, (handlerId, eventName, payload, ev) => {
    calls.push({ handlerId, eventName, payload, prevented: ev.defaultPrevented })
    return []
  })

  const hydrated = client.hydrate()
  assert.equal(hydrated, rootEl)
  assert.equal(rootEl.listenerCount('click'), 1)
  const boundListener = rootEl.listener('click')

  rootEl.dispatch('click')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].handlerId, 'hydrated-btn')

  const again = client.hydrate()
  assert.equal(again, rootEl)
  assert.equal(rootEl.listener('click'), boundListener)
  assert.equal(rootEl.listenerCount('click'), 1)
  rootEl.dispatch('click')
  assert.equal(calls.length, 2)

  client.unmount()
  assert.equal(container.childNodes.length, 0)
  assert.equal(rootEl.listenerCount(), 0)
  rootEl.dispatch('click')
  assert.equal(calls.length, 2)

  // Hydrating an empty container returns null and is safe.
  assert.equal(client.hydrate(), null)
})

test('hydrate binds listeners across multiple SSR root siblings and stays idempotent', () => {
  const container = document.createElement('div')
  const first = document.createElement('button')
  first.setAttribute('data-lin-on-click', 'first-ssr')
  const second = document.createElement('button')
  second.setAttribute('data-lin-on-click', 'second-ssr')
  container.appendChild(first)
  container.appendChild(second)

  const calls = []
  const client = new LinWebUiClient(container, (handlerId) => {
    calls.push(handlerId)
    return []
  })

  assert.equal(client.hydrate(), first)
  assert.equal(first.listenerCount('click'), 1)
  assert.equal(second.listenerCount('click'), 1)
  const firstBound = first.listener('click')
  const secondBound = second.listener('click')

  assert.equal(client.hydrate(), first)
  assert.equal(first.listener('click'), firstBound)
  assert.equal(second.listener('click'), secondBound)
  assert.equal(first.listenerCount('click'), 1)
  assert.equal(second.listenerCount('click'), 1)
  first.dispatch('click')
  second.dispatch('click')
  assert.deepEqual(calls, ['first-ssr', 'second-ssr'])

  client.unmount()
  assert.equal(container.childNodes.length, 0)
  assert.equal(first.listenerCount(), 0)
  assert.equal(second.listenerCount(), 0)
})

test('hydrate after mount keeps the listeners bound by mount without rebinding', () => {
  const container = document.createElement('div')
  const calls = []
  const client = new LinWebUiClient(container, (handlerId) => {
    calls.push(handlerId)
    return []
  })

  const root = client.mount(divVNode([buttonVNode('mounted-btn')]))
  const button = root.childNodes[0]
  const boundListener = button.listener('click')
  assert.equal(button.listenerCount('click'), 1)

  const hydrated = client.hydrate()
  assert.equal(hydrated, root)
  assert.equal(button.listener('click'), boundListener)
  assert.equal(button.listenerCount('click'), 1)
  button.dispatch('click')
  assert.deepEqual(calls, ['mounted-btn'])

  // Second hydrate remains a no-op (no duplicate listener).
  assert.equal(client.hydrate(), root)
  assert.equal(button.listener('click'), boundListener)
  assert.equal(button.listenerCount('click'), 1)
  button.dispatch('click')
  assert.deepEqual(calls, ['mounted-btn', 'mounted-btn'])
})

test('Fragment root mount keeps listeners across hydrate and supports container-relative patches', () => {
  const container = document.createElement('div')
  const calls = []
  const client = new LinWebUiClient(container, (handlerId) => {
    calls.push(handlerId)
    return []
  })

  const fragmentVNode = {
    kind: 'fragment',
    children: [
      buttonVNode('frag-click'),
      {
        kind: 'element',
        tag: 'span',
        attrs: [{ name: 'id', value: 'tail' }],
        events: [],
        children: [{ kind: 'text', text: 'tail' }],
      },
    ],
  }
  const root = client.mount(fragmentVNode)
  assert.equal(container.childNodes.length, 2)
  const fragButton = container.childNodes[0]
  const tailSpan = container.childNodes[1]
  assert.equal(fragButton.tagName, 'BUTTON')
  assert.equal(tailSpan.tagName, 'SPAN')
  assert.equal(fragButton.listenerCount('click'), 1)
  const boundListener = fragButton.listener('click')

  // hydrate() must recognize the consumed DocumentFragment root as still owned and keep listeners.
  const hydrated = client.hydrate()
  assert.equal(hydrated, root)
  assert.equal(container.childNodes.length, 2)
  assert.equal(fragButton.listenerCount('click'), 1)
  assert.equal(fragButton.listener('click'), boundListener)
  fragButton.dispatch('click')
  assert.deepEqual(calls, ['frag-click'])

  // Patch paths for a fragment root index the container's direct children.
  client.applyPatches([{ op: 'setAttr', path: [1], name: 'data-updated', value: 'yes' }])
  assert.equal(tailSpan.getAttribute('data-updated'), 'yes')

  // Top-level create/remove/reorder patches must operate on the container, not the consumed fragment.
  client.applyPatches([
    {
      op: 'create',
      path: [2],
      node: { kind: 'element', tag: 'em', attrs: [], events: [], children: [{ kind: 'text', text: 'new' }] },
    },
  ])
  assert.equal(container.childNodes.length, 3)
  assert.equal(container.childNodes[2].tagName, 'EM')
  client.applyPatches([{ op: 'reorder', path: [], moves: [{ from: 2, to: 0 }] }])
  assert.equal(container.childNodes[0].tagName, 'EM')
  assert.equal(container.childNodes[1], fragButton)
  assert.equal(container.childNodes[2], tailSpan)
  client.applyPatches([{ op: 'remove', path: [0] }])
  assert.equal(container.childNodes.length, 2)
  assert.equal(container.childNodes[0], fragButton)
  assert.equal(container.childNodes[1], tailSpan)

  client.unmount()
  assert.equal(container.childNodes.length, 0)
  assert.equal(fragButton.listenerCount(), 0)
  fragButton.dispatch('click')
  assert.deepEqual(calls, ['frag-click'])
})

test('event callback patches are applied and submit events are prevented', () => {
  const container = document.createElement('div')
  const client = new LinWebUiClient(container, (handlerId, _eventName, payload) => {
    if (handlerId === 'submit') return [{ op: 'setText', path: [0], text: payload }]
    return []
  })

  const root = client.mount({
    kind: 'element',
    tag: 'form',
    attrs: [],
    events: [{ event: 'submit', handlerId: 'submit' }],
    children: [{ kind: 'text', text: 'idle' }],
  })
  const input = document.createElement('input')
  input.value = 'typed'
  const ev = root.dispatch('submit', { target: input })
  assert.equal(ev.defaultPrevented, true)
  assert.equal(root.textContent, 'typed')
})

test('RFC 8259 control-character escapes mount and patch through JSON', () => {
  const container = document.createElement('div')
  const client = new LinWebUiClient(container, () => [])

  const vnodeJson = '{"kind":"element","tag":"div","attrs":[{"name":"title","value":"\\u0000\\u0001\\b\\f\\n\\r\\t\\u001f \\\"q\\\" \\\\ / é😀"}],"events":[],"children":[{"kind":"text","text":"\\u0000\\u0001\\b\\f\\n\\r\\t\\u001f"}]}'
  const root = client.mount(vnodeJson)
  assert.equal(root.getAttribute('title'), '\u0000\u0001\b\f\n\r\t\u001f "q" \\ / é😀')
  assert.equal(root.childNodes[0].textContent, '\u0000\u0001\b\f\n\r\t\u001f')

  client.applyPatches('[{"op":"setAttr","path":[],"name":"data-ctrl","value":"\\u000b\\u000e"},{"op":"setText","path":[0],"text":"line1\\nline2\\t\\"quoted\\" \\\\ \\u0000"}]')
  assert.equal(root.getAttribute('data-ctrl'), '\u000b\u000e')
  assert.equal(root.childNodes[0].textContent, 'line1\nline2\t"quoted" \\ \u0000')

  client.applyPatches('[{"op":"create","path":[1],"node":{"kind":"text","text":"\\b\\f\\r"}}]')
  assert.equal(root.childNodes[1].textContent, '\b\f\r')
  client.unmount()
})

test('repeated setEvent/removeEvent patches replace listeners without accumulating', () => {
  const container = document.createElement('div')
  const calls = []
  const client = new LinWebUiClient(container, (handlerId) => {
    calls.push(handlerId)
    return []
  })
  const root = client.mount(divVNode([buttonVNode('initial')]))
  const button = root.childNodes[0]
  assert.equal(button.listenerCount('click'), 1)
  assert.equal(client.listenerRoots.size, 1)

  for (let i = 0; i < 20; i++) {
    client.applyPatches([{ op: 'setEvent', path: [0], event: 'click', handlerId: `handler-${i}` }])
    assert.equal(button.listenerCount('click'), 1)
    assert.equal(client.listenerRoots.size, 1)
    button.dispatch('click')
    assert.equal(calls[calls.length - 1], `handler-${i}`)
    assert.equal(calls.length, i + 1)
  }

  client.applyPatches([{ op: 'setEvent', path: [0], event: 'input', handlerId: 'input-handler' }])
  assert.equal(button.listenerCount(), 2)
  assert.equal(client.listenerRoots.size, 1)

  client.applyPatches([{ op: 'removeEvent', path: [0], event: 'click' }])
  assert.equal(button.listenerCount('click'), 0)
  assert.equal(button.listenerCount('input'), 1)
  assert.equal(client.listenerRoots.size, 1)

  client.applyPatches([{ op: 'removeEvent', path: [0], event: 'input' }])
  assert.equal(button.listenerCount(), 0)
  assert.equal(client.listenerRoots.size, 0)
  button.dispatch('click')
  assert.equal(calls.length, 20)
})

test('repeated mount/unmount cycles release nested listener registrations', () => {
  const container = document.createElement('div')
  const calls = []
  const client = new LinWebUiClient(container, (handlerId) => {
    calls.push(handlerId)
    return []
  })

  for (let i = 0; i < 25; i++) {
    const tree = {
      kind: 'element',
      tag: 'div',
      attrs: [],
      events: [{ event: 'click', handlerId: `root-${i}` }],
      children: [
        {
          kind: 'element',
          tag: 'section',
          attrs: [],
          events: [{ event: 'input', handlerId: `section-${i}` }],
          children: [buttonVNode(`button-${i}`)],
        },
      ],
    }
    const root = client.mount(tree)
    const section = root.childNodes[0]
    const button = section.childNodes[0]
    assert.equal(root.listenerCount('click'), 1)
    assert.equal(section.listenerCount('input'), 1)
    assert.equal(button.listenerCount('click'), 1)
    assert.equal(client.listenerRoots.size, 3)

    root.dispatch('click')
    section.dispatch('input')
    button.dispatch('click')
    assert.deepEqual(calls.slice(-3), [`root-${i}`, `section-${i}`, `button-${i}`])

    client.unmount()
    assert.equal(root.listenerCount(), 0)
    assert.equal(section.listenerCount(), 0)
    assert.equal(button.listenerCount(), 0)
    assert.equal(client.listenerRoots.size, 0)
    assert.equal(container.childNodes.length, 0)
    button.dispatch('click')
  }
  assert.equal(calls.length, 25 * 3)
})

test('failed create/replace target lookups do not retain orphan listeners', () => {
  const container = document.createElement('div')
  const calls = []
  const client = new LinWebUiClient(container, (handlerId) => {
    calls.push(handlerId)
    return []
  })
  const root = client.mount(divVNode([]))
  assert.equal(client.listenerRoots.size, 0)

  // Missing parent path must be rejected before constructing/listener-binding the child.
  client.applyPatches([{ op: 'create', path: [5, 0], node: buttonVNode('orphan-create') }])
  assert.equal(client.listenerRoots.size, 0)
  assert.equal(root.childNodes.length, 0)

  // Missing replace target must likewise not retain a discarded node or its listeners.
  client.applyPatches([{ op: 'replace', path: [0], node: buttonVNode('orphan-replace') }])
  assert.equal(client.listenerRoots.size, 0)
  assert.equal(root.childNodes.length, 0)

  // A valid create still works and is tracked/cleaned up normally.
  client.applyPatches([{ op: 'create', path: [0], node: buttonVNode('valid') }])
  assert.equal(root.childNodes.length, 1)
  assert.equal(client.listenerRoots.size, 1)
  const button = root.childNodes[0]
  button.dispatch('click')
  assert.deepEqual(calls, ['valid'])
  client.unmount()
  assert.equal(client.listenerRoots.size, 0)
  assert.equal(button.listenerCount(), 0)
})
