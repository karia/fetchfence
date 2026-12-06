# LLMエージェント向けHTTPクライアント 設計

## 概要

LLMエージェントがWebページを取得するためのCLIを作る。指定したURLの内容を加工せずに標準出力へ書き出し、通信先は許可リストに載ったFQDNだけに制限する。

- 実装はTypeScript、パッケージ管理はpnpmとする。

## 目的

- エージェントがHTTP/HTTPSでコンテンツを取得し、生のHTMLのまま受け取れる。
- 通信先を許可リスト方式で制限できる。許可リストはワイルドカードを含むFQDNで書ける。
- エージェントが`--help`の出力だけを読んで、使い方と結果の判定方法を理解できる。

## 対象外

- HTMLのMarkdown変換、本文抽出、JavaScriptの実行。
- GET以外のHTTPメソッド、リクエストボディの送信。
- DNSリバインディング対策。許可判定はホスト名で行い、名前解決の結果は検証しない。

## コマンド体系

サブコマンドを必須とする。サブコマンドなしで実行した場合は全体のhelpを表示し、終了コード2で終わる。

### サブコマンド一覧

| コマンド | 動作 |
|---|---|
| `fetchfence fetch <url>` | URLの内容を取得し、レスポンスボディを標準出力へ書き出す |
| `fetchfence config show` | 有効な設定ファイルのパスと許可リストを表示する |
| `fetchfence config allow <pattern>` | 許可リストにパターンを追加する |
| `fetchfence config deny <pattern>` | 許可リストからパターンを削除する |
| `fetchfence config check <url>` | URLが許可されるかを、通信せずに判定する |

### fetch

```console
$ fetchfence fetch https://example.com/
<!doctype html>
<html>
...
```

- レスポンスボディはバイト列のまま標準出力へ書き出す。文字コード変換やHTMLの整形はしない。
  - `Content-Encoding`（gzip等）の展開だけは行う。
- ステータス行とレスポンスヘッダーは、`--include`を指定したときだけ標準エラー出力へ書き出す。標準出力をボディだけに保ち、パイプで扱いやすくするため。

#### fetchのオプション

| オプション | 既定値 | 内容 |
|---|---|---|
| `--include` | 無効 | ステータス行とレスポンスヘッダーを標準エラー出力へ書き出す |
| `--header <name:value>` | なし | リクエストヘッダーを追加する。複数回指定できる |
| `--timeout <秒>` | 30 | 接続から受信完了までの制限時間 |
| `--max-bytes <バイト数>` | 5000000 | 受信するボディの上限。超えた時点で打ち切る |
| `--max-redirects <回数>` | 5 | リダイレクトを追う回数の上限 |

`--max-bytes`は、巨大なレスポンスでエージェントのコンテキストを使い切らないための上限である。

### 終了コード

エージェントが標準エラー出力の文言を解釈しなくても結果を判定できるよう、失敗の種類ごとに終了コードを分ける。

| 終了コード | 意味 |
|---|---|
| 0 | 2xxのレスポンスを受信した |
| 2 | 引数が不正 |
| 3 | 2xx以外のレスポンスを受信した。ボディは標準出力へ書き出す |
| 4 | 許可リストにないホストへの通信を拒否した |
| 5 | 名前解決・接続・TLS・タイムアウトのいずれかで失敗した |
| 6 | `--max-bytes`を超えた |

失敗時は、標準エラー出力に1行で理由を書く（例：`denied: host "evil.example.net" is not in allowlist`）。

## 許可リスト

### パターンの書式

| パターン | 一致するホスト | 一致しないホスト |
|---|---|---|
| `example.com` | `example.com` | `www.example.com` |
| `*.example.com` | `www.example.com`、`a.b.example.com` | `example.com` |

- `*`はパターンの先頭ラベルにだけ置ける。`www.*.com`や`*`単独はエラーとする。
- `example.com`とそのサブドメインの両方を許可するときは、2つのパターンを登録する。
- 比較の前に、ホスト名を小文字化し、末尾のドットを除き、国際化ドメイン名をPunycodeに変換する。変換はWHATWG URLパーサー（Node.jsの`URL`）に任せる。
- IPアドレスのホストは、IPアドレスそのものが登録されているときだけ許可する。ワイルドカードはIPアドレスに一致しない。

