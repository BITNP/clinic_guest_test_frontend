# 访客硬件测试实现记录

范围依据：工作区 `codex-guest-test.md` 的界面方案及末尾修订。
仅修改访客前端，保持 `/test/`，使用原生 Multimeter 压测协议。
页面启动时通过同源 `/api` 查询后端下载状态，按真实浏览器 UA 与 Client Hints
选择安装包；点击下载时刷新短期签名链接。不提供 GitHub 下载回退。

决策：认证信息只保留内存并清除 URL fragment；断线后手动重连，
不自动恢复压力测试。默认每秒采集，最多保留 120 点。
NVML 遥测可用性与 wgpu 压测能力分开；GPU 启动明确不支持后禁用。
双烤 GPU 不支持时保留 CPU 并明确提示。停止压测仍继续采样。
超时断开会话以触发服务端压测清理；关闭成功需收到服务端响应。

进度：协议客户端、遥测工具、后端驱动的下载状态和中文响应式界面已完成。

验证证据：`npm test` 的 12 项测试通过；`npm run type-check`、`npm run build`
通过；Caddyfile 校验通过；`git diff --check` 通过。构建后的 index.html 中
脚本、样式与图标路径均位于 `/test/`。下载视图的 Vue SSR 渲染冒烟检查通过。已单独完成自审并修正启动等待期间
的停止控制、页面离开状态和计时边界。

限制：浏览器访问工具不可用，未完成浏览器视觉验收；没有实际启动本机
硬件压力测试。真实传感器、GPU 驱动和浏览器本机网络权限需要现场验证。
主 JS 包约 640 KB，构建有超过 500 KB 的体积提示，构建成功。
下载接口依最后一条修订跳过；没有修改后端或 Multimeter。

## 浏览器 WebGPU 压测模块（未接入）

新增 `src/shaders/gpuBurn.wgsl`、`src/utils/gpuBurn.ts` 和
`src/services/webgpuBurn.ts`，按 Multimeter 的 wgpu 负载移植浏览器端 WebGPU
计算测试，但尚未接入界面、Multimeter 协议或任何页面入口。

- 默认 16 MiB 状态缓冲区、每 Dispatch 256 轮 xorshift/LCG 运算、
  256 个工作项的计算工作组，参数布局与 Multimeter 的同类实现一致。
- 启动时请求高性能适配器并拒绝软件回退适配器；请求设备前后都校验
  缓冲区、存储绑定、Workgroup 和 Dispatch 限制。着色器编译、管线创建、
  提交失败和设备丢失都会返回带错误码的 `GpuBurnError`。
- 先提交两次单 Dispatch 校准，再按约 30 ms 的目标提交时间批量提交，
  每次最多 64 个 Dispatch。`stop()` 或 `AbortSignal` 会在批次边界停止，
  等待当前提交完成后返回耗时、Dispatch 次数和元素轮数。
- 停止、限时结束、取消和失败都会释放状态缓冲区与 `GPUDevice`；
  元素轮数在超过安全整数范围时饱和，避免长时间运行后失去精度。
- 浏览器 WebGPU 不暴露 wgpu 的 backend/device type，因此适配器信息
  只记录名称、厂商、架构、设备标识和回退标记。

验证：`npm test` 共 17 项通过，新增 5 项覆盖工作量参数、提交批处理校准、
适配器与限制校验、元素轮数饱和以及 WGSL 结构；`npm run type-check` 和
`npm run build` 通过。Node 测试无法执行真实 WebGPU，实际适配器选择、
着色器编译和 GPU 负载仍需在支持 WebGPU 的浏览器中现场验证。
