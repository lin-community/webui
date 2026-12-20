// Pure-ES-module browser mount, SSR hydration, and VDOM patch runtime for Lin `webui`.

/**
 * Browser-side Virtual DOM mounter, SSR hydrator, and patch applier.
 * Consumes JSON produced by `AppRuntime.InitialMountJson()` and `AppRuntime.TakePatchesJson()`.
 */
export class LinWebUiClient {
  constructor(container, onEvent) {
    this.container = container
    this.onEvent = onEvent
    this.rootNode = null
    this.rootIsFragment = false
    this.hasTree = false
    this.listenerRegistry = new WeakMap()
    this.listenerRoots = new Set()
  }

  /**
   * Builds and mounts an initial DOM tree from `VNodeToJson` / `AppRuntime.InitialMountJson()`.
   */
  mount(vnodeOrJson) {
    const vnode = typeof vnodeOrJson === 'string' ? JSON.parse(vnodeOrJson) : vnodeOrJson
    this.detachAllListeners()
    this.container.textContent = ''
    const node = this.createDomNode(vnode)
    this.container.appendChild(node)
    this.rootNode = node
    // A DocumentFragment root is consumed by appendChild(): its flattened children are now the
    // container's direct children, but listeners stay attached to those children.
    this.rootIsFragment = !!vnode && vnode.kind === 'fragment'
    this.hasTree = true
    return this.rootNode
  }

  /**
   * Hydrates existing SSR HTML inside `this.container` rendered by `RenderToHydratableHtml()`.
   * Binds DOM event listeners from `data-lin-on-<event>="<handlerId>"` attributes.
   *
   * Limitation (SSR fragment roots): listener hydration walks all top-level container children,
   * but the client still tracks only `container.firstChild` as `rootNode` and leaves
   * `rootIsFragment` false because a Fragment root cannot be reconstructed from SSR HTML.
   * Multi-root SSR output (for example from `RenderToHydratableHtml(Fragment([...]))`) is
   * therefore hydrated as a single-root tree: `hydrate()` returns the first root node and later
   * patch paths resolve relative to that node rather than container-relative like a mounted
   * Fragment root. Wrap multi-root SSR output in a single element, or client-mount a Fragment
   * VNode, when container-relative top-level patch semantics are required.
   */
  hydrate() {
    // Already mounted/hydrated: keep the existing tree and the listeners bound by mount().
    // For a DocumentFragment root, the live root nodes are the container's children, so the
    // consumed fragment itself no longer has a parentNode.
    if (this.hasTree && (this.rootIsFragment || (this.rootNode && this.rootNode.parentNode === this.container))) {
      return this.rootNode
    }
    this.detachAllListeners()
    this.hasTree = false
    this.rootIsFragment = false
    this.rootNode = this.container.firstChild
    if (!this.rootNode) return null
    for (const child of Array.from(this.container.childNodes)) {
      this.hydrateSubtree(child)
    }
    this.hasTree = true
    return this.rootNode
  }

  /**
   * Unmounts the current tree: removes every bound DOM event listener, clears the container, and
   * resets the root node. Safe to call repeatedly or before any `mount`/`hydrate`.
   */
  unmount() {
    this.detachAllListeners()
    this.rootNode = null
    this.rootIsFragment = false
    this.hasTree = false
    if (this.container) {
      this.container.textContent = ''
    }
  }

  /** Alias for `unmount()` matching the Lin-side `AppRuntime.Dispose()` naming. */
  dispose() {
    this.unmount()
  }

  hydrateSubtree(node) {
    if (node.nodeType === 1) {
      const attrs = Array.from(node.attributes || [])
      for (const attr of attrs) {
        if (attr.name.startsWith('data-lin-on-')) {
          const eventName = attr.name.slice('data-lin-on-'.length)
          this.attachEvent(node, eventName, attr.value)
        }
      }
      for (let i = 0; i < node.childNodes.length; i++) {
        this.hydrateSubtree(node.childNodes[i])
      }
    }
  }

  createDomNode(vnode) {
    if (!vnode) return document.createTextNode('')
    if (vnode.kind === 'text') {
      return document.createTextNode(vnode.text ?? '')
    }
    if (vnode.kind === 'fragment') {
      const frag = document.createDocumentFragment()
      for (const child of vnode.children || []) {
        frag.appendChild(this.createDomNode(child))
      }
      return frag
    }
    const el = document.createElement(vnode.tag)
    if (vnode.key) {
      el.setAttribute('data-lin-key', vnode.key)
    }
    for (const attr of vnode.attrs || []) {
      this.applyAttribute(el, attr.name, attr.value)
    }
    for (const ev of vnode.events || []) {
      this.attachEvent(el, ev.event, ev.handlerId)
    }
    for (const child of vnode.children || []) {
      el.appendChild(this.createDomNode(child))
    }
    return el
  }

