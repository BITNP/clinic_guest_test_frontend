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
多张 NVIDIA GPU 可切换监控。NVML 遥测缺失不代表 GPU 压测不可用；
Windows 上还会结合 Multimeter 的 `has_dxcompiler_dll` 与浏览器 WebGPU 能力选择
本机或浏览器 GPU 压测路径。

Windows 安装包优先使用不内置 DXC 的版本。连接后如果 Multimeter 报告
`has_dxcompiler_dll=false`，页面会检测浏览器 WebGPU：支持时，GPU 测试和双烤的
GPU 部分自动使用浏览器 WebGPU；不支持时保留本机 GPU 测试，并显示
`dxcompiler.dll` 下载按钮。用户需把 DLL 放到 Multimeter 可执行文件同目录，
重新运行工具后才会报告 DLL 已存在。页面另有独立的“WebGPU 压力测试”按钮，
可在可用时显式运行浏览器 GPU 压测。Linux 不使用该 DLL 判断，仍默认使用
本机 Multimeter GPU 压测。

支持 CPU、本机 GPU、浏览器 WebGPU 和双烤。GPU 不可用时双烤保留 CPU 测试并提示。
停止压测继续采样；暂停采样不会停止压测。启动等待期间可停止，
通过断开会话取消压测。普通停止会分别尝试 CPU/GPU/WebGPU 停止并保留结果；
断开连接或离开页面也会停止浏览器 WebGPU 压测。
命令超时断开会话，让服务端清理压力测试。关闭工具经确认后发送
`app.shutdown`，收到响应才显示已关闭。离开页面会断开 WebSocket。

页面启动时请求同源 `/api/downloads/stress-test-helper/download`，由诊所后端根据
浏览器真实 UA 与 Client Hints 选择 Windows 或 Linux 安装包。Windows 优先返回
`-no-static-dxc` 版本，资源缺失时回退到内置 DXC 的版本。后端返回签名链接时
启用下载按钮；平台不匹配时显示不支持，5xx、超时或网络失败时显示暂不可用并允许
重试。点击下载会重新请求一次接口，避免使用已经过期的短期签名链接。
`dxcompiler.dll` 通过同源
`/api/downloads/stress-test-helper/dxcompiler` 获取签名链接。
容器部署通过 `BACKEND_UPSTREAM` 转发 `/api/*`，不访问 GitHub，也不在浏览器中
硬编码 S3 地址。
CPU 与默认的本机 GPU 压测由 Multimeter 执行；Windows 缺少 DXC 且浏览器支持
WebGPU 时，GPU 部分改由浏览器 WebGPU 执行，不再启动本机 GPU 压测。

验证：

```sh
npm test
npm run type-check
npm run build
```

协议测试使用模拟 WebSocket，不启动实际压力测试；真实设备上的传感器、
驱动、浏览器本机网络权限及 HTTPS 页面连接本机 WebSocket 仍需现场验证。

## 自动构建与镜像发布

与 admin frontend 相同，GitHub Actions 在推送主分支（本仓库为 `main`）、
推送 `v*` 标签或手动触发时，构建并发布 GHCR 容器镜像。
镜像名称为 `ghcr.io/bitnp/clinic_guest_test_frontend`；主分支生成 `latest`，
同时提供短 SHA 标签，版本标签生成完整版本及主次版本标签。
工作流使用仓库的 `GITHUB_TOKEN`，需要允许 Actions 写入 Packages。

镜像构建使用 `package-lock.json` 执行 `npm ci`，运行协议测试、类型检查和
生产构建，再将静态文件放入 Caddy 镜像。构建命令：

```sh
docker build -t clinic-guest-test:local .
docker run --rm -p 8080:80 \
  --add-host=host.docker.internal:host-gateway \
  -e BACKEND_UPSTREAM=http://host.docker.internal:8080 \
  clinic-guest-test:local
```

打开 `http://localhost:8080/test/`；`/` 和 `/test` 会重定向到 `/test/`，
该路径下的前端路由回退到入口文件。发布镜像不会自动部署到生产服务器。
浏览器图标复用 admin frontend 的 `public/logo.png`，构建后位于 `/test/logo.png`。
