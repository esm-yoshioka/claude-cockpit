# claude-cockpit

Claude Code の mod「cockpit」。ブランチ・変更ファイル・コミット・PR/CI・対応中の issue と、
セッション情報・サブエージェント・権限・ターン・作業計画・テスト結果・ワークツリーを 1 つのペインにまとめて表示します。
CLI（ターミナル）と Claude Desktop の Code タブ（Windows ローカルセッション）の両方で描画できる要素だけを使っています。

> 実装済み：基盤（#1）、ブランチ（#2）、変更ファイル（#3、Claude の編集印つき）、コミット（#4）、PR / CI（#5）、
> 対応中 issue（#6・#7）、セッション情報（#8）、サブエージェント（#9）とイベント配線、権限チェック（#10）、
> ターンのまとめ（#11）、作業計画（#12）、テスト・ビルド結果（#13）、ワークツリー一覧（#17）、
> レイアウト（#14）。残りは最終確認（#15）です。進捗は #16 を参照。

## インストール

ターミナルのセッションのプロンプトで：

```
/plugin install cockpit --marketplace esm-yoshioka/claude-cockpit
```

marketplace を追加するか聞かれたら `y`、スコープはそのまま Enter（ユーザースコープ。どのプロジェクトでも使えます）。
続けてテスト・ビルドのコマンドの設定画面が出ます（空のままで既定のコマンドを使います）。

シェルからは：

```sh
claude plugin install cockpit --marketplace esm-yoshioka/claude-cockpit
```

Desktop アプリでは `/plugin` が使えないので、プロンプト欄の横の + → Plugins → Add marketplace に
`esm-yoshioka/claude-cockpit` を入れてから Add plugin で追加します。

新しい版に更新するときは `claude plugin update cockpit` を実行し、開いているセッションでは `/reload-plugins` を実行します。

## コマンド

| コマンド | 動作 |
| --- | --- |
| `/cockpit` | ペインを開く／閉じる |
| `/cockpit full` | ペインを全画面（ウィンドウ全体）で開く。Esc で元の位置に戻る |
| `/cockpit refresh` | 今すぐ再取得 |
| `/cockpit issue <番号>` | 対応中の issue を指定（`#123` も可） |
| `/cockpit issue clear` | 対応中の issue を解除 |
| `/cockpit issue` | 対応中の issue を表示 |

## 表示条件と更新タイミング

- 作業ディレクトリが git リポジトリで、`origin` が GitHub のときだけ git/GitHub 系のセクションを表示します。
  それ以外のフォルダでは「git/GitHub リポジトリではありません」と 1 行表示します。
- `gh` に未ログインのときは「gh auth login が必要」と表示します。
- セッション情報（モデル・effort・権限モード（mode）・コンテキスト・利用制限）はリポジトリの外でも表示します。
  コンテキストは自動圧縮が始まる位置を 100% とします。effort は直近のターンの値（ターン前は settings の `effortLevel`）。
  ターミナルでは、ペインが開いている間フッター右側のモードラベル（`focus`・`memory paused` など。`SessionMode`）を消し、閉じると戻します。
  プロンプトの下のヒント行に出る権限モード（`⏵⏵ auto mode on` など）は別の部品なので、ペインを開いても残ります。
- 取得するタイミング：ペインを開いたとき、各ターンの終了時、2 分ごと（ペインを閉じている間は取得しない）、`/cockpit refresh`。
- プロンプトに `#123` が 1 つだけあれば（同じ番号の繰り返しは可）、その番号を「対応中の issue」としてリポジトリ + ブランチごとに保存します。
  「#7・#8・#9 を閉じて」のように複数の番号があるときは変えません。クローズ済みの issue は「対応中の issue なし（#N はクローズ済み: タイトル）」の 1 行だけ出します
  （プロンプトは変更しません。保存した番号はセッションを開き直しても残ります）。
