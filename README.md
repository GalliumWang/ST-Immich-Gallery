# Immich 图库 · ST Immich Gallery

一个面向 SillyTavern / TauriTavern 的第三方图库插件，配合自建的 Immich 强化搜索后端（默认端口 `2284`），在角色扮演（RP）每一轮对话时自动从个人 Immich 媒体库中筛选并展示匹配的图片、视频与实况照片（Live Photo）。

## 通过 GitHub URL 安装

1. 在 SillyTavern / TauriTavern 中打开 **扩展 → 安装扩展**。
2. 粘贴本仓库地址：

   ```text
   https://github.com/GalliumWang/ST-Immich-Gallery
   ```

3. 安装完成后刷新页面，确保 **「Immich 图库 · RP Gallery」** 已启用。
4. 从聊天输入框左下角的扩展菜单（魔棒菜单）点击 **Immich 图库**，或在扩展设置页点击 **打开图库筛选与设置面板**。
5. 在插件面板中填写你的 Immich 强化搜索后端地址（例如局域网或 Tailscale 地址 `http://<host>:2284`），点击 **测试连接** 验证联通状态。

本扩展使用原生 ES Module，无需构建步骤，零运行时外部依赖。

## 核心功能

### 1. 完整筛选工作台
- **三种检索模式**：元数据条件筛选（`metadata`）、AI 语义搜索（`smart`，适配 Immich SigLIP2 / CLIP）、随机抽图（`random`）。
- **多条件组合**：支持三态标签/相册/人物筛选（包含任意 / 同时包含 / 排除）、多条 `OR` 分支组合、媒体类型、收藏状态、评分、描述/文件名/路径/OCR、日期与体积过滤。
- **实时预览与一键钉图**：支持在工作台内直接测试检索结果并预览，支持将某张素材固定为本轮/全局钉图。
- **后端预设导入与配置方案管理**：可直接导入 `2284` 后端保存的筛选预设，也支持保存/切换多套插件配置方案（Profile）。

### 2. 三种出图策略
- **固定首张（`first`）**：始终取当前筛选结果的第一张（最相关或按排序第一条）。
- **前 N 个中随机（`random_top_n`）**：从筛选结果前 `N` 条中随机抽取，并内置最近历史去重（避免连续重复出图）。
- **固定某张图片（`pinned`）**：始终展示用户手动钉住的指定素材。
- **零结果兜底图**：当本轮检索无匹配结果时，自动展示后端生成的兜底提示图（`/api/rp/fallback.svg`）。

### 3. AI 语义动态关键词提取
- 支持使用**固定搜索词**，或开启**动态提取**以自动根据本轮 RP 回复内容检索画面。
- 动态提取链路：
  1. 先按可配置的排除正则（默认过滤 `<think>`、`<thinking>`、代码块）清洗回复；
  2. 可选正文提取正则截取画面描述段落；
  3. 通过 `2284` 后端统一代理调用本地 Splash（默认 `http://host.docker.internal:8000/v1` · `qwen4-35b-a3b`，支持关闭思考模式 `reasoning_effort: none`）或任意 OpenAI / Ollama 兼容接口提炼简洁的视觉检索词；
  4. 支持与**固定底词（前缀 / 后缀）**拼接，稳定控制人物外观、画风或主集合。

### 4. 双展示模式、单轮手动换图与全媒体支持
- **消息气泡内嵌（默认 `bubble`）**：默认显示在每轮 AI 回复正文**上方（头部）**，也可切换至下方（尾部），可调最大高度，可查看本轮命中的搜索词、一键重抽，或点击工具栏的 **「手动筛选更换图片」** 按钮弹出独立筛选弹窗，从全库或任意筛选结果中点选替换当前楼层的图片。
- **可拖拽悬浮窗（`floating`）**：自由拖拽位置、折叠/展开，不占用聊天楼层空间，同样支持手动弹窗换图。
- **完整媒体兼容**：支持普通静态图（预览图/原图切换）、视频（进入视口自动静音循环播放）、实况照片（`LIVE` 徽章，悬停或点击播放动态视频）。
- **Swipe 行为可配**：切换回复分支（Swipe）时可选择按分支重新抽图（`reroll`）或锁定跟随当前楼层（`keep`）。

## 后端接口依赖

本插件依赖配套的 Immich 强化搜索后端（默认端口 `2284`），主要使用以下接口：
- `GET /api/health`、`GET /api/filters`、`GET /api/presets`、`POST /api/search`
- `GET /api/rp/llm/health`、`POST /api/rp/keywords`、`POST /api/rp/pick`
- `GET /api/rp/fallback.svg`、`GET|POST|DELETE /api/rp/profiles`
- `GET /api/thumb/{asset_id}`、`GET /api/original/{asset_id}`、`GET /api/video/{asset_id}`

## 许可协议

基于 [MIT License](LICENSE) 开源。
