# Neckrez server for GitHub Actions

[![tests](https://github.com/Sauberr/neckrez-action/actions/workflows/test.yml/badge.svg)](https://github.com/Sauberr/neckrez-action/actions/workflows/test.yml)

Creates a real server on [Neckrez](https://neckrez.tech) for one CI job and deletes it when the job ends. The server is deleted even if the job fails or is cancelled. It is billed by the hour from your prepaid balance, which you top up with crypto.

Use it for integration tests on a real VM, deploy previews, load tests, GPU jobs, or anything that a GitHub-hosted runner can't do.

## Usage

1. Create an API key at [neckrez.tech/dashboard/api-keys](https://neckrez.tech/dashboard/api-keys) with the **deploy** and **destroy** permissions.
2. Save it as a repository secret, for example `NECKREZ_API_KEY`.
3. Add the step:

```yaml
jobs:
  e2e:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - id: server
        uses: Sauberr/neckrez-action@v1
        with:
          api-key: ${{ secrets.NECKREZ_API_KEY }}
          plan: quark          # 1 vCPU, 1 GB
          location: AMS
          ssh-public-key: ${{ secrets.CI_SSH_PUBLIC_KEY }}

      - name: Test against the server
        run: |
          echo "${{ secrets.CI_SSH_PRIVATE_KEY }}" > key && chmod 600 key
          ssh -i key -o StrictHostKeyChecking=accept-new root@${{ steps.server.outputs.ip }} 'uname -a'

      # Nothing else to do: the server is deleted after the job.
```

The step finishes when the server is running and SSH accepts connections, usually within about a minute. Bare metal can take up to 30 minutes, so set `timeout-minutes` higher for it.

Without `ssh-public-key`, the action sets a random root password. It is masked in the logs and available as `steps.server.outputs.password`.

## Inputs

| Input | Default | What it does |
|---|---|---|
| `api-key` | required | Neckrez API key, from a secret |
| `plan` | `quark` | Plan id. List them with `neckrez plans` or at [neckrez.tech/api/meta](https://neckrez.tech/api/meta) |
| `location` | `AMS` | Location code |
| `provider` | `vultr` | `vultr`, `digitalocean`, `linode`, `hetzner` or `ncloud` (Neckrez Cloud) |
| `os` / `os-version` | `ubuntu` / `24.04` | The version can be a loose match |
| `app` | | Marketplace app, for example `docker` |
| `name` | `ci-<repo>-<run id>` | Server name |
| `ssh-public-key` | | Key to log in with |
| `root-password` | generated | Used when no SSH key is given. 12 to 72 characters |
| `cloud-init` / `cloud-init-file` | | User data. It replaces the default first-boot script, so put SSH keys inside it |
| `wait` | `true` | Wait until the server is running |
| `wait-for-ssh` | `true` | Also wait until `ssh-port` (22) accepts connections |
| `timeout-minutes` | `15` | Stop waiting after this many minutes. The server is still deleted at the end of the job |
| `delete-on-finish` | `true` | Delete the server when the job ends |
| `action` | `create` | `delete` removes the server given in `server-id` |

## Outputs

`id`, `name`, `ip`, `ipv6`, `login`, `password` (only when the action set one), `status`.

## Keep a server between jobs

```yaml
      - id: server
        uses: Sauberr/neckrez-action@v1
        with:
          api-key: ${{ secrets.NECKREZ_API_KEY }}
          delete-on-finish: false
    outputs:
      id: ${{ steps.server.outputs.id }}

  # ... later job
      - uses: Sauberr/neckrez-action@v1
        with:
          api-key: ${{ secrets.NECKREZ_API_KEY }}
          action: delete
          server-id: ${{ needs.setup.outputs.id }}
```

## GPU job

```yaml
      - id: gpu
        uses: Sauberr/neckrez-action@v1
        with:
          api-key: ${{ secrets.NECKREZ_API_KEY }}
          plan: vcg-a16-6c-60g-16vram   # NVIDIA A16 16 GB, about $0.66 an hour
          location: FRA
          ssh-public-key: ${{ secrets.CI_SSH_PUBLIC_KEY }}
          timeout-minutes: 30
```

## Cost

Servers are billed in whole hours from your Neckrez balance. A job that uses the smallest plan for 10 minutes costs one hour of that plan, about $0.014. If the balance doesn't cover the first hour, the step fails with a clear message and nothing is created.

## Related

- [neckrez-cli](https://github.com/Sauberr/neckrez-cli), [Python SDK](https://pypi.org/project/neckrez/), [JavaScript SDK](https://www.npmjs.com/package/neckrez)
- [Terraform / OpenTofu provider](https://search.opentofu.org/provider/sauberr/neckrez/latest)
- All tools: [neckrez.tech/docs/sdk](https://neckrez.tech/docs/sdk)

## License

MIT
