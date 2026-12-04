# TERN

一站式 Windows 本地 AI 平台。完全离线 · 数据不出电脑 · 开源。

> 名字取自 **ternary（三值）**，也是一只海鸟「燕鸥」。标识是三条笔触，同时对应三值权重的
> −1 / 0 / +1 与展开的翅膀。

> 桌面版针对电脑端优化（多后端自动选择、GPU 监控、托盘 + 全局热键速问窗、
> **三值量化模型**），并去掉了悬浮窗/小组件/无障碍 GUI 代理等移动端专属部分。

## 界面（Tern Glass）

三栏布局：**68px 图标导航栏 + 300px 会话面板 + 对话主区**，侧栏可收起（收起后仅留图标栏 + 全宽对话）。

四套主题（设置 → 通用 → 主题，可跟随系统）：

| 主题 | 说明 |
|---|---|
| 玻璃 · 深色 | 液态玻璃 + 环境光晕（默认） |
| 玻璃 · 浅色 | 同结构的浅色玻璃 |
| 简约 · 黑 | 纯黑底、细描边、无模糊无投影 |
| 简约 · 白 | 纯白底、细描边、无模糊无投影 |

标识方案：[design/out/logo.png](design/out/logo.png)

设计系统（令牌/组件/页面稿）：`design/out/overview1.png`、`design/out/overview2.png`；
三个方向的原稿在 `design/out/A.png`（Tern Glass）、`B.png`（Studio）、`C.png`（Daylight）。

- 线性图标集统一替代 emoji（1.75 线宽）
- 智能体步骤改为可展开胶囊，不再逐个占满纵向空间
- **模型 / 知识库 / 生图 / 翻译为侧栏独立页面**（不再用弹窗），对话页保留三栏布局
- 模型页三栏标签：已安装 / 模型下载 / 推理引擎；模型市场支持热门、最新、搜索和来源切换
- 引擎、显存、温度收进会话面板底部的模型卡
- 输入区集中所有开关：模型选择、智能体、思考、角色卡

界面自检：

```bash
npx electron . --screenshot=shots/x.png                  # 截图
npx electron . --shot-hash=#models --screenshot=...      # 直接打开模型页后截图
npx electron . --shot-scroll=top --screenshot=...        # 指定消息区滚动位置
npx electron . --seed-demo                                # 生成示例会话（UI 回归）
```

## 已实现

### 推理
- **llama.cpp 官方构建 + PrismML 三值分支**子进程 + OpenAI 兼容 API
- **引擎下载与升级**（模型 → 推理引擎）：官方 llama.cpp 与 PrismML 双分支、CUDA/Vulkan/CPU 资产、
  版本列表、安装进度、断点续传、GitHub 镜像；另提供 ModelScope 的 b12271 CUDA/CPU 与
  b12000 Vulkan 快速镜像
- **按模型格式自动选引擎**：`PTQ1_0/PQ2_0` 自动使用 PrismML；`Q2_0` 要求 b11556+；
  TQ1_0/TQ2_0 与普通 GGUF 使用官方主线
- **后端自动选择**：nvidia-smi 探测 → CUDA（12.4 资产 + 复用本机 cublas/cudart）→ Vulkan → CPU
- **GGUF 头部扫描**：架构 / 张量类型 / MoE / MTP / 视觉投影器 /
  **三值识别（TQ1_0=34, TQ2_0=35, Q2_0=42, PQ2_0=142, PTQ1_0=143）**
- **三值量化支持**：TQ1_0/TQ2_0 模型默认整卡 offload 到 GPU（有 CUDA/Vulkan 时），
  后端缺内核时 llama.cpp 会把对应层留在 CPU，不会加载失败
  —— 已用 `Llama3-8B-1.58-100B-tokens-TQ1_0`（5 分片，2.2 GB）实测：
  CUDA 回显 `offloaded 33/33 layers to GPU`，13.6 tok/s（CPU 14.2 tok/s，TQ 的瓶颈在反量化）
- **GPU 层数可调**（设置 → 推理 → GPU 层数，0=CPU，99=全部），用于 8 GB 显存运行大模型
- **微软官方 BitNet（i2_s）**：检测到 bitnet 架构时给出明确指引（需 bitnet.cpp，见 M4）
- **Ternary Bonsai 2.5 27B**：`Q2_0` 用官方 b11556+（推荐 b12271 镜像）；`PTQ1_0/PQ2_0`
  用 PrismML 分支。已实测读取官方 GGUF 头：Q2_0=类型 42、PTQ1_0=类型 143，并自动选择正确引擎

