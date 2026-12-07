# Changelog

## 1.0.1 — 2026-12-07
- Shorter action description (the GitHub Marketplace allows fewer than 125 characters).

## 1.0.0 — 2026-12-07
- First release: create a server for a job (wait for running and SSH, outputs id, ip, login, password), delete it in the post step even when the job fails or is cancelled, `action: delete` for servers kept between jobs.
