# 管理端企微验证码登录

访问任意 `/admin` 页面时，未登录用户会跳转到 `/admin/login`，登录后返回原页面。机器人签发的普通验证码为 6 位数字（允许前导零），5 分钟内只能成功使用一次。登录会话从签发时固定保持 14 天，浏览器关闭后仍然有效；退出会删除服务端会话，旧 Cookie 随即失效。

网站和机器人均不需要管理员名单。签发接口只验证机器人持有的专用密钥，`userId` 用于区分领取人、重新领取作废旧码及限流，不作为管理员名单校验条件。任何通过机器人获得验证码的人都能登录后台。

## 配置与启用

1. 在本地 `.env.local` 和 Vercel 对应环境中配置：

   ```env
   SUPABASE_SECRET_KEY=从当前 Supabase 项目 Secret keys 区域获取的 sb_secret_ 开头的新版密钥
   ADMIN_AUTH_SECRET=单独生成的至少32字节随机密钥
   WECOM_LOGIN_API_KEY=另行生成的至少32字节随机密钥
   ```

   `SUPABASE_SECRET_KEY` 必须属于 `NEXT_PUBLIC_SUPABASE_URL` 指向的项目，值从 Supabase 的 Settings → API Keys → Secret keys 中复制。后端只读取此新变量，不再读取 `SUPABASE_SERVICE_ROLE_KEY`。三个值只在服务端使用，不得加 `NEXT_PUBLIC_` 前缀。机器人只需要 `WECOM_LOGIN_API_KEY`，不需要数据库密钥或 `ADMIN_AUTH_SECRET`。例如用 `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` 分别生成两个不同的随机密钥，并妥善保存。

   后端 SDK 请求及管理数据代理均通过 `apikey` 请求头发送 Supabase Secret key，不将它作为 `Authorization: Bearer` 使用。下文机器人的 `Authorization: Bearer` 使用的是独立的 `WECOM_LOGIN_API_KEY`，保持不变。Vercel 配置新变量后需重新部署，本地修改环境变量后需重启开发服务。

2. 发布更新后的 offplan 代码（本地运行 `npm run dev`）。新代码在服务未配置或数据库迁移未执行时拒绝登录和管理操作，不会回退到免登录。

3. 在 Supabase SQL Editor 中执行 [`supabase/admin_auth_migration.sql`](../supabase/admin_auth_migration.sql)。此脚本必须在排班、必选时段、断签统计等已有功能迁移之后最后执行，可重复运行，不会清空排班数据。**不要对已有数据库执行会删表重建的 `schema.sql` 或 `init_new_project.sql`。** 新项目先执行基础结构与所需功能迁移，最后执行本脚本。以后重新运行旧迁移可能恢复旧权限，因此需要再次最后执行本脚本。

4. 在企微机器人项目中增加私聊指令“排休后台登录”，调用下述签发接口后，将验证码私聊回复给领取人。本轮 offplan 更新不修改或重启机器人。

发布代码和执行迁移之间，管理员登录暂不可用；骑手端读数据和已有提交入口不受新登录页面限制。数据库权限收紧必须执行迁移才会生效，仅发布网页不能收紧数据库权限。

## 长期兜底验证码（可选）

在 Vercel 对应环境或本地 `.env.local` 中设置服务端变量：

```env
ADMIN_FALLBACK_CODE=000000
```

- 未配置、空值、`000000` 或格式不合法时关闭兜底登录。
- 严格六位 ASCII 数字、范围为 `000001` 至 `999999` 时启用。按字符串处理，保留前导零；不接受空格、换行或其他字符。
- 登录页和请求格式保持不变，不展示兜底入口或是否启用。后端在现有来源校验、限流和六位格式检查之后，使用安全比较检查输入是否等于启用的兜底码。
- 匹配后直接创建新的 14 天会话；兜底码本身不设五分钟有效期，不会在登录时被消费，可以重复使用。
- 不匹配或未启用时，原有普通验证码事务照常校验过期和使用状态并创建会话，不增加普通登录的数据库查询。
- 签发普通验证码时，跳过当前兜底码；无需机器人改动。数据库中的兜底登录会话以 `requester = 'fallback'` 标记，响应和 Cookie 与普通登录相同，不包含兜底码。

只在服务端配置该变量，不得添加 `NEXT_PUBLIC_` 前缀，也不要放进前端代码、机器人回复或日志。Vercel 修改后重新部署生效，本地修改后重启开发服务。更换或关闭兜底码只影响后续登录，已建立的会话继续按其原有的 14 天到期时间生效，可以通过正常退出撤销当前会话。

此功能复用现有 `admin_sessions` 表和登录限流，不需要新增数据库表或迁移；仍依赖网站、Supabase 和 `ADMIN_AUTH_SECRET` 等服务端配置正常可用。

## 机器人签发接口

`POST https://你的站点/api/admin/auth/issue-code`

```http
Authorization: Bearer <WECOM_LOGIN_API_KEY>
Content-Type: application/json

{"userId":"来自企微消息的发送人userid"}
```

成功响应：

