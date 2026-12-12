# 在线休息申请协同系统 MVP

基于 `Next.js + Supabase + Vercel` 的最小可运行版本，核心目标是：

- 员工在手机浏览器中自主选择每周休息日
- 每天名额可限制，满额后不可继续申请
- 支持单小队和多小队分别配置排休名额
- 多人同时在线，提交后全员页面实时同步
- 最后一个名额由数据库函数原子控制，避免并发超卖

## 1. 本地启动

1. 安装依赖
2. 复制 `.env.local.example` 为 `.env.local`
3. 填入你的 Supabase 环境变量
4. 在 Supabase SQL Editor 执行 `supabase/schema.sql`
5. 运行开发环境

> `supabase/schema.sql` 会删除现有排班表并按最新结构重建，执行前请确认不需要保留旧数据。

```bash
npm install
npm run dev
```

## 2. 环境变量

```env
NEXT_PUBLIC_SUPABASE_URL=https://wwsndhuaxyswjkfancem.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=你的 publishable key
CLOUD_RUN_XLS_EXPORT_URL=https://xls-export-890180627519.asia-east1.run.app
CLOUD_RUN_XLS_EXPORT_KEY=可选，启用 Cloud Run 共享密钥后填写
```

## 3. 页面说明

- `/` 员工页面
- `/admin` 管理员页面
- `/admin/login` 企微验证码登录页面；登录保持 14 天，可主动退出。
- 员工校验姓名后，可选择“随机排休”或“指定排休”。
- 随机排休会收集整周统一出勤时段，但不占用具体日期名额，随后由管理员从剩余名额中安排休息日。
- 指定排休一次选择整周统一出勤时段和一个排休日期。
- 管理员可筛选“随机待安排”和“未选择待安排”人员进行批量分配。
- 管理员可使用“自动补全排班”按小队剩余名额补齐排休，并用默认时段补足每天缺少的出勤时段；已有选择不会被覆盖。

## 4. 数据导入

- “骑手时段意愿文档”为必选文件。
- “骑手小队数据”为可选文件；未上传时，所有骑手进入默认小队。
- 上传小队数据时，两份文档的骑手 ID 和姓名必须完全一致，否则禁止导入。
- 系统根据小队文件中的“分组ID”和“分组名称”自动创建小队。
- 每个小队拥有独立的每日排休名额。
- 导入时会把当周原始 Excel 保存到 Supabase Storage，供兼容导出使用。
- 已有数据库请先在 Supabase SQL Editor 执行 `supabase/xls_export_migration.sql`。
- 更新已有数据库的“清空排班”功能时，在 Supabase SQL Editor 执行 `supabase/clear_rider_schedules_reset_preference_migration.sql`；此脚本只替换函数，不清理现有数据。
- 更新已有数据库的“套用指定时段”功能时，在 Supabase SQL Editor 执行 `supabase/bulk_apply_slot_allow_unselectable_migration.sql`；此脚本只替换函数，不清理现有数据。
- 更新已有数据库的“时段与排班规则”保存功能时，在 Supabase SQL Editor 执行 `supabase/save_week_slot_rules_migration.sql`；此脚本只新增函数，不清理现有数据。
- 确保“自动补全排班”仍按默认时段补全时，在 Supabase SQL Editor 执行 `supabase/complete_week_schedules_default_slots_migration.sql`；此脚本只替换函数，不清理现有数据。
- 为避免“套用未开启时段”后自动补入多余时段，随后执行 `supabase/complete_week_schedules_count_admin_slots_migration.sql`；此脚本只替换自动补全函数，不清理现有数据。
- 启用“必选时段”功能时，最后执行 `supabase/required_slots_migration.sql`；此脚本保留已有数据，现有时段的“必选”默认关闭。前端更新前先执行该脚本，之后不要再执行上述旧版排班迁移。
- 启用“本周名额”时，请在“必选时段”迁移之后、部署新版前端之前执行 `supabase/slot_selection_limits_migration.sql`。脚本可重复执行并保留已有排班和名额配置，原有未设置上限的时段默认为不限。
- 启用“时段达成明细”时，新旧数据库均须在部署新版前端前执行 `supabase/slot_attendance_standards_migration.sql`。首次执行会加入两套六安标准，重复执行会保留已有标准和排班周配置。选择骑手时段意愿文档后，可在导入界面底部选择起止时间匹配的标准，随排班数据一起导入。“编辑配置”使用“保存配置”统一保存日期、反馈入口和时段标准。保存到排班周的是独立副本，后续修改标准只影响之后的选择。
- 启用“仅提交出勤时段”时，已有数据库须在部署新版前端前执行 `supabase/work_only_submission_migration.sql`。骑手确认后保存整周出勤，不安排排休，自动补全也不会为其分配休息日。

## 5. 当前 MVP 约束

- 管理端使用企微机器人签发的 6 位一次性验证码登录；员工仍通过输入姓名操作。
- 默认规则为工作日 5 人、周末 2 人，管理员可逐天覆盖
- 每位员工每周仅允许 1 个休息日
- 管理端可为已启用的可选时段开启“必选”；骑手端自动选中且不可取消，必选时段计入每天要求的总数量，排休日无需出勤。
- 管理端可为非必选时段设置本周人数上限，留空表示不限。同一骑手在同一时段安排多天只占一个名额，随机和指定排休共享名额。骑手端隐藏已满时段。管理端显示每个时段本周的已选人数，清除该骑手在此时段的所有出勤安排即可释放名额。已有排班计入占用，管理员仍可通过批量排班调整出勤安排。
- 保存必选规则不修改已有排班；自动补全保留已排满的历史日期，对缺少时段的日期优先补入必选时段，再用默认时段补足。如果已有选择加上必选时段会超出每天数量，会提示管理员先调整该日排班。
- 随机排休由员工确认后不可改为指定排休

## 6. 部署

直接推送到 GitHub 后导入 Vercel，配置同样的环境变量即可。导出时会优先调用 Cloud Run 生成可直接上传排班系统的文件；服务不可用时自动使用原有导出方式。

## 7. 管理端验证码登录

启用前需配置 `SUPABASE_SECRET_KEY`（新版 `sb_secret_...`）、`ADMIN_AUTH_SECRET`、`WECOM_LOGIN_API_KEY`，并在现有功能迁移之后最后执行 `supabase/admin_auth_migration.sql`。它保留现有数据，同时收紧匿名管理权限。请勿用 `schema.sql` 更新已有数据库。

验证码 5 分钟有效、只能使用一次，登录保持 14 天；不校验管理员名单，只校验签发请求的机器人接口密钥。任何通过机器人获得验证码的人都能登录管理后台。

可选配置服务端变量 `ADMIN_FALLBACK_CODE`：未配置、`000000` 或格式不合法时关闭兜底；配置为 `000001` 至 `999999` 的六位字符串后，可在同一登录框使用该码反复登录，每次登录保持 14 天并受现有限流保护。机器人发码时会避开当前兜底码，登录页无需切换入口。Vercel 修改变量后需重新部署。

完整配置、机器人接口示例、启用顺序和验证方法见 [管理端登录接入说明](docs/admin-auth.md)。本项目提供签发接口，企微机器人的指令处理需在机器人项目中接入。