  applyAttribute(el, name, value) {
    if (name === 'value' && 'value' in el) {
      el.value = value
    } else if (name === 'checked' && 'checked' in el) {
      el.checked = value === 'checked' || value === 'true' || value === ''
    } else if (name === 'disabled' && 'disabled' in el) {
      el.disabled = value === 'disabled' || value === 'true' || value === ''
    }
    el.setAttribute(name, value)
  }

  removeAttribute(el, name) {
    if (name === 'checked' && 'checked' in el) {
      el.checked = false
    } else if (name === 'disabled' && 'disabled' in el) {
      el.disabled = false
    } else if (name === 'value' && 'value' in el) {
      el.value = ''
    }
    el.removeAttribute(name)
  }

  attachEvent(el, eventName, handlerId) {
    let map = this.listenerRegistry.get(el)
    if (!map) {
      map = new Map()
      this.listenerRegistry.set(el, map)
    }
    const prev = map.get(eventName)
    if (prev) {
      el.removeEventListener(eventName, prev)
    }
    const listener = (ev) => {
      if (eventName === 'submit') ev.preventDefault()
      let payload = ''
      if (ev.target && typeof ev.target.value === 'string') {
        payload = ev.target.value
      }
      if (this.onEvent) {
        const result = this.onEvent(handlerId, eventName, payload, ev)
        if (result) {
          this.applyPatches(result)
        }
      }
    }
    map.set(eventName, listener)
    this.listenerRoots.add(el)
    el.addEventListener(eventName, listener)
  }

  detachEvent(el, eventName) {
    const map = this.listenerRegistry.get(el)
    if (!map) return
    const prev = map.get(eventName)
    if (prev) {
      el.removeEventListener(eventName, prev)
      map.delete(eventName)
    }
    if (map.size === 0) {
      this.listenerRegistry.delete(el)
      this.listenerRoots.delete(el)
    }
  }

  /** Detaches all listeners registered on `el`, returning them to the garbage collector. */
  detachElement(el) {
    const map = this.listenerRegistry.get(el)
    if (map) {
      for (const [eventName, listener] of map) {
        el.removeEventListener(eventName, listener)
      }
      map.clear()
      this.listenerRegistry.delete(el)
    }
    this.listenerRoots.delete(el)
  }

  /** Detaches listeners for `node` and every descendant before it leaves the DOM. */
  detachSubtree(node) {
    if (!node) return
    if (node.nodeType === 1) {
      this.detachElement(node)
    }
    const children = node.childNodes
    if (children) {
      for (let i = 0; i < children.length; i++) {
        this.detachSubtree(children[i])
      }
    }
  }

  /** Detaches every listener ever attached by this client (used by mount/hydrate/unmount). */
  detachAllListeners() {
    for (const el of Array.from(this.listenerRoots)) {
      this.detachElement(el)
    }
    this.listenerRoots.clear()
  }

  resolveNode(path) {
    if (path.length === 0) return this.rootNode
    let cur = this.rootIsFragment ? this.container : this.rootNode
    for (let i = 0; i < path.length; i++) {
      if (!cur || !cur.childNodes) return null
      cur = cur.childNodes[path[i]]
    }
    return cur
  }

  /** Resolves the parent of a patch target path, accounting for a consumed fragment root. */
  resolveParentNode(path) {
    if (path.length === 1 && this.rootIsFragment) return this.container
    return this.resolveNode(path.slice(0, -1))
  }

  /**
   * Applies an array or JSON string of `Patch` operations from `AppRuntime.TakePatchesJson()`.
   */
  applyPatches(patchesOrJson) {
    const patches = typeof patchesOrJson === 'string' ? JSON.parse(patchesOrJson) : patchesOrJson
    if (!Array.isArray(patches) || patches.length === 0) return
    for (const patch of patches) {
      this.applyOne(patch)
    }
  }