```json
{
  "code": "012345",
  "expiresIn": 300,
  "expiresAt": "2026-12-01T02:05:00+00:00"
}
```

`code` 必须作为字符串处理，保留前导零。同一领取人每 60 秒最多领取一次；成功签发新码后，其旧码立即失效。不同领取人的有效码不重复。近期已经使用的码在原有效期内也不会重新分配给其他人。

建议机器人直接在消息处理器中匹配固定指令，从消息元数据读取 `userid`，调用接口后直接私聊回复“offplan 验证码：012345，五分钟内有效。”，其中数字使用接口实际返回值。不要将验证码、接口密钥写入日志或传入大模型对话历史。网络响应丢失时，不要编造验证码；等待领取冷却后重新获取。

错误状态：`400` 参数错误；`401` 机器人密钥错误；`429` 领取过于频繁（响应 `Retry-After` 秒数）；`503` 登录服务配置或数据库暂不可用。所有签发、登录、会话和管理数据响应都禁止缓存。

本地 PowerShell 联调示例（仅手动联调时展示验证码）：

```powershell
# 先在当前终端设置真实的接口密钥；不要把密钥提交到仓库。
$taskHeaders = @{ Authorization = "Bearer $env:WECOM_LOGIN_API_KEY" }
$taskBody = @{ userId = 'local-test-user' } | ConvertTo-Json
Invoke-RestMethod -Uri 'http://localhost:3000/api/admin/auth/issue-code' `
  -Method Post -Headers $taskHeaders -ContentType 'application/json' -Body $taskBody
```

## 网站登录与会话

| 接口 | 请求 | 用途 |
| --- | --- | --- |
| `/api/admin/auth/login` | `POST {"code":"012345"}` | 校验已启用的兜底码，或原子消费普通验证码并建立会话 |
| `/api/admin/auth/session` | `GET` | 检查当前 Cookie 对应的会话 |
| `/api/admin/auth/logout` | `POST` | 撤销当前会话并清除 Cookie |

登录和退出请求，以及所有管理写请求，必须携带与站点完全一致的 `Origin`；正常浏览器操作会自动携带。登录成功后设置主机范围的 `offplan_admin_session` Cookie，`HttpOnly`、`SameSite=Lax`、有效期 1,209,600 秒；生产模式额外设置 `Secure`，因此生产站点需使用 HTTPS。

普通验证码和会话凭证分别以带服务端密钥且区分用途的 HMAC 摘要存入 Supabase，原始会话凭证只保存在浏览器 Cookie 中。普通验证码消费和会话创建处于同一数据库事务，避免并发重复使用。兜底码只从服务端环境变量读取，不存入验证码表。会话不依赖机器人在线；更换 `ADMIN_AUTH_SECRET` 会使所有旧普通验证码和会话失效。

限流也保存在数据库，可跨实例、跨重启生效：签发全站每分钟最多 30 次、每个领取人每分钟 1 次；登录全站每 5 分钟最多 60 次、每个来源每 5 分钟最多 10 次。Vercel 使用平台设置的 `x-vercel-forwarded-for` 区分来源；本地和其他部署默认共用每 5 分钟 10 次的限制，避免信任客户端伪造的代理头。失败后请按 `Retry-After` 等待。

## 管理数据与骑手功能

管理页面位于 `app/admin/(protected)` 路由组，其 URL 保持不变。服务端布局验证数据库中的会话；前端在页面切换、恢复焦点和定时检查时处理会话过期。实际读写经过 `/api/admin/data/[...path]`，每次请求重新检查会话；已有 `/api/export-xls` 也检查会话。

数据接口只允许现有排班和断签管理使用的表、RPC 以及 `xls-templates` 桶，不开放鉴权表、鉴权 RPC、其他存储桶或任意 Supabase 管理接口。浏览器不能选择数据库身份或 schema，服务端凭证不会返回给前端。原始导入文件及快照改为仅由管理后端访问。

迁移撤销匿名直接修改排班及执行管理函数的权限。现有骑手页面需要的公开读取和实时订阅保留；随机排休、指定排休通过现有两个经过参数验证的数据库函数提交。这两个入口设置固定 `search_path` 后以数据库所有者权限执行，保持名额锁定和必选规则。骑手原有的姓名识别方式保持不变。

断签表单仍允许公开读取和提交，创建、编辑、删除及读取提交结果需要后台会话。反馈和首页申请接口保持原有行为。

## 验证

```powershell
npm test
npm run build
```

数据库测试使用隔离的内存 Postgres（PGlite），不连接本地 `.env.local` 配置的真实 Supabase。覆盖增量迁移重复执行、匿名权限、骑手提交、验证码过期和重领、并发消费、事务回滚、限流、14 天会话、退出撤销、跨站请求及接口拦截。

启用后人工验证：无 Cookie 访问 `/admin/history` 自动跳转；从签发接口取码登录后返回历史页；相同验证码再次登录失败；新标签页保持登录；退出后旧会话访问管理接口返回 401；骑手随机排休、指定排休与原有管理导入导出正常。
