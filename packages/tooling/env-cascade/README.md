# @commandagi/secrets

A repository's secrets live in gitignored env files (the cascade). This package pushes them to their stores
(Cloudflare Workers, GitHub environments and a repository's own GitHub secrets), checks by name that every store
holds what the files say, and renames keys in the files. It never prints a value. It also has the service-account
rules that CommandAGI's platform uses, as a pure module that runs in a Worker and in Node.

```
npm install --save-dev @commandagi/secrets
```

## commands

```
npx commandagi-secrets push [<store>] <env>             what would be sent (a dry run)
npx commandagi-secrets push [<store>] <env> --apply     send it
npx commandagi-secrets push <store> <env> --apply --withdraw OLD_NAME,…
npx commandagi-secrets drift [<env>] [--allow-unpushed] [--withdrawing NAME,…] [--json]
npx commandagi-secrets rename <map file> [--apply | --names]
```

- **push** sends what the store receives: the store's files resolved, each service account folded into one binding,
  and, for a Worker that declares its `Env`, only the names that interface declares. A line no code reads is listed
  and not sent. `local` writes the Worker's `.dev.vars` file instead. A store keeps a name that it is not given, so
  `--withdraw` deletes named live secrets that the store no longer receives. `--prune` deletes the live names that the
  Worker's code does not declare.
- **drift** compares each store's live names with the cascade: UNTRACKED (only on the store: unrecoverable if lost),
  UNREAD (on the store, but no code reads it), UNPUSHED (in the files, not on the store), UNDECLARED (two accounts of
  one service and no registry row). Any of these fails. A store that it cannot reach fails too: "not examined" never
  reads as "passed". Values cannot be compared: a Worker never gives a secret back.
- **rename** renames keys in every `.env*` file in the cascade folder. Each value, comment, quote and line ending stays
  byte for byte. `--names` prints the old names for `push --withdraw`.

## the routing file

The commands read `secrets.routing.mjs`, the nearest one from the current folder up (or `--routing <file>`). Its
default export says which file feeds which store:

```js
export default {
  root: 'cloud',                       // where the env files are, from this file's folder
  rootEnv: 'MY_ENV_ROOT',              // a variable that names another folder (a worktree, a test)
  registry: 'infra/services/accounts.csv',
  store: 'api',                        // what `push <env>` means
  workers: {
    api: {
      dir: 'cloud',                    // where wrangler runs
      target: 'name',                  // address the script by --name (default: the config's --env)
      declares: 'src/env.d.ts',        // send only the names its Env declares
      localFile: 'cloud/.dev.vars',
      required: true,                  // a checkout without these files is refused, not read as empty
      files: { local: ['.env.local'], dev: ['.env.dev'], prod: ['.env.prod'] },
      envs: { dev: { script: 'api-dev' }, prod: { script: 'api' } },
    },
  },
  github: { envs: { repo: null }, files: { repo: ['.env.gh'] } },   // null: the repository's own secrets
  check: (store, { env }) => [],       // refusals before anything is sent
};
```

Without `files`, a worker reads `.env` (when `sharedBase`), `.env.<worker>` and `.env.<worker>.<env>`. Other fields:
`take` (keys taken from another worker's files for the same env), `groups` (a family of lines sent as one JSON
object), `keys` (secrets read from key files), `cloudflare.token` and `github.token` (`[file, key]` of the cascade
that holds the CLI's token), `wrangler: 'pnpm'`. The types are in `dist/index.d.ts`.

## service accounts

```js
import { parseSecretName, accountsOfBindings, chooseAccount, runWithAccounts, signalOf } from '@commandagi/secrets/services';
```

A third party's credential is one line per field, `SVC__<SERVICE>__<ACCOUNT>__<FIELD>`. A Worker receives one binding
per account, `SVC__<SERVICE>__<ACCOUNT>`, a JSON object of its fields and its registry row. The registry
(`service,account,priority,purposes,entity,limits,enabled,note`) orders the accounts of a service. `chooseAccount`
picks the account for a call; `runWithAccounts` moves to the next account when a provider limits or refuses one (a
call that is not repeatable never moves); `signalOf` reads that from the provider's answer. The module uses no Node API.

## source

This package is built from the CommandAGI monorepo (`packages/tooling/env-cascade`, and the ontology module
`packages/domain/world/services.js` bundled in). CommandAGI's own `env-push`, drift check and rename are this code on
CommandAGI's routing. MIT.
