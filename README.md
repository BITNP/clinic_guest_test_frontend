# clinic_guest_test_frontend

电脑诊所访客端，用于在访客设备上执行浏览器测试。

项目使用 Vue 3、TypeScript 和 Vite。页面部署在 `/test/`，不得部署到站点根路径。

## Recommended IDE Setup

[VS Code](https://code.visualstudio.com/) + [Vue (Official)](https://marketplace.visualstudio.com/items?itemName=Vue.volar) (and disable Vetur).

## Recommended Browser Setup

- Chromium-based browsers (Chrome, Edge, Brave, etc.):
  - [Vue.js devtools](https://chromewebstore.google.com/detail/vuejs-devtools/nhdogjmejiglipccpnnnanhbledajbpd)
  - [Turn on Custom Object Formatter in Chrome DevTools](http://bit.ly/object-formatters)
- Firefox:
  - [Vue.js devtools](https://addons.mozilla.org/en-US/firefox/addon/vue-js-devtools/)
  - [Turn on Custom Object Formatter in Firefox DevTools](https://fxdx.dev/firefox-devtools-custom-object-formatters/)

## Type Support for `.vue` Imports in TS

TypeScript cannot handle type information for `.vue` imports by default, so we replace the `tsc` CLI with `vue-tsc` for type checking. In editors, we need [Volar](https://marketplace.visualstudio.com/items?itemName=Vue.volar) to make the TypeScript language service aware of `.vue` types.

## Customize configuration

See [Vite Configuration Reference](https://vite.dev/config/).

## Project Setup

```sh
npm install
```

### Compile and Hot-Reload for Development

```sh
npm run dev
```

### Type-Check, Compile and Minify for Production

```sh
npm run build
```

构建产物使用 `/test/` 作为资源根路径。本地开发地址为
`http://localhost:5173/test/`。

## Design

视觉设计以 `../clinic_admin_frontend` 为基准，包括信息密度、字体、间距、
颜色、控件和响应式布局。复用时不要照搬管理员专用的导航、权限和业务操作。

## 硬件检测与压力测试

Multimeter 自动打开 `#multimeter=<base64url>` 启动链接，页面清除 fragment，
校验协议版本和本机回环地址，再通过 WebSocket 首帧认证。密钥仅保留内存；
刷新页面后需要重新使用启动链接。断线可手动重连，不会自动重新开始压力测试。

连接后每秒采集 CPU、内存、GPU 和温度传感器数据，最多保留最近 120 个点。
CPU 温度优先使用封装传感器，否则取最高核心温度；缺失指标不会填为零。
多张 NVIDIA GPU 可切换监控。NVML 遥测缺失不代表 wgpu 压测不可用，
只有工具不支持 GPU 命令或启动确认不可用后才禁用 GPU 压测。

支持 CPU、GPU 和双烤。GPU 不可用时双烤保留 CPU 测试并提示。
停止压测继续采样；暂停采样不会停止压测。启动等待期间可停止，
通过断开会话取消压测。普通停止会分别尝试 CPU/GPU 停止并保留结果。
命令超时断开会话，让服务端清理压力测试。关闭工具经确认后发送
`app.shutdown`，收到响应才显示已关闭。离开页面会断开 WebSocket。

下载后端接口尚未实现，本轮仅显示下载引导和暂未开放状态。
不访问 GitHub，也不猜测 S3 地址或后端 API；未来需按后端约定携带 UA 接入下载。
压力测试由本机 Multimeter 执行，不在浏览器重复启动 WASM/WebGPU 负载。

验证：

```sh
npm test
npm run type-check
npm run build
```

协议测试使用模拟 WebSocket，不启动实际压力测试；真实设备上的传感器、
驱动、浏览器本机网络权限及 HTTPS 页面连接本机 WebSocket 仍需现场验证。
