# webui

> **Deprecated**: `lin-community/webui` is retired. Please migrate browser/DOM apps to [**`lin-community/web`**](https://github.com/lin-community/web) + [**`lin-community/loom`**](https://github.com/lin-community/loom) (zero-VDOM reactive UI), and native desktop webview apps to [**`lin-community/grove-webview`**](https://github.com/lin-community/grove-webview). Existing tags stay frozen for compatibility.

Pure-Lin reactive Web UI component framework featuring fine-grained **Signals**, **Computed** memos, **Effects**, **Batched updates**, **keyed Virtual DOM diffing & patching**, **XSS-safe SSR HTML rendering**, and a browser **JS / WebAssembly hydration & mount runtime**.

- **100% Pure Lin (`[pure]`)** — zero external dependencies, zero `std.ffi` / `@Extern` / `@Link`.
- **Cross-target ready** — passes all tests natively, on `--target wasm32-wasi`, and on `--target js`.
- **Minimal keyed reconciliation** — `Diff(oldTree, newTree)` produces minimal `Create`, `Remove`, `Replace`, `SetText`, `SetAttr`, `RemoveAttr`, `SetEvent`, `RemoveEvent`, and `Reorder` patches.
- **Strict XSS-safe SSR** — escapes `&`, `<`, `>`, `"`, `'` in both text and attribute contexts and emits valid HTML5 void tags (`<input>`, `<br>`, `<img>`, `<meta>`, etc.).

## Installation

Add `webui` to your `lin.toml`:

```toml
[dependencies]
webui = "0.2.0"
```

## Quick Start

### 1. Reactive Signals, Computed, Effects & Batching

```lin
import webui

let store = webui.SignalStore.New()
let count = store.CreateSignal(1)
let doubled = store.CreateComputed(0) { => count.Get() * 2 }

let eff = store.Effect { =>
	Println("doubled = " + I64ToString(doubled.Get()))
}

store.Batch { =>
	count.Set(2)
	count.Update { n => n + 3 }
}
// Effect runs once with doubled = 10

eff.Dispose()
```

### Cleanup & Disposal

All reactive resources release their subscriptions on disposal so repeated mount/unmount cycles do not leak:

```lin
let store = webui.SignalStore.New()
let count = store.CreateSignal(0)

let app = webui.AppRuntime.Mount(store) { =>
	webui.P([webui.Text(I64ToString(count.Get()))])
}

// effect subscriptions, handlers and queued patches are released:
app.Dispose() // alias: app.Unmount()
app.IsDisposed()    // true; further On/Dispatch/render calls are inert

// Inspect subscriber/effect bookkeeping:
count.SubscriberCount()      // 0 after app.Dispose()
store.ActiveEffectCount()    // 0 when no Effect/Computed remains
store.TrackedSignalCount()   // 0 when no signal has subscribers
```

`EffectHandle.Dispose()` (idempotent), `Computed.Dispose()`, and `AppRuntime.Dispose()`/`Unmount()` all drop empty subscriber buckets, queued pending effects, and effect nodes; `Signal[T]` / `Computed[T]` expose `SubscriberCount()`, `EffectHandle` exposes `IsActive()`, and `Computed[T]` exposes `IsDisposed()` for leak checks.

### 2. Reactive Component & Minimal VDOM Diffing

```lin
import webui

let store = webui.SignalStore.New()
let count = store.CreateSignal(0)

let app = webui.AppRuntime.Mount(store) { =>
	webui.Section([
		webui.H1([webui.Text("Lin Counter")]),
		webui.P([webui.Text("Count: " + I64ToString(count.Get()))]).Class("count"),
		webui.Button([webui.Text("+1")]).OnClick("inc")
	])
}

app.On("inc") { _ =>
	count.Update { n => n + 1 }
}

// Initial SSR HTML:
let html = app.RenderHtml()

// Simulate click -> triggers minimal SetText patch:
_ = app.DispatchEvent("inc", "")
let patchJson = app.TakePatchesJson()
```

### 3. Server-Side Rendering (SSR)

```lin
let page = webui.RenderDocument(
	"My Lin App",
	[webui.Meta("viewport", "width=device-width, initial-scale=1")],
	app.CurrentTree()
)
```

Use `app.RenderHydratableHtml()` when serving SSR HTML intended for client-side hydration (`data-lin-on-*` and `data-lin-key` attributes are emitted automatically).

### 4. Structured Errors (`WebUiError`)

`ApplyPatch` and `ApplyPatches` return `VNode ! WebUiError` where `WebUiError` pairs a `WebUiErrorKind` (`IndexOutOfBounds`, `InvalidTarget`, `InvalidPath`) with a `message` (both implement `Eq` and `ToString`).

## Browser Hydration & Mount Wiring (`js/lin_webui.mjs`)

Run the browser runtime unit tests with Node.js:

```sh
node --test js/lin_webui.test.mjs
```

### Option A: `--target js`

```js
import * as app from './dist/counter.mjs'
import { mountJsApp } from './js/lin_webui.mjs'

// Fresh client mount:
mountJsApp(document.getElementById('app'), app)

// Or hydrate SSR HTML rendered by RenderToHydratableHtml():
mountJsApp(document.getElementById('app'), app, { hydrate: true })

// The returned client can unmount cleanly, detaching all DOM event listeners:
// client.unmount() (alias: client.dispose())
```

`LinWebUiClient` detaches listeners for removed/replaced DOM subtrees (`remove` / `replace` patches), on every re-`mount()`, and on `unmount()` / `dispose()`; `mountJsApp`/`mountWasmApp` return the client so you can call `client.unmount()` when tearing down. `hydrate()` is idempotent: when the client already owns a mounted or hydrated tree (including a `Fragment` root), it returns the existing root without detaching or rebinding listeners; after `unmount()` (or when the root is no longer in the container) it binds listeners from SSR `data-lin-on-*` markers.

> **Limitation — SSR fragment roots:** `hydrate()` binds listeners across every top-level node in the container, but it cannot reconstruct a `Fragment` root from SSR HTML: it tracks only `container.firstChild` as the client root and leaves `rootIsFragment` as `false`. Multi-root SSR output (for example `RenderToHydratableHtml(Fragment([...]))`) is therefore hydrated as a single-root tree — `hydrate()` returns the first root node, and subsequent patch paths resolve relative to that node instead of container-relative like a fragment root created by `mount()`. For multi-root SSR output that will receive patches, wrap the root in a single element (recommended) or mount a `Fragment` VNode on the client; only `mount()`-created `Fragment` roots get container-relative top-level patch semantics.

### Option B: `--target wasm32-none`

```js
import { mountWasmApp } from './js/lin_webui.mjs'

const { instance } = await WebAssembly.instantiateStreaming(fetch('./dist/counter.wasm'))
mountWasmApp(document.getElementById('app'), instance.exports, { hydrate: false })
```

## Benchmarks

Run the native benchmark suite (keyed VDOM diff, SSR rendering, HTML escaping, and JSON patch encoding):

```sh
lin bench . --samples 5 --time 200ms
```

## License

Apache-2.0 — see [LICENSE](LICENSE).