### 判定のタイミング

- 最初のURLに加え、リダイレクト先のURLも1回ごとに判定する。リダイレクトは自動追従させず、`fetch`の`redirect: "manual"`で受けて自前で追う。
- 許可するスキームは`http`と`https`だけとする。
- 許可リストが空の場合は、すべての通信を拒否する。

> [!IMPORTANT]
> エージェントが自分で許可リストを広げられると制限の意味がなくなる。エージェントには`fetch`と`config check`だけを使わせ、`config allow`は人間が実行する運用を前提とする。

## 設定ファイル

JSON形式とする。

```json
{
  "allow": ["example.com", "*.github.com"]
}
```

| 優先順位 | 置き場所 |
|---|---|
| 1 | 環境変数`FETCHFENCE_CONFIG`で指定したパス |
| 2 | `$XDG_CONFIG_HOME/fetchfence/config.json` |
| 3 | `~/.config/fetchfence/config.json` |

設定ファイルが存在しない場合は、許可リストが空とみなす。

## help

各サブコマンドの`--help`には、エージェントが判断に使う情報を必ず含める。

- 何をするコマンドか、何をしないか
- 標準出力と標準エラー出力にそれぞれ何が出るか
- 終了コードの一覧
- 実行例

`fetch --help`の出力例を示す。

```text
Usage: fetchfence fetch [options] <url>

Fetch a URL over HTTP/HTTPS and write the raw response body to stdout.
The body is not converted or summarized. Only hosts in the allowlist
can be reached; redirects are checked against the allowlist too.

Output:
  stdout  raw response body
  stderr  error message, and status/headers when --include is given

Exit codes:
  0  2xx response
  2  invalid arguments
  3  non-2xx response (body is still written to stdout)
  4  host not in allowlist (run `fetchfence config check <url>` to test)
  5  network, TLS, or timeout error
  6  response exceeded --max-bytes

Options:
  --include                 write status line and headers to stderr
  --header <name:value>     add a request header (repeatable)
  --timeout <seconds>       total time limit (default: 30)
  --max-bytes <n>           max body size (default: 5000000)
  --max-redirects <n>       max redirects to follow (default: 5)

Examples:
  fetchfence fetch https://example.com/
  fetchfence fetch --include https://example.com/ 2>headers.txt
```

helpの文面は英語とする。エージェントが読む前提で、多くのモデルで解釈が安定するため。

## 実装方針

### 技術選定

| 用途 | 採用するもの |
|---|---|
| ランタイム | Node.js 24 |
| HTTP通信 | Node.js組み込みの`fetch` |
| 引数解析とhelp生成 | commander |
| テスト | Node.js組み込みのテストランナー（`node --test`） |
| ビルド | `tsc` |

- 依存パッケージはcommanderだけとする。Node.js組み込みの`util.parseArgs`はサブコマンドとhelp生成を持たないため、commanderを使う。
- 実行環境はmiseで固定する。

### ディレクトリ構成

```text
src/
  cli.ts        commanderの定義とサブコマンドの振り分け
  fetch.ts      リダイレクト追従、上限チェック、出力
  allowlist.ts  パターンの検証とホストの判定
  config.ts     設定ファイルの探索と読み書き
test/
  allowlist.test.ts
  fetch.test.ts
```

### テスト

- `allowlist.test.ts`：パターン書式の表に挙げた一致・不一致、IPアドレス、大文字小文字、末尾ドット、国際化ドメイン名を確かめる。
- `fetch.test.ts`：`node:http`でローカルサーバーを立て、許可されないホストへのリダイレクトが終了コード4で止まること、`--max-bytes`の打ち切り、終了コードの対応を確かめる。

## 未決事項

- 許可リストでポート番号を制限するか。現状はホスト名だけで判定し、ポートは問わない。
- npmへ公開するか、手元でのビルドに留めるか
