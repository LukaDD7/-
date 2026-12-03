# 知班 · 班主任工作平台

面向班主任的日常工作平台，提供适配电脑与手机的网页工作台，以及独立的原生微信小程序客户端。原“时序”个人日程保留在 `/planner`，两者使用独立数据。

## 功能

- **每日待办**：手动录入、通知文字、图片或 PDF 周程生成可编辑草稿；按时间或轻重缓急排序，支持完成、改期、取消和独立提醒开关。AI 结果必须经老师确认才入库。
- **周程与学期安排**：周历、月历、跨天安排、逐项编号；同一事项同步显示于待办与日历。
- **班会记录**：主题、开展时间、主要内容、后续措施与每周主题检查计划。
- **学生关爱**：学生代号、情况记录、带日期和时间的访谈、后续措施和跟进安排。
- **突发事件档案**：发生时间、经过、方法、结果、办结与复查；文件夹拖拽或移动、档案导出与打印。
- **每日关怀**：60条审核内容，同日固定，一轮内按展示历史去重；需持续补充内容库。
- **工作总结**：周、月、学期、自然年统计，可编辑、导出和打印总结草稿。
- **备份与恢复**：独立本机保存、JSON备份、严格恢复校验；网页提供上一步撤销。

## 本机运行

需要 Node.js 22.13 或更高版本。

```sh
npm ci
npm run dev
```

打开终端显示的地址，默认是 `http://127.0.0.1:5173/`。Mac也可双击 `启动知班.command`。首次打开提供明确标记的虚构示例，可清空后使用自己的资料。

网页 Mac 开发服务可用 Apple Vision 在本机识别图片，最大 10 MB，不向第三方上传图片。配置 `BOYU_API_BASE` 和 `BOYU_API_KEY` 后，也可使用 `/api/teacher/parse` 的文字 AI 整理、`/api/teacher/parse-image` 的直接 VLM 图片整理（PNG/JPEG/WebP，最大 4 MB），以及 `/api/teacher/parse-pdf` 的 PDF 周程整理。PDF 最大 8 MB、20 页、提取文字 12000 字：服务端用 PDF.js 提取文字和坐标后调用一次文本模型，原文件不保存；扫描件或缺文字层的页面需转图片走 VLM。多日期表格 PDF 的全部草稿会强制待核，合并单元格日期归属仍须人工对照原文件。文字、图片及 PDF 提取文字会把主动提交的内容和日期基准发送给所配置模型；本机规则不发送通知。

教师草稿接口只包含 `title/date/time/priority/category/remind/notes/needsReview`，不包含数据库 ID 或用户字段。缺失日期保留为空并进入待核状态，老师逐项编辑、勾选并确认后才进入正式日程。`BOYU_TEACHER_MODEL` 和 `BOYU_VLM_MODEL` 分别覆盖文字与图片模型，`BOYU_TEACHER_TIMEOUT_MS`、`BOYU_TEACHER_MAX_TOKENS` 可覆盖超时与输出预算；开发默认值为 `kimi-k3` 和 `kimi-k2.5`。当前没有接入供应商价格，Token 用量不等于实际账单。

## 原生微信小程序

```sh
npm run build:teacher-mini
```

在微信开发者工具中导入生成的 `teacher-miniprogram/`，源码在 `teacher-mini-src/`。默认游客AppID用于工具查看；真机预览与发布需要自己的AppID。

复制 `teacher-mini.config.example.json` 为被Git忽略的 `teacher-mini.config.local.json`，填写公开客户端配置后重新构建。AppSecret、数据库密码和模型密钥只应配置在服务端。

原“时序”小程序源码在 `mini-src/`，使用 `npm run build:mini` 单独构建。

## 当前接入范围

知班教师资料仍采用本机保存，网页和小程序各自独立，可通过 JSON 备份迁移，尚未接入教师资料云端同步。小程序 AI 整理复用微信账号登录、邀请权限和每日额度，仅用于控制推理请求，不会自动上传教师工作、学生或事件资料。云端图片整理另有单进程内单账号并发、每日独立子额度，全服务有数据库每日 AI 总闸；`app/api/` 框架直连 AI 路由只允许本机开发，公开环境返回 404，正式请求必须经过 Node 云端鉴权与额度边界。微信服务号推送、小程序订阅消息后台发送以及正式微信发布，仍需要真实账号、模板、HTTPS 接口与服务端配置。提醒开关仅保存提醒计划。

- [使用说明](docs/知班使用说明.md)
- [微信、OCR与提醒接入](docs/teacher-integrations.md)
- [原生小程序配置说明](teacher-mini-src/README.md)
- [原个人日程小程序说明](mini-src/README.md)
- [服务端部署模板](deploy/README.md)

## 验证

```sh
npm test
npm run test:teacher
npm run test:cloud
npm run typecheck
npm run build:local
npm run typecheck:teacher-mini
npm run build:teacher-mini
```

微信模拟测试与TypeScript构建不能替代微信开发者工具编译和真机验收。

## 项目结构

| 路径 | 内容 |
| --- | --- |
| `components/teacher-workspace.tsx` | 网页工作台与业务交互 |
| `lib/teacher.ts` | 共享模型、日期、文本识别、统计和关怀语 |
| `lib/teacher-workflows.ts` | 日程与档案联动、完成历史保护 |
| `lib/teacher-browser.ts` | 提醒计划、浏览器备份、OCR、直接 VLM 与 PDF 调用 |
| `lib/teacher-pdf.ts` | PDF 大小/页数限制、文字层与表格坐标提取 |
| `lib/teacher-llm-service.ts` | 教师文字/图片/PDF 草稿契约、模型适配与结果校验 |
| `teacher-mini-src/` | 原生知班小程序 |
| `build/teacher-ocr-plugin.ts` | 本机开发服务图片OCR接口 |
| `scripts/teacher-ocr.swift` | Apple Vision识别实现 |
| `server/` | 账号、数据库、同步、微信登录及教师 AI 云端接口 |
| `tests/` | 核心、提醒、档案联动及客户端模拟测试 |

依赖、构建产物、个人备份、日志、真实客户端配置与凭证均不提交到仓库。本仓库中的服务端模板不代表知班已完成云端接入。
