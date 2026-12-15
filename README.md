# claude-cockpit

Claude Code の mod「cockpit」。ブランチ・変更ファイル・コミット・PR/CI・対応中の issue と、
セッション情報・サブエージェント・権限・ターン・作業計画・テスト結果を 1 つのペインにまとめて表示します。
CLI（ターミナル）と Claude Desktop の Code タブ（Windows ローカルセッション）の両方で描画できる要素だけを使っています。

> 実装済み：基盤（#1）、ブランチ（#2）、変更ファイル（#3、Claude の編集印を除く）、コミット（#4）、PR / CI（#5）、対応中 issue の判定（#6）、セッション情報（#8）。
> 残りのセクションは issue #7〜#13 で追加していきます。進捗は #16 を参照。

## コマンド

| コマンド | 動作 |
| --- | --- |
| `/cockpit` | ペインを開く／閉じる |
| `/cockpit refresh` | 今すぐ再取得 |
| `/cockpit issue <番号>` | 対応中の issue を指定（`#123` も可） |
| `/cockpit issue clear` | 対応中の issue を解除 |
| `/cockpit issue` | 対応中の issue を表示 |

## 表示条件と更新タイミング

- 作業ディレクトリが git リポジトリで、`origin` が GitHub のときだけ git/GitHub 系のセクションを表示します。
  それ以外のフォルダでは「git/GitHub リポジトリではありません」と 1 行表示します。
- `gh` に未ログインのときは「gh auth login が必要」と表示します。
- セッション情報（モデル・effort・権限モード・コンテキスト・利用制限）はリポジトリの外でも表示します。
  コンテキストは自動圧縮が始まる位置を 100% とします。effort は直近のターンの値（ターン前は settings の `effortLevel`）。
  ターミナルでは、ペインが開いている間フッターのモード表示（`SessionMode`）を消し、閉じると戻します。
- 取得するタイミング：ペインを開いたとき、各ターンの終了時、2 分ごと（ペインを閉じている間は取得しない）、`/cockpit refresh`。
- プロンプトに `#123` があれば、最初の番号を「対応中の issue」としてリポジトリ + ブランチごとに保存します
  （プロンプトは変更しません。保存した番号はセッションを開き直しても残ります）。
- `git` / `gh` はローカルのコマンドとして実行します。外部への通信は `gh` 経由の GitHub API だけです。

## 必要なもの

- Claude Code 2.1.348 以降
- `git`、`gh`（GitHub CLI、`gh auth login` 済み）が PATH にあること
  - Desktop（Windows ローカルセッション）で使う場合は、Windows 側の PATH に必要です。

## 開発

```sh
# このフォルダを読み込んで起動（保存すると再読み込みされる）
claude --plugin-dir /path/to/claude-cockpit

# 検証とテスト
claude plugin validate .
claude plugin test .
```

### 構成（イベント → 状態 → 描画）

```
.claude-plugin/plugin.json  マニフェスト（name: cockpit）
types/index.d.ts            $.state の契約
hooks/register.tsx          イベントの登録（session.start / command.run / prompt.submit / turn.complete / ui.render）
hooks/core/run.ts           git / gh を $.process.run で実行（失敗は短いエラー文に）
hooks/core/repo.ts          git リポジトリ／GitHub origin／gh ログインの判定
hooks/core/issue.ts         対応中 issue 番号の検出と保存（$.store、キーは active-issue:<owner/name>:<branch>）
hooks/core/refresh.ts       取得して $.state に書く
hooks/core/state.ts         $.state の定義と読み書き、イベントを各 feature の reducer に通す
hooks/core/feature.ts       セクション（feature）の型
hooks/features/              セクション本体（session / branch / files / commits / pr / issue）
hooks/features/index.ts     セクションの一覧（表示順）
hooks/view/pane.tsx         $.state を読んで描画
tests/                      claude plugin test のテスト
```

セクションを足すときは `hooks/features/` に `Feature` を実装し、`hooks/features/index.ts` の `FEATURES` に加えます。

- `collect(ctx)`：定期取得。`ctx.run(argv)` で git / gh を実行する。`ctx.activeIssue` は対応中の issue 番号。例外を投げるとそのセクションだけにエラーを表示します。
- `reduce['<event>'](prev, e, now)`：イベントから状態を組み立てる純関数（tool.call などを購読するとき）。
  新しいイベントを購読するときは、`CockpitEvents` と `register.tsx` の `applyEvent` 呼び出しに足します。
- `render(ui, { data, local, viewState, setViewState }, view)`：本文の描画（見出しは本体が描く）。`null` を返すとセクションごと表示しません。
  折りたたみや選択中の行など表示上の状態は `viewState` に置き、Button の `onPress` から `setViewState(prev => next)` で書き換えます。

`claude plugin validate` の決まりで、`$` は呼び出し箇所で `$.noun.event(...)` と書く必要があり、feature には渡せません。
`$.state` の atom も、読み書きするファイル（`core/state.ts`）の中で定義します。
