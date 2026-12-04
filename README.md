<div align="center">

<img src="build/icon.png" alt="TERN Logo" width="112" />

# TERN Desktop

**一站式 Windows 本地 AI 平台 · 完全离线 · 数据不出电脑 · 开源**

[![Release](https://img.shields.io/github/v/release/buxix5/tern-desktop?include_prereleases&style=flat-square)](https://github.com/buxix5/tern-desktop/releases)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-0078D6?style=flat-square)](#下载与安装)
[![Electron](https://img.shields.io/badge/Electron-33-47848F?style=flat-square)](https://www.electronjs.org/)

</div>

> **TERN** 取自 **ternary（三值）**，也是一只海鸟「燕鸥」。标识由三条笔触构成，同时象征三值权重的 `−1 / 0 / +1` 与展开的翅膀。
>
> 桌面版专为 Windows PC 打造，提供多后端自动选择、GPU 实时监控、系统托盘 + 全局热键速问窗、**三值量化模型（TQ1_0 / TQ2_0 / PTQ1_0 / PQ2_0）**、本地生图、知识库 RAG 与 MCP 工具生态。

---

## 项目特点

- **完全图形化**：模型搜索与下载、推理引擎安装/升级、本地生图、知识库、智能体与 MCP 全部在界面内完成，日常使用无需命令行。
- **三值量化原生支持**：自动识别 `TQ1_0` / `TQ2_0` / `Q2_0` / `PQ2_0` / `PTQ1_0` 张量类型，官方 `llama.cpp` 与 PrismML 双引擎自动路由。
- **支持 Ternary Bonsai 2.5 27B**：`PTQ1_0` 量化在 8 GB 显存的笔记本上即可流畅对话（实测数据见下节）。
- **长上下文 + 虚拟上下文**：按物理窗口精确预算，滚动摘要 + 事实账本 + 历史检索自动兜底，长对话不爆窗；输入框实时显示上下文用量环。
- **一站式本地 AI**：RAG 知识库、角色卡与世界书、本地生图（SD / Flux / Qwen-Image）、离线翻译、局域网 OpenAI / Ollama 兼容 API、MCP 工具生态。
- **完全离线**：所有推理与数据都留在本机，数据不出电脑。

## 实测：Bonsai 2.5 27B 上下文上限（8 GB 显卡）

Bonsai 2.5 原生支持 262K 上下文。我们在 8 GB 显存笔记本上实测了不同 KV 缓存精度下的「满速上限」：

| KV 缓存精度 | 满速上限 | prefill / 生成 | 超出后表现 |
|---|---|---|---|
| `f16` | **16K** | 614 / 27 tok/s | 24K 起 KV 溢出，prefill 降至 ~40 tok/s |
| `q8_0` | **32K** | 555 / 28 tok/s | 40K 仍可用（483 tok/s），48K 起塌方 |
| `q4_0` | **64K** | 460 / 26 tok/s | 96K 起塌方 |
| CPU-only | 256K（原生上限） | ~127 / ~2 tok/s | 可运行，仅适合离线批处理 |

- 测试环境：RTX 4060 Laptop 8 GB · Ryzen 7 7745HX · 15.3 GB RAM · PrismML b12232 CUDA · `Ternary-Bonsai-2.5-27B-Uncensored-PTQ1_0`（5.99 GB）。
- 正确性验证（needle-in-a-haystack，10% / 90% 深度、90% 窗口填充）：**所有可加载配置（含 128K GPU 溢出与 256K CPU）均正确召回**——瓶颈是显存容量，而不是模型能力。
- 超过满速上限后 llama.cpp 仍可继续运行（KV / 部分计算转移到共享内存），但 prefill 下降 10–15 倍、生成降至 5–10 tok/s。
- **推荐**：8 GB 显卡使用 **32K + q8_0** 满速运行；需要 64K 时切换 **q4_0**。更长会话交给内置虚拟上下文处理。

---

## 下载与安装

前往 [**Releases 页面**](https://github.com/buxix5/tern-desktop/releases/latest) 下载最新 Windows 安装包：

- **安装版**：`TERN-0.1.0-setup.exe`（NSIS 安装程序，约 86 MB，支持自定义安装路径与桌面/开始菜单快捷方式）
- **系统要求**：Windows 10 / 11 (x64)；支持 NVIDIA CUDA（自动复用或按需下载运行时）、Vulkan GPU 或纯 CPU 运行

### 首次使用
1. 打开左栏 **模型 → 推理引擎**，一键安装推理引擎（支持官方 `llama.cpp` 与 `PrismML` 分支，内置镜像加速与断点续传）。
2. 切换到 **模型下载**，搜索或挑选模型（支持 HuggingFace / hf-mirror / 魔搭社区），或直接导入本地 `.gguf` 文件。
3. 在 **已安装** 列表中点击加载模型，即可开始对话。

### 便携数据目录
应用所有运行数据默认集中在 `TERN.exe` 同级的 `data/` 目录（设置、会话、角色、知识库、生图输出、工作区、引擎与日志）。
- 可在 **设置 → 通用 → 存储 → 模型目录** 指定任意磁盘存放大模型文件。
- 覆盖升级时安装器会自动保留 `data/`；卸载时也可选择保留用户数据。

---

## 界面预览

| 对话 · 深色 | 对话 · 浅色 |
|---|---|
| ![对话 · 深色](docs/screenshots/chat-dark.png) | ![对话 · 浅色](docs/screenshots/chat-light.png) |

| 推理引擎 | 本地生图 |
|---|---|
| ![推理引擎](docs/screenshots/engines.png) | ![本地生图](docs/screenshots/image-gen.png) |

<p align="center">
  <img src="docs/screenshots/settings-inference.png" alt="设置 · 推理与虚拟上下文" width="1000" />
</p>

> 界面截图来自 v0.1.0（Windows 11 · 深色 / 浅色主题）。

---

## 界面与主题（Tern Glass）

采用 **68px 图标导航栏 + 300px 会话面板 + 对话主区** 三栏布局，侧栏可收起进入全宽专注模式；**模型 / 知识库 / 生图 / 翻译** 拥有独立侧栏页面。

内置四套主题（**设置 → 通用 → 主题**，支持跟随系统）：

| 主题 | 风格说明 |
|---|---|
| **玻璃 · 深色** | 液态玻璃 + 环境光晕（默认） |
| **玻璃 · 浅色** | 同结构的浅色玻璃质感 |
| **简约 · 黑** | 纯黑底色、细描边、无模糊无投影 |
| **简约 · 白** | 纯白底色、细描边、无模糊无投影 |

> 设计系统与预览：[overview1.png](design/out/overview1.png) · [overview2.png](design/out/overview2.png) · 标识方案 [logo.png](design/out/logo.png) · 三套概念稿 [A](design/out/A.png) / [B](design/out/B.png) / [C](design/out/C.png)。

---

## 核心功能

### 1. 本地推理与三值量化
- **双分支引擎**：集成官方 `llama.cpp` 与 `PrismML` 三值分支子进程，支持安装使用Bonsai-2.5，提供 OpenAI 兼容接口。
- **自动引擎与后端路由**：
  - 自动探测 `nvidia-smi` → 优先 CUDA → 其次 Vulkan → 兜底 CPU。
  - 完整 GGUF 头部扫描：识别模型架构、MoE、MTP、视觉投影器，以及三值张量类型（`TQ1_0` / `TQ2_0` / `Q2_0` / `PQ2_0` / `PTQ1_0`），自动匹配对应引擎并支持 GPU 层数微调。
- **多模态与微调挂载**：
  - **视觉投影器（mmproj）**：支持同名自动匹配或手动指定，支持在输入框附图对话（自动以 `image_url` 发送并展示原图）。
  - **LoRA 适配器**：自动扫描模型目录中的 `general.type=adapter` GGUF 文件，支持多选挂载并动态调节权重 scale。
- **模型市场与下载**：并发查询 `hf-mirror` 与魔搭社区，自动合并 split 分片、单独列出 `mmproj`，支持断点续传与 SHA-256 / 大小校验。

### 2. 对话体验与虚拟上下文
- **流式输出与思考折叠**：支持 `reasoning_content` 与 `<think>` 标签双解析，内置 Markdown + GFM + 代码高亮。
- **消息多版本**：支持重新生成保留历史版本、编辑用户消息重发、置顶/重命名/全文搜索及 30 天会话回收站。
- **虚拟上下文引擎**：
  - 按物理上下文窗口精确预算：稳定 System（人设 + 滚动摘要）→ 最近原文 → 动态尾部（世界书 / 知识库 / 历史检索）。
  - 提取式事实账本与自动滚动摘要（≥8K 上下文时增量压缩），并在输入框右下角通过**上下文用量环**实时呈现占用比例。
- **输入框快捷联网**：普通对话也可一键开启「联网」开关，按需检索网页并总结。

### 3. 智能体与 MCP 工具生态
- **自主工具循环**：支持多步工具调用与结果回填（含工作区沙箱 `data/workspace` 及写/删/移动前自动快照，支持界面「↶」一键撤销）。
- **内置工具集**：
  - **文件与工作区**：`read_file`、`write_file`、`edit_file`、`delete_file`、`move_file`、`list_dir`、`search_local`
  - **信息与记忆**：`calculator`、`time`、`system_info`、`recall`（跨会话回忆）、`memory`（`USER.md` / `MEMORY.md`）、`plan`（多步任务计划）
  - **知识与联网**：`kb_search`（本地知识库混合检索）、`web_search`、`web_fetch`、`http_request`（内置 SSRF 防护）
  - **高风险工具（默认关闭，需在设置中手动启用）**：`run_command`（工作区 Shell）、`generate_image`（本地生图）、`clipboard`
- **MCP（Model Context Protocol）支持**：
  - 支持 **stdio** 本地进程与 **Streamable HTTP** 两种传输协议。
  - 自动连接已启用服务，将工具以 `mcp_<服务名>_<工具名>` 暴露给智能体，应用退出时自动清理子进程树。

### 4. 本地生图（stable-diffusion.cpp）
- 基于 `sd-cli.exe`（Vulkan 后端），支持 `.gguf` / `.safetensors` / `.ckpt` 完整模型及 Flux / Qwen-Image 等分离架构。
- **生成前自检与自动匹配**：读取模型头部识别家族与内置组件，自动匹配或提示缺失的 VAE / CLIP-L / CLIP-G / T5-XXL / LLM 编码器；支持散落 LoRA 识别与一键导入。
- 支持文生图、图生图重绘（`-i`）、参考图编辑（`-r`）、`--preview tae` 实时预览，以及生图前自动卸载文本模型释放显存。

### 5. 更多桌面与服务特性
- **局域网 API 服务**：内置 OpenAI 兼容接口（`/v1/chat/completions`、`/v1/models`）与 Ollama 兼容接口（`/api/chat`、`/api/tags`），支持开关即时启停与局域网 API Key 鉴权。
- **离线翻译**：调用当前本地模型实现 9 种语言流式互译，数据完全不出本机。
- **BitNet 按需构建向导**：自动检测 CMake / Clang ≥ 18 / Git / Python，引导一键拉取并构建 `bitnet.cpp` 以支持 `i2_s` 模型。
- **桌面效率增强**：系统托盘、全局热键 `Ctrl + Shift + Space` 速问窗、GPU 显存/利用率/温度实时监控、空闲自动卸载（默认 10 分钟）。
- **7 国语言界面**：支持简体中文、繁體中文、English、日本語、Deutsch、Español、हिन्दी。

---

## 开发者指南

### 环境要求
- Node.js 18+
- Windows 10 / 11

### 本地开发与构建

```bash
# 安装依赖（国内网络环境建议配置 Electron 与 npm 镜像）
npm install

# 启动开发模式
npm run dev

# 类型检查
npm run typecheck

# 构建与打包 Windows 安装包
npm run build
npm run dist
```

### 自检与命令行工具

```bash
# 主进程链路自检（可组合：chat / kb / agent / translate / img / tools / bitnet / vision / lora / mcp / web）
npx electron . --selftest --selftest-tools
npx electron . --selftest --selftest-agent
npx electron . --selftest --selftest-kb
npx electron . --selftest --selftest-img-info
npx electron . --selftest-context

# 命令行下载引擎或模型
node scripts/fetch-engine.ts engine [cuda|vulkan|cpu]
node scripts/fetch-engine.ts model [url]
```

---

## 目录结构

```text
├── build/                 # 应用图标与 NSIS 卸载脚本
├── design/                # 设计系统源码与渲染图稿
├── docs/                  # README 界面截图与预览资源
├── locales/               # 多语言翻译资源（7 种语言）
├── scripts/               # 引擎/模型下载 CLI、图标与 i18n 工具脚本
├── src/
│   ├── main/services/     # 引擎管理、下载器、GGUF 扫描、RAG、Agent、MCP、局域网 API、生图
│   ├── preload/           # contextBridge 类型化 IPC
│   ├── renderer/src/      # React 前端界面（Electron + Vite）
│   └── shared/            # 三端共享类型与 SD 家族定义
├── electron-builder.yml   # Windows 打包配置
└── package.json
```

---

## 路线图

- [x] **M0–M1**：推理引擎链路 / CUDA 实测 / 模型管理 / 完整对话 / 多语言设置
- [x] **M2**：知识库 RAG（混合检索）/ 角色卡与世界书 / 智能体工具与撤销
- [x] **M3**：局域网 API / 托盘热键与 GPU 监控 / 本地生图（sd.cpp Vulkan）/ 离线翻译
- [x] **M4**：NSIS 安装包 / BitNet 构建向导
- [x] **M5**：独立全页导航 / 多源模型市场 / 引擎升级与 PrismML 支持 / 工具编辑
- [ ] **规划中**：Bergamot WASM 加速翻译 / CHARX 角色卡 / MCP 工具参数级编辑

---

## 已知限制

- **显存**：在 8 GB 显存的笔记本上，Bonsai 2.5 27B 的满速上下文为 f16 16K / q8_0 32K / q4_0 64K（详见开头实测表）；超出后会自动溢出到共享内存继续运行，但速度明显下降。
- **三值模型兼容性**：`TQ1_0` / `TQ2_0` / `PTQ1_0` / `PQ2_0` 需要匹配的 llama.cpp / PrismML 构建；部分社区转换模型可能缺少张量而无法加载。
- **模型权重**：安装包不附带模型，请在模型页下载或导入本地 `.gguf`；各模型权重遵循其自身许可证。
- **生图与翻译**：速度取决于 CPU / GPU 后端，首次加载模型通常需要数十秒。

---

## 反馈与贡献

- 遇到问题或有功能建议，欢迎提交 [Issue](https://github.com/buxix5/tern-desktop/issues)。
- 提交 Pull Request 前建议先开 Issue 讨论，保持改动聚焦、便于审查。

> 如果 TERN 对你有帮助，欢迎点一个 ⭐ Star。

---

## 开源许可

本项目以 [Apache-2.0](LICENSE) 协议开源。安装包不包含模型权重；llama.cpp、stable-diffusion.cpp、PrismML 等第三方组件与各模型权重分别遵循其自身许可证。
