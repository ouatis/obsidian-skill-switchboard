<div align="center">

# Skill Switchboard

_Obsidian で SKILL.md 形式の AI Agent スキルを管理し、ローカル環境へ配布する。_

[English](./README.md) | [简体中文](./README.zh-CN.md) | **日本語**

<a href="https://community.obsidian.md/plugins/skill-switchboard"><img src="img/open-in-obsidian-button.svg" alt="Obsidian で Skill Switchboard を開く" width="150"></a>

<p>
  <img src="https://img.shields.io/github/v/release/ouatis/obsidian-skill-switchboard?style=flat-square&label=version&color=ad3e32" alt="Latest release">
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&query=$.skill-switchboard.downloads&style=flat-square&logo=obsidian&logoColor=white&label=downloads&color=d0a85c&cacheSeconds=3600" alt="Gallery downloads">
  <img src="https://img.shields.io/github/license/ouatis/obsidian-skill-switchboard?style=flat-square&label=license&color=2f6754" alt="MIT License">
  <a href="https://community.obsidian.md/plugins/skill-switchboard"><img src="https://img.shields.io/badge/Obsidian-1.8.7%2B-d0a85c?style=flat-square&logo=obsidian&logoColor=white" alt="Obsidian 1.8.7 or newer"></a>
</p>

</div>

![Skill Switchboard：1 枚のソースシートから 3 枚のターゲットシートへ配線され、1 つが保留中のイメージ。プラグインのスクリーンショットではなく、コンセプトイラストです。](img/cover.svg)

Skill Switchboard は、同期済みの Obsidian Vault に唯一の正規スキルソースを置き、この端末上の各エージェントへ完全なローカルパッケージとして配布するデスクトップ向けプラグインです。端末間のソース同期は既存の Vault 同期に任せ、Switchboard 自体はローカルファイルだけを扱います——クラウドサービス、ネットワーク通信、テレメトリは一切ありません。すべての読み書きは設定済みフォルダ（スキルソース、エージェント配布先フォルダ、`<plugin>/snapshots/`、および端末ローカルの `~/.skill-switchboard/`）の範囲内に留まります。

リボンアイコンまたは **Open switchboard** コマンドで開きます。メイン領域に開き、サイドバーへ移せばそのままサイドバーに留まります。画面は 1 枚の配線図です。中央にソース、周りに各エージェントが並び、前回のチェック結果で色分けされます。エージェント（または図の下の一覧にある名前）をクリックすると、パス、**Repair all** で何が変わるか、チェック出力が表示されます。もう一度クリックするか Esc で閉じます。設定は **設定 → コミュニティプラグイン → Skill Switchboard** にあります。外観は Obsidian のテーマに従い、UI の言語は Obsidian が中国語なら簡体字中国語、それ以外は英語です（日本語 UI はありません）。

## インストール

