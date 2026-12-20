# claude-cockpit

ブランチ・変更ファイル・PR/CI・対応中の issue と、セッションの状況を 1 つのペインにまとめて表示する Claude Code の mod「cockpit」です。
CLI（ターミナル）と Claude Desktop の Code タブ（Windows ローカルセッション）で使えます。

## 主な機能

- **セッション**：モデル・effort・権限モード・コンテキストの使用量・利用制限
- **git / GitHub**：ブランチ、変更ファイル（Claude が編集したものに ✎）、このブランチのコミット、PR と CI、ワークツリー
- **対応中の issue**：プロンプトの `#123` から自動で判定し、本文・コメント・チェック項目の進み具合を表示
- **Claude の作業**：ターンのまとめ、サブエージェント、作業計画（タスクリスト）、テスト・ビルドの結果、権限チェック（承認待ち・拒否）、
  セッションのログ（プロンプト・サブエージェント・編集・エラー・拒否を時刻つきで）

表示の決まりの詳細は [docs/spec.md](docs/spec.md) を参照してください。

## 必要なもの

- Claude Code 2.1.348 以降
- `git`、`gh`（GitHub CLI、`gh auth login` 済み）が PATH にあること
  - Desktop（Windows ローカルセッション）で使う場合は、Windows 側の PATH に必要です。

## インストール

ターミナルのセッションのプロンプトで：

```
/plugin install cockpit --marketplace esm-yoshioka/claude-cockpit
```

marketplace を追加するか聞かれたら `y`、スコープはそのまま Enter（ユーザースコープ。どのプロジェクトでも使えます）。
続けて設定画面（テスト・ビルドのコマンド、表示するセクション、開始時に開くか、区切り線を動かすか）が出ます（そのままで既定のコマンド・全セクションを使い、起動時にペインを開きます）。

シェルからは：

```sh
claude plugin install cockpit --marketplace esm-yoshioka/claude-cockpit
```

Desktop アプリでは `/plugin` が使えないので、プロンプト欄の横の + → Plugins → Add marketplace に
`esm-yoshioka/claude-cockpit` を入れてから Add plugin で追加します。

### 更新

```sh
claude plugin update cockpit
```

開いているセッションでは `/reload-plugins` を実行します。

## 使い方

| コマンド | 動作 |
| --- | --- |
| `/cockpit` | ペインを開く／閉じる |
| `/cockpit full` | ペインを全画面（ウィンドウ全体）で開く。Esc で元の位置に戻る |
| `/cockpit refresh` | 今すぐ再取得 |
| `/cockpit issue <番号>` | 対応中の issue を指定（`#123` も可） |
| `/cockpit issue clear` | 対応中の issue を解除 |
| `/cockpit issue` | 対応中の issue を表示 |

ペインの内容は、開いたとき・各ターンの終了時・2 分ごと（閉じている間は取得しない）に更新されます。
実行中のターンとサブエージェントの経過時間は、その部分だけ 1 秒ごとに進みます（ターミナル・Desktop）。
まとまり（今の状況・作業の中身・コード）の頭には、`━━ STATUS ━━━━` のような見出しの行が入ります。作業中はこの線が流れるように動きます（設定 `motion` で止められます）。
外部への通信は `gh` 経由の GitHub API だけです。

## 設定

`/config` の cockpit、または settings の `pluginConfigs.cockpit.options` で変えられます。

| キー | 内容 |
| --- | --- |
| `testCommands` | テストとみなすコマンドの先頭（カンマ区切り。`*` は任意の文字列。例 `just test, task test*`） |
| `buildCommands` | ビルドとみなすコマンドの先頭（書き方は同じ） |
| `openOnStart` | セッションの開始時にペインを開く（既定はオン） |
| `motion` | 作業中に区切り線を動かす（既定はオン） |
| `sections` | 表示するセクションの id を、表示したい順にカンマ区切りで（例 `session, turn, branch, pr, issue`） |

`testCommands` と `buildCommands` は、空なら既定（npm test、pytest、go test、cargo test、npm run build、mvn、gradle など）を使い、`default` を含めると既定に追加します。

`sections` は、空なら全セクションを既定の順番で出します。書かなかったセクションは表示も取得もしません。知らない id は無視します（知らない id だけなら空と同じ）。

| id | セクション | ペインの見出し |
| --- | --- | --- |
| `session` | セッション | SESSION |
| `turn` | ターン | TURN |
| `tasks` | 作業計画 | PLAN |
| `branch` | ブランチ | BRANCH |
| `files` | 変更ファイル | FILES |
| `commits` | このブランチのコミット | COMMITS |
| `worktrees` | ワークツリー | WORKTREES |
| `pr` | PR / CI | PR/CI |
| `checks` | テスト・ビルド | CHECKS |
| `agents` | サブエージェント | AGENTS |
| `log` | ログ | LOG |
| `permissions` | 権限チェック | PERMISSIONS |
| `issue` | 対応中の issue | ISSUE |

並べ替えるのは段とタブの順番と、同じ列・同じタブの中の順番です。どのセクションが同じ段か、左右のどちらに出るかは変わりません。
たとえば `files, branch, session` なら、変更ファイルの段（全幅）→ セッション ｜ ブランチ の順になります（セッションは左のまま）。

`openOnStart` がオン（既定）なら、Claude Code の起動時（`--resume` / `--continue` での起動を含む）にペインを開きます。
自動で開くペインは、ターミナルが 144 桁以上（前に開いていて手で閉じていなければ 110 桁以上）のときだけ表示されます。
それより狭いときは表示されないまま待ち、ターミナルを広げるか `/cockpit` を実行すると表示されます（待っている間は取得しません）。

## 開発

```sh
claude plugin validate .
claude plugin test .
```

開発環境の作り方（リリース版との分け方）と実装の構成は [docs/development.md](docs/development.md) を参照してください。