### 模型挂载（mmproj / LoRA）
- **视觉投影器（mmproj）**：模型详情里选「自动（同名 mmproj）」或手动指定；加载时传 `--mmproj`，
  无投影器时显式 `--no-mmproj`。自动匹配只认同名文件，找不到宁可不挂（错挂不同架构的投影器会直接加载失败）
- **附图对话**：输入框回形针选择本地图片 → 缩略图预览 → 以 OpenAI `image_url`（data URL）发送；
  消息气泡内展示原图；未挂投影器时给出明确提示
- **LoRA 适配器**：自动扫描模型目录中元数据确认的 LoRA GGUF（`general.type=adapter`），
  可多选挂载并逐个调权重；加载时 `--lora a.gguf,b.gguf`，就绪后 `POST /lora-adapters` 下发 scale
  （**不用 `--lora-scaled`**：它按第一个冒号切 `FNAME:SCALE`，Windows 盘符 `C:` 会被误判）
- 已实测：`SmolVLM-256M + mmproj` 读红色圆环图答 "Red"；`SmolLM2-135M` 挂 4.9 MB LoRA 权重 1.0 加载并生成

### MCP 工具服务
- 设置 → MCP 工具：添加/编辑/删除服务，展示连接状态与工具清单
- 传输：**stdio**（本地进程，如 `npx -y @modelcontextprotocol/server-filesystem D:/docs`）与
  **Streamable HTTP**（POST JSON-RPC，`mcp-session-id` 会话，SSE `data:` 解析）
- 协议：`initialize → notifications/initialized → tools/list（游标分页）→ tools/call`
- 已连接服务的工具以 `mcp_<服务名>_<工具名>` 暴露给智能体，模型可自主调用；返回文本回填到工具循环
- 应用启动自动连接「启用」的服务；退出时结束整棵子进程树（Windows `taskkill /T`），避免 node 孤儿进程
- 已实测：filesystem 服务 16 个工具；智能体自主调用 `mcp_filesystem_read_text_file` 读到文件内容

### 对话
- 流式输出（SSE）、思考过程折叠（reasoning_content + `<think>` 双解析）
- Markdown + GFM + 代码高亮
- 消息多版本：重新生成保留旧答案；用户消息可编辑重发
- 会话持久化：一对话一 JSON + 索引 + 原子写入 + 回收站（30 天）
- 会话列表：置顶 / 重命名 / 删除 / 全文搜索 / 自动标题

### 虚拟上下文
- 发送前按 `contextLength - maxTokens` 做预算：稳定 system（角色静态人设 + 滚动摘要）→ 最近原文 → 动态尾部（世界书 / 知识库 / 旧消息检索）
- 旧消息按关键词检索注入，默认 3 条；另做**提取式事实账本**（要求/数字/路径/配置，不调用模型），消息脚注显示 `要点 N`
- **自动滚动摘要**（≥8K 上下文、较早消息达到阈值时触发）：增量压缩到 `<会话>.context.json`，覆盖的消息不再逐字发送；4K 上下文不触发，避免额外推理
- 旧图片只保留最近 1 条的原图，其余替换为文字占位
- 超长消息和智能体工具循环有硬裁剪：system 与当前问题永不丢失，超限先丢旧步骤/旧图片
- 设置 → 推理可开关虚拟上下文、自动摘要、检索条数、保留图片数；可切换 KV 缓存精度（f16/q8_0，默认 f16）
- 建议 4K 上下文配 512–1024 输出；智能体模式最多占 40%，普通对话最多占 50%，避免输出预留挤掉输入

### 模型下载与引擎
- 模型下载：热门 / 最新 / 搜索；来源可选 **自动 / 魔搭 / HuggingFace 官方 / hf-mirror.com 镜像**
- 自动模式并发查询 hf-mirror 与 ModelScope，单源失败不影响另一源；10 分钟缓存
- 详情按量化分组，自动合并 split 分片、单独列出 mmproj，直接显示文件大小与已安装状态
- 下载多分片时逐个续传，支持大小/哈希校验和文件名越界防护
- 推理引擎：官方与 PrismML 双分支版本列表、安装/升级、进度、取消、运行中禁用安装
- 兼容提示：`PTQ1_0/PQ2_0` → PrismML；`Q2_0` → 官方 b11556+