Obsidian 公式コミュニティプラグインから導入できます。コミュニティプラグインを有効にし、**設定 → コミュニティプラグイン → 参照** で **Skill Switchboard** を検索してください（デスクトップ版 Obsidian 1.8.7 以降）。検索を省く場合は [Obsidian で開く](obsidian://show-plugin?id=skill-switchboard)。

手動で入れる場合は、[リリースページ](https://github.com/ouatis/obsidian-skill-switchboard/releases) から `main.js`、`manifest.json`、`styles.css` をダウンロードし、`<vault>/.obsidian/plugins/skill-switchboard/` に配置してから有効化します。

## クイックスタート

1. Vault 内のフォルダ（例：`skills/`）に標準の `<skill>/SKILL.md` ディレクトリ（`name`、`description`、および必要な `references/`、`scripts/`、`assets/`）を置きます。マニフェストは不要です。すでにローカルのエージェント用ディレクトリにスキルがある場合は、**Import skills from local agents**（設定、またはソースが空のときのスイッチボード画面の **Import local skills**）を実行すると、既存ファイルを上書きせず一度だけソースへ取り込めます。
2. 各端末の **Distribution source** でそのフォルダを選択します。
3. **Runtime targets** にローカルの配布先を追加（または **Detect existing targets** をクリック）します。組み込み対応は Claude Code、Codex、Cursor、Gemini CLI、Hermes、WorkBuddy、OpenCode、Antigravity、現行 DSH ディレクトリパッケージ、さらに Vault 外の任意フォルダ（`~/.agents/skills` や `~/code/my-app/.claude/skills` などのプロジェクトフォルダ）向けの **Custom (standard `SKILL.md`)** をカバーします。各配布先の **Filter skills** を使えば、マニフェストを書かずに特定スキルだけの含める/除外を設定できます。
4. チェックは読み取り専用で、自動で走ります（スイッチボードを開いたとき、ソースや設定が変わったとき、5 分ごと。**Refresh and check** ですぐに実行できます）。差分が見つかったときだけ **Repair all** が現れ、確認画面で変更内容を一覧してから実行します。エージェントの詳細では、上書きされる各コピーの変更ファイルと `SKILL.md` の行差分を展開して確認できます。

## 配布の安全性

- **一方向の完全コピー**：`SKILL.md` 本体と必要なローカルファイルをそのまま配置します（Codex の既存 `agents/openai.yaml` は保持）。エージェント側の編集が Obsidian へ書き戻されることはなく、対象外のスキルには触れません。ファイルのコピーはランタイムや依存関係のインストール、権限変更、稼働中セッションへの読み込み確認を行うものではありません。
- **上書き・削除前のスナップショット**：置き換えや退役の対象となるツリーは必ず先に `<plugin>/snapshots/` へ退避します（スキルごとに最新 5 件を保持）。確認のうえ **Restore the latest skill snapshot** で直前のコピーを復元できます。
- **削除済みスキルの退役**：スキルがソースから消えた場合（またはターゲットフィルタで除外された場合）、**Repair all** がインストール台帳で追跡している未編集コピーをスナップショット後に削除します。何件退役させるかは確認画面に表示されます。ローカルで手直しされたコピーや手動作成されたものは報告のうえそのまま残します。
- **任意の自動配布**：既定ではオフで、端末ごとに一度承認が必要です。更新前に 2 秒の静止ウィンドウと 2 回目のソース一致チェックを待ち、自動での退役は行いません。ソース、マニフェスト、有効ターゲット、解決パス、スキルフィルタのいずれかが変わると承認は自動で取り消されます。
- **アトミックな差し替えと厳格な境界**：各パッケージは配布先の隣にステージング・検証してから差し替え、失敗時は元のコピーを戻します。配布先は Vault 外かつソースと重複不可とし、シンボリックリンクや欠損リソースは影響するスキルだけをブロックし、部分的な失敗を隠しません。

## 高度な機能：マニフェスト、外部パッケージ、ローカル状態

- **任意の `skills-manifest.json`**：従来の Markdown カード（`shared_file`、相対ローカル参照クロージャ、`package_path` バンドル）やランタイム別アダプタメタデータも引き続きサポートします。Obsidian の `[[wikilinks]]` は Vault 内の文脈として留まり、配布パッケージにはコピーされません。明示設定されたマニフェストが見つからない場合はフォールバックせず失敗とします。
- **外部 `package_id` ツールキット**：端末ごとの `~/.skill-switchboard/packages.json` で対応付け、任意の schema-v1 SHA-256 インベントリ検証に対応します。エージェントフォルダへコピーされたり Obsidian Sync で同期されたりすることはありません。
- **端末ローカルの配線と状態**：ソース、配布先、ターゲット別フィルタ、自動配布の承認状態は Vault チェックアウトごとに `~/.skill-switchboard/vaults/<vault-id>/settings.json` へローカル保存されます（同期されるのは UI 設定のみ）。チェック・修復の診断ログも同じフォルダの `~/.skill-switchboard/vaults/<vault-id>/status.json`（Vault 外）に保存されます。

Created by [@ouatis](https://github.com/ouatis).

## ライセンス

[MIT](LICENSE)。リボンアイコンは [Phosphor Icons](https://phosphoricons.com)（MIT）を使用しています。サードパーティ表記は [NOTICE.md](NOTICE.md) を参照してください。

## デスクシリーズ

SigiL の**デスクシリーズ**の一部です。[Desk over panel](https://ouatis.com/2026/11/desk-over-panel/)（英語）の設計思想に沿い、いずれも単体で動作します。

[Scriptorium](https://github.com/ouatis/obsidian-scriptorium)（Obsidian 長文読書・執筆テーマ） · [SIGIL](https://github.com/ouatis/hugo-theme-sigil)（ミニマルな Hugo テーマ） · [Desk Lamp](https://github.com/ouatis/obsidian-desklamp)（Obsidian 執筆フォーカスプラグイン） · [Faircopy](https://github.com/ouatis/obsidian-qinggao)（Obsidian 日中英混植整形・入力プラグイン） · [Collate](https://github.com/ouatis/obsidian-bigao)（Obsidian 分割比較・マージプラグイン） · [プロジェクト一覧](https://ouatis.com/ja/projects/) · [hi@ouatis.com](mailto:hi@ouatis.com)