- `git` / `gh` はローカルのコマンドとして実行します。外部への通信は `gh` 経由の GitHub API だけです。
- サブエージェントのセクションは、このセッションでサブエージェントを起動したときだけ表示します（git リポジトリでなくても出ます）。
  エージェントごとのカード（モデル・種類・タスク・状態・経過時間・トークン数・ステップ数）を並べ、
  ペインの幅に並びきらない数（幅 60 なら 4 件以上）になると、起動〜終了を棒で描く時間軸のレーン表示に切り替えます。
  カード（レーンの行）を選ぶと、タスク全文・直近 3 件のツール呼び出し・回答の冒頭を開きます。
- 対応中 issue の本文・コメントは Markdown を簡単に整え（見出しは太字、☐ / ☑、・、記号は外す）、本文は 4 行・コメントは 3 行で折りたたみます。
  コメントは最新 3 件を出し、残りはボタンで開きます。ターミナルでは全角を 2 桁として列の幅で折り返します。
- 変更ファイルのうち、このセッションで Claude（メイン・サブエージェントとも）が Edit / Write / MultiEdit / NotebookEdit
  したファイルに ✎ を付けます。
- ターンのセクションは、最初のターンが始まってから表示します（git リポジトリでなくても出ます）。実行中または直前のメインのターンの
  所要時間（実行中は現在まで。終わったら 完了／中断／エラー／応答拒否）、使ったエージェント数、編集したファイル数（重複なし）、
  エラー数（ツールのエラー + ターン自体がエラーで終わったら 1）を出します。サブエージェントの動きは同じターンに数えます。
  拒否された呼び出しはエラーに含めず「拒否 N」として別に出します。コストは出しません。
- 作業計画のセクションは、Claude のタスクリスト（TodoWrite / TaskCreate・TaskUpdate・TaskList・TaskGet）があるときだけ表示します。
  「3/7 完了・実行中: テスト追加」の要約と ☐ / ▶ / ☑ の一覧（長いときは「ほか N 件」）。サブエージェントの TodoWrite は出しません。
- テスト・ビルドのセクションは、Claude が Bash / PowerShell でテストかビルドのコマンド（npm test、npm run build、pytest、go test、
  cargo test、mvn、gradle、dotnet test など）を実行したときだけ表示します。種類ごとに直近の結果（成功／失敗／中断／
  バックグラウンド実行は結果不明）と経過時間・コマンドを出し、出力の集計行から失敗件数（ビルドはエラー件数）が読めれば併記します。
  コマンドは設定（`/config` の cockpit、または settings の `pluginConfigs.cockpit.options`）の `testCommands` / `buildCommands` で
  変えられます：カンマ区切りのコマンドの先頭（`*` は任意の文字列。例 `just test, task test*`）。空なら既定、`default` を含めると既定に追加。
- 権限チェックのセクションは、ツール呼び出しの ask（承認待ち）か deny が一度でもあったときに表示します。
  「承認待ち N 件 / 拒否 N 件」（承認待ちがあれば強調）と、直近 5 件の拒否（ツール・内容・判定理由）を出します。
  内容のトークン・パスワード・API キーなどは *** に置き換えてから保存します。
- ワークツリーのセクションは、`git worktree list` でワークツリーが 2 つ以上あるときだけ表示します。各ワークツリーのブランチ
  （detached HEAD・locked・prunable）、メイン／このセッションの印、未コミットの変更ファイル数と増減行数、未 push のコミット数
  （upstream が無ければ分岐元から積んだ数に「upstream なし」を添える）、そこで作業中のサブエージェント（種類・モデル・状態）を並べます。
  行を選ぶと、そのワークツリーの変更ファイルとコミットを開きます。調べるのは最大 10 件（このセッションとメインは必ず含める）で、
  prunable のものは調べません。

## 配置（#14）

