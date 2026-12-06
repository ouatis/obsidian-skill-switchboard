# AGENTS.md

给在这台机器上干活的 AI Agent（以及偶尔失忆的人类）。

## 这是什么

Skill Switchboard —— Obsidian 桌面端插件：在同步的笔记库里维护一份唯一的 Agent Skill 真源，并将完整本地副本单向分发给本机的各个 Agent 运行时。零云服务、零网络请求、零遥测，仅操作已配置的本地目录。

## 设计理念（Desk over panel）

本项目遵循 **Desk over panel**（https://ouatis.com/2026/11/desk-over-panel/）设计理念：软件应像一张安静的书桌，而不是布满仪表与开关的控制台。

- **主次与静默**：虽然本作是运维接线板（Switchboard）而非写作表面，但它同样应退居桌边——平时收起，仅在检查与修复时打开；界面跟随宿主主题，不制造常驻噪音。页面只有接线图（权威源居中、各 Agent 环绕、按检查结果着色）和一键修复：路径、修复计划、检查输出等诊断都进各节点的详情，点了才展开；「一键修复」只在检查发现差异时出现。新增界面元素前，先问它能不能放进节点详情。
- **有立场的默认品味**：默认直接识别标准 `<skill>/SKILL.md` 目录，无需手写清单即可工作；避免继续叠加概念和配置项，定期评估淘汰历史遗留机制（如 legacy `skills-manifest.json`），防止设置面板膨胀成控制台。语言跟随 Obsidian、检查常开、视图位置跟随用户拖放，这些都不设开关；0.9.x 的旧设置键留在 `data.json` 里不读不删，便于回退。
- **顺应母语与媒介**：界面语言跟随 Obsidian（中文界面用简体中文，其余用英文），所有状态提示、快照说明与确认文案保持双语同步、直白无黑话。
- **诚实与可逆**：单向完整复制，绝不把本地 Agent 目录的修改静默写回 Obsidian；每次覆盖或退役前先做快照，原子交换失败即回滚；自动分发默认关闭且配置变动即撤销授权。

## 构建与验证

```bash
npm run verify                  # 单一门禁：audit:deps → lint → npm test → build
npm run dev                     # esbuild watch
npm run validate:release        # 发版前校验
npm run test:release-validation # 发版校验自测
npm run check:runtime -- --vault "<vault path>"  # 脱离 Obsidian 的只读漂移检查（支持 SKILL_SWITCHBOARD_VAULT 与 --json）
```

- `npm test` 通过 `scripts/run-tests.mjs` 按序执行所有 `scripts/test-*.mjs` 并快速失败；`test-ui-live.mjs` 与 `test-package-ui-live.mjs` 需要一个真实运行的 Obsidian（用 Obsidian CLI 加 vault，或用 `--cdp=<端口>` 直连开了远程调试端口的实例），保留为手动验证项。
- CI（`lint.yml`）在 Node 矩阵与三系统可移植性任务中运行审计、构建、测试与 lint；`release.yml` 在打 tag 发版前同样先跑审计与测试。
- `check:runtime` 严格只读（不修复、不写状态文件），确保面板是唯一写入者。

## 安全边界与必须保留的行为

- **严格单向与路径隔离**：所有读写必须限制在已配置目录内（vault 内真源、vault 外目标目录、`<plugin>/snapshots/`、以及本机状态目录 `~/.skill-switchboard/vaults/<vault-id>/`）。目标路径不得落入 vault 内，也不得与真源重叠；本机接线与状态不随 Obsidian Sync 跨机污染。
- **覆盖/退役前强制快照**：所有写入经由 `installPackage`，在原子替换成功前先把旧目标目录快照到 `<plugin dir>/snapshots/<skill>/<timestamp>/`（每个 skill 保留最近 5 份，记录 skill/target/fingerprint/files）。快照失败记为 `cleanupWarnings` 不阻塞分发，但交换失败必须恢复旧目录。
- **可恢复与不误删手工修改**：`Skill Switchboard: Restore the latest skill snapshot` 经确认后按记录恢复最新快照；退役已移除的 skill 由「一键修复」完成，确认框里的退役数必须等于实际退役数；只清理台账中未改动过的副本，本地手工编辑过的副本只报告不删除。台账按副本逐条记录（同一运行时的多个目标各有一条）；0.9.x 写的旧条目没有 `copy` 字段，仍可认领同一运行时任一目标里的副本，退役时保留不删。
- **双语文案与快照契约同步**：修改快照保留数量或恢复行为时，必须同步更新中英文界面文案。
- **自动分发克制授权**：默认关闭，按机器单独授权；需等待 2 秒静默窗口与二次一致快照才更新，永不自动退役副本；真源、清单、目标、路径或过滤器任一变更即撤销自动授权。
- **生命周期清理**：所有事件、DOM 监听与定时器必须通过 `this.register*` 注册，不遗留泄漏；不引入网络请求、遥测或远程代码执行。

## 发版约定

- 发版前运行 `npm run validate:release` 与 `npm run test:release-validation`。
- 更新 `manifest.json` 的 `version`（SemVer，不改已发布 `id`）并同步 `versions.json`。
- GitHub Release tag 与 `manifest.json` 的 `version` 完全一致（不带前缀 `v`），挂载 `manifest.json`、`main.js`、`styles.css`。
