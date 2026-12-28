# webui

> **已废弃（Deprecated）**：`lin-community/webui` 已退役；浏览器/DOM 应用请迁移至 [**`lin-community/web`**](https://github.com/lin-community/web) + [**`lin-community/loom`**](https://github.com/lin-community/loom)（零 VDOM 响应式 UI 框架），原生桌面 WebView 应用请迁移至 [**`lin-community/grove-webview`**](https://github.com/lin-community/grove-webview)。现有 tag 保持冻结以兼容历史依赖。

[English](README.md) | **简体中文**

纯 Lin 响应式 Web UI 组件框架，提供细粒度 **Signals**、**Computed** 派生计算、**Effects**、**批处理更新（Batch）**、**带 key 的虚拟 DOM 差分与补丁**、**XSS 安全的 SSR HTML 渲染** 以及浏览器 **JS / WebAssembly 水合与挂载运行时**。

- **100% 纯 Lin（`[pure]`）** — 零外部依赖，零 `std.ffi` / `@Extern` / `@Link`。
- **跨目标就绪** — 在原生平台、`--target wasm32-wasi` 与 `--target js` 上均通过全部测试。
- **最小化 keyed 协调** — `Diff(oldTree, newTree)` 生成最小化的 `Create`、`Remove`、`Replace`、`SetText`、`SetAttr`、`RemoveAttr`、`SetEvent`、`RemoveEvent` 与 `Reorder` 补丁。
- **严格 XSS 安全 SSR** — 在文本和属性上下文中转义 `&`、`<`、`>`、`"`、`'`，并输出合法的 HTML5 空元素标签（`<input>`、`<br>`、`<img>`、`<meta>` 等）。

## 安装

请通过 `lin add lin-community/webui` 将 `webui` 添加到 `lin.toml`：

```toml
[dependencies]
webui = "*"
```

## 快速开始

### 1. 响应式 Signals、Computed、Effects 与批处理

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
// Effect 仅触发一次，此时 doubled = 10

eff.Dispose()
```

### 清理与释放

所有响应式资源在释放时都会解除订阅，避免反复挂载/卸载造成内存泄漏：

```lin
let store = webui.SignalStore.New()
let count = store.CreateSignal(0)

let app = webui.AppRuntime.Mount(store) { =>
	webui.P([webui.Text(I64ToString(count.Get()))])
}

// 释放 effect 订阅、事件处理器与排队补丁：
app.Dispose() // 别名：app.Unmount()
app.IsDisposed()    // true；后续 On/Dispatch/render 调用均为无操作

// 检查订阅者/effect 记账信息：
count.SubscriberCount()      // app.Dispose() 后为 0
store.ActiveEffectCount()    // 无剩余 Effect/Computed 时为 0
store.TrackedSignalCount()   // 无订阅者的信号不再保留时为 0
```

`EffectHandle.Dispose()`（幂等）、`Computed.Dispose()` 与 `AppRuntime.Dispose()`/`Unmount()` 都会清理空的订阅者桶、待执行的 effect 队列与 effect 节点；`Signal[T]` / `Computed[T]` 暴露 `SubscriberCount()`，`EffectHandle` 暴露 `IsActive()`，`Computed[T]` 暴露 `IsDisposed()` 以便进行泄漏检查。

### 2. 响应式组件与最小化 VDOM 差分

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

// 初始 SSR HTML：
let html = app.RenderHtml()

// 模拟点击 -> 触发最小化的 SetText 补丁：
_ = app.DispatchEvent("inc", "")
let patchJson = app.TakePatchesJson()
```

### 3. 服务端渲染（SSR）

```lin
let page = webui.RenderDocument(
	"My Lin App",
	[webui.Meta("viewport", "width=device-width, initial-scale=1")],
	app.CurrentTree()
)
```

输出用于客户端水合的 SSR HTML 时请使用 `app.RenderHydratableHtml()`（会自动输出 `data-lin-on-*` 与 `data-lin-key` 属性）。

### 4. 结构化错误（`WebUiError`）

`ApplyPatch` 与 `ApplyPatches` 返回 `VNode ! WebUiError`；`WebUiError` 包含 `WebUiErrorKind`（`IndexOutOfBounds`、`InvalidTarget`、`InvalidPath`）与 `message`（均实现 `Eq` 与 `ToString`）。

## 浏览器水合与挂载接入（`js/lin_webui.mjs`）

使用 Node.js 运行浏览器运行时单元测试：

```sh
node --test js/lin_webui.test.mjs
```

### 方式 A：`--target js`

```js
import * as app from './dist/counter.mjs'
import { mountJsApp } from './js/lin_webui.mjs'

// 全新客户端挂载：
mountJsApp(document.getElementById('app'), app)

// 或水合由 RenderToHydratableHtml() 输出的 SSR HTML：
mountJsApp(document.getElementById('app'), app, { hydrate: true })

// 返回的客户端实例可干净卸载并解绑全部 DOM 事件监听器：
// client.unmount()（别名：client.dispose()）
```

`LinWebUiClient` 会在 DOM 子树被移除/替换（`remove` / `replace` 补丁）、每次重新 `mount()` 以及调用 `unmount()` / `dispose()` 时解绑监听器；`mountJsApp`/`mountWasmApp` 会返回客户端实例，便于在销毁时调用 `client.unmount()`。`hydrate()` 是幂等的：当客户端已持有已挂载或已水合的树（含 `Fragment` 根节点）时，它会直接返回现有根节点而不解绑或重绑监听器；在 `unmount()` 之后（或根节点不再位于容器内时），它会从 SSR 的 `data-lin-on-*` 标记绑定监听器。

> **限制 — SSR Fragment 根节点**：`hydrate()` 会跨容器内所有顶层节点绑定监听器，但无法从 SSR HTML 重建 `Fragment` 根节点：它仅将 `container.firstChild` 追踪为客户端根节点并将 `rootIsFragment` 保持为 `false`。因此多根 SSR 输出（例如 `RenderToHydratableHtml(Fragment([...]))`）会作为单根树水合 —— `hydrate()` 返回首个根节点，后续补丁路径将相对于该节点而非像 `mount()` 创建的 Fragment 根那样相对于容器解析。若多根 SSR 输出需要接收补丁，建议用单个根元素包裹（推荐）或在客户端直接挂载 `Fragment` VNode；只有通过 `mount()` 创建的 `Fragment` 根才具备容器相对的顶层补丁语义。

### 方式 B：`--target wasm32-none`

```js
import { mountWasmApp } from './js/lin_webui.mjs'

const { instance } = await WebAssembly.instantiateStreaming(fetch('./dist/counter.wasm'))
mountWasmApp(document.getElementById('app'), instance.exports, { hydrate: false })
```

## 基准测试

运行原生基准测试套件（带 key 的 VDOM 差分、SSR 渲染、HTML 转义与 JSON 补丁编码）：

```sh
lin bench . --samples 5 --time 200ms
```

## 许可证

Apache-2.0 — 详见 [LICENSE](LICENSE).