### 智能体工具与设置
- 设置 → 推理：可启用/停用每个内置工具，并自定义工具说明（生效于系统提示与调用校验）
- 默认关闭的高风险工具（执行/生图/剪贴板）带「需手动启用」标记，勾选后写入 `agentEnabledTools`
- 「运行命令免确认」可关闭逐条弹窗（`agentShellAutoApprove`，默认关闭）
- 设置 → 局域网 API：显示实时 Base URL（OpenAI `/v1` 与 Ollama）、运行状态和复制按钮

### 桌面增强
- 系统托盘（显示/隐藏/速问/退出）
- 全局热键 **Ctrl+Shift+Space** 速问窗（任意应用中唤起，一键复制答案）
- GPU 实时监控（显存 / 利用率 / 温度，3 秒轮询）
- 模型管理：导入、删除、打开目录；下载已迁移到模型市场
- 空闲自动卸载（默认 10 分钟）
- **全局下载状态条**：模型下载与引擎安装在任意页面右下角可见，显示文件名、已下载/总量、百分比、速度、剩余时间与取消按钮（完成态保留 1.5 s）
- **输入框上下文用量环**：输入框右下角圆环按「已用 / 物理上下文」着色（绿→黄→红），悬停看已用与上限明细；整个上下文窗口都可用于输入，不再为生成预留 token
- **输入框「联网」开关**：普通对话也能让模型按需搜索网页（只暴露 web_search / web_fetch，不必打开完整智能体）
- **设置弹窗固定尺寸**（860×705）：切换分类不再跳动，右侧内容独立滚动
- 局域网 API 与虚拟上下文改为**拨动开关**，并可一键「启动/停止服务」立即生效
- **应用图标改为透明圆角**（原图标 PNG 无 alpha、四角纯黑，Windows 会渲染成黑边）：`npx electron scripts/make-icon.cjs 1024` 重新生成 `build/icon.png`，electron-builder 自动派生 7 个尺寸的 RGBA .ico

### 智能体（工具调用）
- 循环：模型 → 解析调用 → 执行 → `<tool_response>` 回填 → 继续（最多 8 步）
- **文件**：`read_file` / `write_file` / `edit_file`（精确替换，唯一匹配才改）/ `delete_file` /
  `move_file` / `list_dir` / `search_local`
- **信息**：`calculator` / `time` / `system_info`（OS/CPU/内存/GPU/当前模型）/ `recall`（跨会话回忆历史）
- **知识**：`kb_search`（本地知识库语义+关键词混合检索）
- **联网**：`web_search`（必应 RSS → DuckDuckGo）/ `web_fetch` / `http_request`（GET/POST/PUT/PATCH/DELETE，GET 跟随重定向，每跳重做 SSRF 校验）
- **记忆与计划**：`memory`（USER.md/MEMORY.md）/ `plan`（多步任务计划，写入系统提示，滚动摘要后仍保留）
- **高风险（默认关闭，需在设置里手动启用）**：`run_command`（工作区 shell，30 s 超时，逐条弹窗确认）/
  `generate_image`（本地 SD 出图，结果在步骤卡片里内联缩略图）/ `clipboard`
- 工作区沙箱（`data/workspace`）+ 写/删/移动前快照（文本≤2 MB、二进制备份≤20 MB），界面「↶」一键撤销
- 联网工具带 SSRF 防护（拒绝回环/内网地址）；HTTP 响应与页面均限制 512 KB、文本输出截断
- 设置里可启用/停用工具、编辑工具提示；被停用的工具不会被模型调用
- 已实测（不经过模型，`--selftest-tools`）：读写/编辑/移动/删除/撤销/计划/回忆/时间/系统信息/HTTP/命令全部通过；
  已实测（真实 Qwen3.5-9B，`--selftest-agent`）：`123*456` → `calculator` → 56088；写文件 → `edit_file` 精确替换成功

