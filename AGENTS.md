# AGENTS.md — Skill Switchboard

Obsidian 桌面端插件：在同步的笔记库里维护唯一 Agent Skill 真源，并将完整本地副本单向分发给本机各 Agent 运行时（零云服务、零网络请求、零遥测）。遵循 **Desk over panel**（https://ouatis.com/2026/11/desk-over-panel/）：页面只有接线图与按需出现的「一键修复」，诊断进节点详情；默认直接识别标准 `<skill>/SKILL.md` 目录，语言/检查/视图位置不设开关（`0.9.x` 旧设置键留在 `data.json` 里不读不删便于回退）。

## 构建与验证

```bash
npm run verify                  # 单一门禁：audit:deps → lint → npm test → build
npm run dev                     # esbuild watch
npm run validate:release        # 发版前校验（自测：npm run test:release-validation）
npm run check:runtime -- --vault "<vault path>"  # 脱离 Obsidian 的只读漂移检查（支持 SKILL_SWITCHBOARD_VAULT 与 --json）
```

- `test-ui-live.mjs` 与 `test-package-ui-live.mjs` 依赖运行中的 Obsidian 实例（CLI 或 `--cdp=<端口>`），保留为手动验证项。
- `check:runtime` 严格只读（不修复、不写状态文件），确保面板是唯一写入者。

## 安全边界与必须保留的行为

- **严格单向与路径隔离**：读写仅限已配置目录（vault 内真源、vault 外目标目录、`<plugin>/snapshots/`、`~/.skill-switchboard/vaults/<vault-id>/`），目标不得落入 vault 内或与真源重叠，本机接线不随 Obsidian Sync 跨机污染，绝不把目标目录修改静默写回 Obsidian。
- **覆盖/退役前强制快照与回滚**：所有写入经由 `installPackage`，原子替换前快照旧目录至 `<plugin dir>/snapshots/<skill>/<timestamp>/`（每 skill 保留最近 5 份）；快照失败记 `cleanupWarnings` 不阻塞分发，但交换失败必须恢复旧目录。修改快照保留数或恢复行为须同步更新中英文文案。
- **不误删手工修改**：退役由「一键修复」完成，确认框退役数必须等于实际退役数；只清台账中未改动副本，手工编辑过的只报告不删（`0.9.x` 无 `copy` 字段旧条目仍可认领，退役时保留不删）。
- **自动分发克制授权**：默认关闭、按机器单独授权；需 2 秒静默窗口＋二次一致快照才更新，永不自动退役；真源/清单/目标/路径/过滤器任一变更即撤销自动授权。
- **生命周期清理**：所有事件、DOM 监听与定时器经 `this.register*` 注册；不引入网络请求、遥测或远程代码执行。

## 发版约定

- 发版前运行 `npm run validate:release` 与 `npm run test:release-validation`，更新 `manifest.json` 的 `version`（SemVer，不改 `id`）并同步 `versions.json`。
- GitHub Release tag 与 `manifest.json` 的 `version` 完全一致（**不带前缀 `v`**），挂载 `manifest.json`、`main.js`、`styles.css`。
