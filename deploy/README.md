# 服务端部署模板

本目录提供 Node.js / PostgreSQL 部署模板，包含原“时序”个人日程同步，以及知班文字/图片/PDF AI 草稿接口。知班教师资料仍采用独立本机保存；这些模板尚未提供知班教师资料云端同步和定时微信通知服务。

## 配置

需要 Node.js 22.13 或更新版本、PostgreSQL、受信任的 HTTPS 入口。公开部署前设置自己的域名、数据库与访问规则。

服务端环境变量包括：

- `PGHOST`、`PGPORT`、`PGDATABASE`、`PGUSER`、`PGPASSWORD`。
- `APP_ORIGIN`：真实HTTPS域名；本机回环测试允许HTTP。
- `HOST`、`PORT`：服务监听地址，建议在反向代理后使用回环地址。
- 模型配置：`BOYU_API_BASE`、`BOYU_API_KEY`；`BOYU_MODEL` 用于原个人日程，`BOYU_TEACHER_MODEL` 和 `BOYU_VLM_MODEL` 分别覆盖教师文字和图片模型；可选 `BOYU_TEACHER_TIMEOUT_MS`、`BOYU_TEACHER_MAX_TOKENS` 控制超时与输出预算。未配置时教师默认分别为 `BOYU_MODEL`/`kimi-k3`、`kimi-k2.5`。
- 教师 AI 接口：`POST /api/teacher/parse`（文字，最多 12000 字）、`POST /api/teacher/parse-image`（PNG/JPEG/WebP，原图约 4 MB 上限）和 `POST /api/teacher/parse-pdf`（原文件 8 MB、20 页、提取文字 12000 字上限）。三者需登录及有效权益，共享每分钟限流、账户每日总额度和用量记录。PDF 使用 PDF.js 在服务端提取文字后只调用一次文本模型，原文件不保存；扫描件或缺文字层的页面需转图片使用 VLM。多日期表格会强制全部草稿待核，合并单元格日期归属仍须人工核对。图片和 PDF 客户端超时约 100 秒，反向代理也应允许相应的请求体与响应时间。
- 防滥用限制：`AI_VLM_DAILY_LIMIT` 控制每个账号每日图片整理次数，默认 5；`AI_GLOBAL_DAILY_LIMIT` 控制全服务每日 AI 请求总闸，默认 200。两者均按北京时间计日，设为 0 可分别停用图片整理或全部 AI 请求。图片整理另有单进程内单账号单并发限制，当前部署模板为单 Node 进程。账户、图片和服务级计数在数据库事务中原子预留，失败请求也计次；用量记录包含请求类型，不记录通知原文。`app/api/` 框架直连 AI 路由只允许本机开发，公开部署必须走本目录 Node 接口，不得开放该旁路。
- 开发 Boyue 与正式阿里云均通过上述 OpenAI-compatible 环境配置切换。正式部署必须使用正式凭证并重新验收，不能把开发调用当作上线验证。
- 微信登录配置：`WECHAT_APP_ID`、`WECHAT_APP_SECRET`。

真实环境文件、初始化账号、数据库备份和所有密钥均放在源码之外，限制读取权限。不要将AppSecret或数据库密码写入小程序配置。

## 构建和运行

```sh
npm ci
npm run build:local
npm run start:cloud
```

`server/index.mjs` 初始化数据库表并启动HTTP服务。首次账号通过 `server/create-user.mjs` 在可信终端创建，密码交互输入，避免命令参数和日志记录。

Docker方案见 `Dockerfile`、`compose.yaml`；原生systemd方案见 `shixu.service`。模板中的用户、目录和环境文件路径需按自己的服务器调整。

## 备份与验收

`backup.sh` 和 `backup-native.sh` 提供数据库备份示例，`shixu-backup.timer` 提供定时任务模板。另行配置异机副本并验证恢复。

运行 `npm run test:cloud` 验证账号隔离、HTTP保存、版本冲突、会话及微信登录适配。`verify-native.mjs` 会创建验证账号并访问运行中的测试服务，应仅用于你明确配置的验收环境。

## 可选私人SSH入口

`scripts/cloud-tunnel.py` 提供本地回环端口转发。服务器地址从 `SHIXU_SSH_DEST` 或未跟踪的 `cloud-tunnel.config.local.json` 读取，格式参考根目录的 `cloud-tunnel.config.example.json`。SSH密钥和固定的服务器指纹文件由使用者在源码之外单独配置。

## 微信接入

登录、服务号提醒和小程序订阅消息分别核验对应主体、模板权限和用户授权。知班提醒计划的后端发送及原生OCR接口约定见 [接入说明](../docs/teacher-integrations.md)。