  applyOne(patch) {
    const path = patch.path || []
    switch (patch.op) {
      case 'create': {
        if (path.length === 0) {
          // Detach old listeners before creating the new root so the new node's listeners survive.
          this.detachAllListeners()
          this.container.textContent = ''
          const newNode = this.createDomNode(patch.node)
          this.container.appendChild(newNode)
          this.rootNode = newNode
          this.rootIsFragment = !!patch.node && patch.node.kind === 'fragment'
          this.hasTree = true
          return
        }
        const newNode = this.createDomNode(patch.node)
        const parent = this.resolveParentNode(path)
        const idx = path[path.length - 1]
        if (!parent) return
        const ref = parent.childNodes[idx] || null
        parent.insertBefore(newNode, ref)
        break
      }
      case 'remove': {
        if (path.length === 0) return
        const parent = this.resolveParentNode(path)
        const idx = path[path.length - 1]
        if (!parent) return
        const target = parent.childNodes[idx]
        if (target) {
          this.detachSubtree(target)
          parent.removeChild(target)
        }
        break
      }
      case 'replace': {
        if (path.length === 0) {
          const oldRoot = this.rootNode
          const wasFragment = this.rootIsFragment
          // Detach old listeners before creating the new root so the new node's listeners survive.
          this.detachAllListeners()
          const newNode = this.createDomNode(patch.node)
          if (!wasFragment && oldRoot && oldRoot.parentNode === this.container) {
            oldRoot.parentNode.replaceChild(newNode, oldRoot)
          } else {
            this.container.textContent = ''
            this.container.appendChild(newNode)
          }
          this.rootNode = newNode
          this.rootIsFragment = !!patch.node && patch.node.kind === 'fragment'
          this.hasTree = true
          return
        }
        const newNode = this.createDomNode(patch.node)
        const target = this.resolveNode(path)
        if (target && target.parentNode) {
          this.detachSubtree(target)
          target.parentNode.replaceChild(newNode, target)
        }
        break
      }
      case 'setText': {
        const target = this.resolveNode(path)
        if (target) target.textContent = patch.text ?? ''
        break
      }
      case 'setAttr': {
        const target = this.resolveNode(path)
        if (target && target.setAttribute) {
          this.applyAttribute(target, patch.name, patch.value)
        }
        break
      }
      case 'removeAttr': {
        const target = this.resolveNode(path)
        if (target && target.removeAttribute) {
          this.removeAttribute(target, patch.name)
        }
        break
      }
      case 'setEvent': {
        const target = this.resolveNode(path)
        if (target && target.addEventListener) {
          this.attachEvent(target, patch.event, patch.handlerId)
        }
        break
      }
      case 'removeEvent': {
        const target = this.resolveNode(path)
        if (target && target.removeEventListener) {
          this.detachEvent(target, patch.event)
        }
        break
      }
      case 'reorder': {
        const parent = this.rootIsFragment && path.length === 0 ? this.container : this.resolveNode(path)
        if (!parent || !Array.isArray(patch.moves)) return
        for (const move of patch.moves) {
          const moving = parent.childNodes[move.from]
          if (!moving) continue
          parent.removeChild(moving)
          const ref = parent.childNodes[move.to] || null
          parent.insertBefore(moving, ref)
        }
        break
      }
      default:
        break
    }
  }
}

/**
 * Convenience helper connecting a `--target js` Lin module exposing
 * `MountJson() -> string` and `DispatchEvent(handlerId, payload) -> string` (patch JSON).
 */
export function mountJsApp(container, linApp, { hydrate = false } = {}) {
  const client = new LinWebUiClient(container, (handlerId, _eventName, payload) => {
    return linApp.DispatchEvent(handlerId, payload)
  })
  if (hydrate) {
    client.hydrate()
  } else {
    client.mount(linApp.MountJson())
  }
  return client
}

/**
 * Convenience helper connecting a `--target wasm32-none` Lin WASM module exporting linear memory
 * and UTF-8 JSON command/patch accessors.
 */
export function mountWasmApp(container, wasmExports, { hydrate = false } = {}) {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()

  const readUtf8 = (ptr, len) => decoder.decode(new Uint8Array(wasmExports.memory.buffer, ptr, len))

  const client = new LinWebUiClient(container, (handlerId, _eventName, payload) => {
    const hBytes = encoder.encode(handlerId)
    const pBytes = encoder.encode(payload)
    const hPtr = wasmExports.Alloc(hBytes.length)
    new Uint8Array(wasmExports.memory.buffer, hPtr, hBytes.length).set(hBytes)
    const pPtr = wasmExports.Alloc(pBytes.length)
    new Uint8Array(wasmExports.memory.buffer, pPtr, pBytes.length).set(pBytes)
    const outLen = wasmExports.DispatchEvent(hPtr, hBytes.length, pPtr, pBytes.length)
    return readUtf8(wasmExports.OutputPtr(), outLen)
  })

  if (hydrate) {
    client.hydrate()
  } else {
    const len = wasmExports.Mount()
    client.mount(readUtf8(wasmExports.OutputPtr(), len))
  }
  return client
}
