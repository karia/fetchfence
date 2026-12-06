# httpgate

A GET-only HTTP/HTTPS CLI for agents. It writes the original response bytes to
stdout, decompressing Content-Encoding, and checks every destination against a
hostname allowlist, including redirects. It does not convert HTML or execute JS.

## Install

With [mise](https://mise.jdx.dev/) installed, build from this checkout:

```sh
mise install
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm build
mise exec -- node dist/cli.js --help
```

The examples use `httpgate` as shorthand for `mise exec -- node dist/cli.js`
from this checkout. Node.js 24 is required. The package declares a `httpgate` bin entry.

## Usage

```sh
httpgate config allow example.com
httpgate config allow '*.example.com'
httpgate config show
httpgate config check https://example.com/
httpgate fetch https://example.com/ > page.html
httpgate fetch --include --header 'Accept:text/html' --timeout 10 \
  --max-bytes 100000 --max-redirects 3 https://example.com/ 2> headers.txt
httpgate config deny '*.example.com'
```

Humans should manage the allowlist. Give agents access only to `fetch` and
`config check`; allowing agents to run `config allow` defeats the restriction.
Each command's `--help` explains its output, exit codes, and examples.

## Allowlist and configuration

`example.com` matches only that host; `*.example.com` matches all its subdomains,
but not the base host. Register both to allow both. Only a complete first label
may be `*`. IP literals require exact entries; wildcards never match IPs.
Hostnames normalize to lowercase/Punycode with the trailing dot removed.
Ports are unrestricted; DNS rebinding protection is outside the scope.

Config is JSON, for example `{"allow":["example.com","*.example.com"]}`. The
first applicable path is `HTTPGATE_CONFIG`, then
`$XDG_CONFIG_HOME/httpgate/config.json`, then `~/.config/httpgate/config.json`.
A missing file means an empty allowlist, which denies all requests.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | 2xx response, successful config operation, or help |
| 2 | Invalid arguments or configuration; missing subcommand |
| 3 | Non-2xx response; body still written to stdout |
| 4 | Host denied by allowlist |
| 5 | Network, TLS, timeout, or redirect-limit error |
| 6 | Decompressed body exceeded `--max-bytes`; output is partial |

Defaults: 30 seconds total, 5,000,000 decompressed bytes, 5 redirects. Failures
produce a one-line stderr reason. `--include` also writes status and headers to
stderr for each response. See [docs/design.md](docs/design.md) for the design.