- ペインを開くときはターミナル幅の 40% を求めます（トランスクリプトの横の dock。ドラッグで変えた幅はそちらが優先）。
- 上から「今の状況」→「作業の中身」→「コード」の順に積みます。短い要約は左右 2 列（各列 36 桁以上取れるとき）、
  中身の長いものは全幅で列に分けません。2 列にできない幅では縦に 1 列で積みます。
  1. セッション ｜ ブランチ・PR/CI・権限チェック（右が 36 桁以上取れれば 左 6 : 右 4、取れなければ半々）
  2. ターン ｜ テスト・ビルド
  3. 作業計画（全幅）
  4. サブエージェント（全幅。カードは各 44 桁取れれば横に 2 枚、取れなければ 1 枚ずつ。8 件を超えるとレーン表示。前のターンで終わったものは 1 行にまとめる）
  5. 変更ファイル ｜ このブランチのコミット
  6. ワークツリー（全幅）
  7. 対応中 issue（全幅）
- 40 桁未満のターミナルはタブで切り替えます（概要 / issue / ファイル・コミット / PR / エージェント / 計画・テスト）。
  概要はセッション・ブランチ・ターン・権限。選んだタブは覚えておきます。Desktop は狭くても 1 列で積みます。
- `/cockpit full` で、ウィンドウ全体に広げられます（Esc で元の位置に戻ります）。
- このブランチのコミットはマージコミットを除いて新しい順に 8 件まで出し、残りは「他 N 件」とします。
- 細い列では、コンテキストの「（自動圧縮まで）」を省いて 1 行に収めます。テスト・ビルドのコマンドは出力のリダイレクト（`2>&1` など）を外して出します。
- 中身の無いセクションは出さず、中身の無い列・段・タブも詰めます。
- 色は Claude Code のテーマの色名（claude / success / warning / error など）だけを使い、テーマに合わせて変わります。
- 配置は `hooks/view/layout.ts` で決めます。新しいセクションはそこにも足します（足し忘れは最後に全幅、概要タブの末尾に出ます）。
- サブエージェント・作業計画・ターンなどイベントから組み立てる状態は会話とともに保存します（再開で戻り、`/clear` で消えます）。

## 必要なもの

- Claude Code 2.1.348 以降
- `git`、`gh`（GitHub CLI、`gh auth login` 済み）が PATH にあること
  - Desktop（Windows ローカルセッション）で使う場合は、Windows 側の PATH に必要です。

## 開発

インストールした版（リリース版）と、このリポジトリの作業中の版は名前が同じなので、両方を読み込まないようにします。
このリポジトリではリリース版を無効にし、作業中の版を `--plugin-dir` で読み込みます。

```sh
# このリポジトリでだけリリース版を無効にする（.claude/settings.local.json に書かれる。最初の 1 回だけ）
claude plugin disable cockpit@claude-cockpit --scope local

# このフォルダを読み込んで起動（保存すると再読み込みされる）
claude --plugin-dir /path/to/claude-cockpit

# 検証とテスト
claude plugin validate .
claude plugin test .
```

### 構成（イベント → 状態 → 描画）

```
.claude-plugin/plugin.json  マニフェスト（name: cockpit）
.claude-plugin/marketplace.json  marketplace（name: claude-cockpit。このリポジトリ自体を cockpit の入手元にする）
types/index.d.ts            $.state の契約
hooks/register.tsx          イベントの登録（session.start / command.run / prompt.submit / turn.start / tool.check /
                            tool.call / agent.spawn / vcs.isolate / turn.complete / classic.Stop / ui.open /
                            ui.close / ui.render（Pane・フッター右側のモードラベル SessionMode））
hooks/core/run.ts           git / gh を $.process.run で実行（失敗は短いエラー文に）
hooks/core/repo.ts          git リポジトリ／GitHub origin／gh ログインの判定
hooks/core/issue.ts         対応中 issue 番号の検出と保存（$.store、キーは active-issue:<owner/name>:<branch>）
hooks/core/refresh.ts       取得して $.state に書く
hooks/core/state.ts         $.state の定義と読み書き、イベントを各 feature の reducer に通す
hooks/core/events.ts        エンジンのイベントを reducer に渡す形（CockpitEvents）に変換・切り詰める
hooks/core/feature.ts       セクション（feature）の型
hooks/features/              セクション本体（session / turn / tasks / branch / files / commits / worktrees / pr /
                            checks / agents / permissions / issue）
hooks/features/index.ts     セクションの一覧（表示順）
hooks/view/pane.tsx         $.state を読んで描画
hooks/view/layout.ts        配置（行と左右 2 列・狭いときのタブ）
tests/                      claude plugin test のテスト
```