### 本地生图
- stable-diffusion.cpp `sd-cli.exe` 子进程，Vulkan 后端
- 模型：GGUF / safetensors / ckpt（含子目录），支持完整模型与 Flux / Qwen-Image 等分离模型（高级组件里指定 VAE / CLIP / T5 / LLM）
- **生成前自检**：读 GGUF / safetensors 头识别家族与内置组件；缺 VAE / 文本编码器、VAE 通道数或文本维度不匹配、参考图需要视觉权重 / 编辑版模型、LoRA 底模不符、显存不足等都会在模型下方直接提示，缺必需组件时禁止生成
- **组件下拉 + 自动匹配**：从模型目录里识别 VAE / CLIP-L / CLIP-G / T5-XXL / LLM 编码器（带通道数、维度标注），一键按模型挑配套组件；只有扩散权重的文件会自动用 `--diffusion-model` 加载
- **设置随选随存**：模型、组件、LoRA、尺寸、步数、CFG 等写入 `settings.json` 的 `imageGen`，组件按模型分别记忆，下次打开自动恢复
- 散落在模型目录的 LoRA 会被识别，可一键复制到 `models/loras`
- 参考图：图生图重绘（`-i` + 强度）或 Flux Kontext / Qwen-Image 编辑（`-r`）
- LoRA：导入到 `models/loras`，可多选并逐个调强度（prompt 标签 `<lora:name:scale>`）
- 生图前可勾选「卸载文本模型」（默认开启，生完自动重载），避免聊天模型占满显存
- 提示词/反向词/尺寸（选择时显示比例预览）/步数/CFG/种子，`--preview tae` 实时预览
- 输出存 `data/images`，带参数 sidecar，历史缩略图
- 已实测：SD1.5 512×512 / 8 步约 3.5 s（Vulkan）；Qwen-Image 2.1 识别为 32 块 / hidden 4096 / 文本维度 4096 / **64 通道 VAE**，需配 Qwen3-VL 文本编码器（`--llm`）

### 离线翻译
- 用当前加载的本地模型翻译（零额外下载，文字不出本机）
- 9 种目标语言，流式输出，可一键复制或「用作原文」
- 已实测：英文 → 中文正确

### BitNet 按需构建向导
- 设置 → BitNet 引擎：逐项检测 CMake / **Clang ≥ 18** / Git / Python
- 一键克隆 bitnet.cpp → 装依赖 → `setup_env.py` 构建 → 记录生成的 llama-server
- 构建产物自动用于加载 bitnet 架构（i2_s）模型
- 本机实测：检测正确（当前缺 Clang，向导给出修复指引）

### 局域网 API
- `GET /health`、`GET /v1/models`、`POST /v1/chat/completions`（SSE）
- Ollama 兼容：`GET /api/tags`、`POST /api/chat`（NDJSON 流式 + 非流式）
- 默认仅 127.0.0.1；允许局域网时必须设置 API Key
- 设置页显示实际监听的 Base URL（OpenAI `/v1`、Ollama 根地址）并可一键复制

### 多语言
- 简体中文 / 繁體中文 / English / 日本語 / Deutsch / Español / हिन्दी
- 界面文案覆盖 7 种语言（`scripts/extract-i18n.mjs` 从安卓版资源提取 2518 条 ×7 语言），
  桌面版自有文案在 `src/renderer/src/locales/desktop.json`
- 切换入口：`设置 → 通用 → 界面语言`（含简体中文 / English）。选择后界面立即切换，
  点击「保存」写入 `settings.json` 永久生效；点击「取消」恢复原语言

## 安装包

已构建：`dist/TERN-0.1.0-setup.exe`（约 90 MB，NSIS，可选安装目录，创建桌面/开始菜单快捷方式）。
免安装可直接运行 `dist/win-unpacked/TERN.exe`。

### 便携数据目录

应用自身文件集中在 `TERN.exe` 同级的 `data/`：设置、会话、角色、知识库、生图、工作区、
引擎、日志、临时文件与浏览器缓存。

模型默认放在 `data/models`，也可以在「设置 → 通用 → 存储 → 模型目录」选择任意磁盘。
切换模型目录只切换读取位置，不会自动移动现有模型。安装目录需要可写；如果安装到
受保护目录，请改用默认的当前用户安装位置。应用更新会保留 `data/`：安装器在覆盖升级前
先把 `data/` 移到安装目录旁的 `TERN-data-preserve`，安装完成后自动恢复（已在独立安装上
实测）；卸载时可选择保留，数据会移到安装目录旁的 `TERN-data` 文件夹。仍建议在升级前
对重要数据做额外备份。