セクションを足すときは `hooks/features/` に `Feature` を実装し、`hooks/features/index.ts` の `FEATURES` に加えます。

- `collect(ctx)`：定期取得。`ctx.run(argv)` で git / gh を実行する。`ctx.activeIssue` は対応中の issue 番号。例外を投げるとそのセクションだけにエラーを表示します。
- `reduce['<event>'](prev, e, now)`：イベントから状態を組み立てる純関数（tool.call などを購読するとき）。
  結果は feature ごとに `$.state` に保存されます。1 つの reducer が例外を投げても、その feature が今回のイベントを
  取りこぼすだけで、他の feature とツール呼び出しなど本体には影響しません。
  新しいイベントを購読するときは、`CockpitEvents`（`core/feature.ts`）と `register.tsx` の `applyEvent` 呼び出しに足します。

購読できるイベント（`CockpitEvents`。値は JSON にできる形で、長い文字列は 4000 字で切り詰め済み。`agentId` はサブエージェントの id、メインのループなら `null`）：

| イベント | いつ | 主な値 |
| --- | --- | --- |
| `turn.start` | ターンの開始（メイン・サブエージェント） | `turnId`, `agentId`, `text` |
| `turn.complete` | ターンの終了（メイン・サブエージェント） | エンジンの `TurnCompleteInput`（`answer` は切り詰め済み、`usage` など） |
| `tool.check` | 権限チェックの判定 | `tool`, `toolUseId`, `agentId`, `input`, `decision`（allow / ask / deny）, `reason`, `rule` |
| `tool.call` | ツールの実行後 | `tool`, `toolUseId`, `agentId`, `input`（ツールの引数）, `outcome`（ok / error / denied）, `text`, `tail`（text を切り詰めたときの末尾）, `result` |
| `agent.start` | サブエージェントの起動（再開を含む） | `agentId`, `subagentType`, `description`, `prompt`, `model`, `parentAgentId`, `toolUseId`, `isResume` ほか |
| `agent.usage` | サブエージェントのツール呼び出し後・終了時 | `agentId`, `model`, `tokens`, `contextWindow`（`$.agent.list()` の値） |
| `agent.end` | サブエージェントの終了（その `turn.complete`） | `agentId`, `ok`, `reason`, `answer`, `durationMs` |
| `vcs.isolate` | 作業用コピー（ワークツリー）の作成 | `name`, `from`, `for`, `agentId`, `path`, `vcs`, `branch`, `denied` |

`tool.check` の `ask` のあとに人が承認したか拒否したかは届きません（承認されればその `toolUseId` の `tool.call` が続きます）。
- `render(ui, { data, local, viewState, setViewState }, view)`：本文の描画（見出しは本体が描く）。`null` を返すとセクションごと表示しません。
  折りたたみや選択中の行など表示上の状態は `viewState` に置き、Button の `onPress` から `setViewState(prev => next)` で書き換えます。

`claude plugin validate` の決まりで、`$` は呼び出し箇所で `$.noun.event(...)` と書く必要があり、feature には渡せません。
`$.state` の atom も、読み書きするファイル（`core/state.ts`）の中で定義します。