## 快速开始

```bash
npm install       # 国内建议: ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install --registry=https://registry.npmmirror.com
npm run dev
```

首次使用：左栏「模型」→「推理引擎」安装引擎 →「模型下载」搜索或选择模型 →「已安装」里加载 → 开始对话。

### 自检与工具

```bash
# 主进程链路（可组合：--selftest-chat / kb / agent / translate / img / tools / bitnet /
#             vision / lora / mcp / mcp-agent / web）
npx electron . --selftest [--selftest-chat] [模型]
npx electron . --selftest --selftest-kb        # 知识库：导入→索引→检索
npx electron . --selftest --selftest-agent     # 智能体：模型→工具→回答
npx electron . --selftest --selftest-tools     # 工具直测（不依赖模型）
npx electron . --selftest --selftest-translate # 翻译
npx electron . --selftest --selftest-img       # 生图（256×256 快测）
npx electron . --selftest --selftest-img-info  # 生图模型/组件识别与自检（不生成图片）
npx electron . --selftest --selftest-web       # 普通对话 + 联网搜索（web_search）
npx electron . --selftest --selftest-bitnet    # BitNet 工具链检测
npx electron . --selftest-context              # 虚拟上下文纯内存自检（不加载模型）
npx electron . --selftest --selftest-summary   # 滚动摘要（≥8K，会调用一次当前模型）
npx electron . --screenshot=shots/x.png        # UI 截图自检
npx electron . --load=<模型文件名>              # 启动即加载模型（可配 apiEnabled 当服务器用）

node scripts/fetch-engine.ts engine [cuda|vulkan|cpu]  # 命令行装引擎
node scripts/fetch-engine.ts model [url]              # 命令行下模型（含 SHA-256 校验）
node scripts/extract-i18n.mjs <安卓仓库根>              # 重新从安卓版提取文案
```

## 目录

```
src/main/services/   引擎安装/进程管理/下载/会话/对话/GGUF 扫描/局域网 API/GPU 监控
src/preload/         contextBridge 类型化 IPC
src/renderer/src/    React 界面（Sidebar / ChatView / ConvList / MessageItem / QuickAsk / Settings）
src/shared/types.ts  三端共享类型
scripts/             引擎与模型 CLI、i18n 提取
```

## 关键工程结论（踩坑记录）

- **写缓冲 16 KB → 4 MB**：Windows 用户目录下杀软逐次扫描会让下载掉到 0.3 MB/s，4 MB 缓冲恢复到 3~5 MB/s
- **HF 镜像比 GitHub 快一个数量级**（实测 4~5 MB/s vs 35 KB/s）；llama.cpp 资产走
  `limnmn/llama.cpp-b9637-Windows-Runtime`（带 sha256 清单），官方 GitHub 作为兜底
- **CUDA 运行时**：官方 CUDA 资产不含 cudart/cuBLAS，可复用 PyTorch/工具链已有的 `cublas64_12.dll` 等
- **bitnet i2_s 张量类型 36** 在主线 llama.cpp 已被移除 → 微软官方 BitNet 必须 bitnet.cpp
- **TQ1_0 × CUDA**：b9637 已能把 TQ 层整体 offload 到 GPU（`offloaded 33/33 layers`），
  三值模型默认走 GPU；TQ 反量化仍是瓶颈，GPU/CPU 速度接近

## 路线图

- **M0–M1** ✅ 引擎链路 / CUDA 实测 / 模型管理 / 完整对话 / 设置 / 7 语言
- **M2** ✅ 知识库 RAG（embeddinggemma + 混合检索）、角色卡（PNG/JSON + 世界书）、
  智能体工具（文件/联网/计算器/记忆 + 撤销）
- **M3** ✅ 局域网 API、托盘/热键/GPU 监控、本地生图（sd.cpp Vulkan）、离线翻译
- **M4** ✅ NSIS 安装包、BitNet 构建向导（本机缺 clang，构建步骤需装 LLVM 后执行）
- **M5** ✅ 全页导航、模型市场（热门/最新/搜索/多源）、引擎下载升级与 PrismML 格式、
  GPU 层数设置、API Base URL、智能体工具编辑
- **待做**：Bergamot WASM 加速翻译、CHARX 角色卡、MCP 工具参数级编辑

## 许可

Apache-2.0。
