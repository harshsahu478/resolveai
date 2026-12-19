# Supabase local stack (ResolveAI)

Auth, its API gateway, the mail catcher (Mailpit) and the stack's own PostgreSQL, for local development of the Supabase Auth adapter (M2-5, ARCHITECTURE §15.1). ResolveAI's own tables stay in the WSL PostgreSQL on port 5433; the stack's database holds only the `auth` schema.

## Start and stop (from the repo root, inside WSL)

In a new Ubuntu terminal run `sudo -iu $USER` first, so the docker group is active.

```sh
supabase start -x realtime,storage-api,imgproxy,postgrest,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
supabase status        # URLs; `-o env` prints keys, so don't paste its output anywhere
supabase stop          # keeps data; `supabase stop --no-backup` deletes the stack's database volume
```

Ports: 54321 (API gateway), 54322 (stack database), 54324 (Mailpit, where the confirmation emails arrive). The first start downloads about 3 GB and took 5.5 minutes. The four containers use about 210 MiB when idle. Running `pnpm check` alongside kept more than 4.8 GiB free inside WSL, but the Windows host dipped to about 430 MiB free, so close other heavy programs.

## Using it

For the local stack, `SUPABASE_URL` must be exactly `http://127.0.0.1:54321` (the token issuer check compares it verbatim, so `localhost` fails). Export it and the publishable key in your own shell for the real-stack tests; never write either to a committed file. CI sets neither and never starts this stack.

## The signing key

`signing_keys.json` is the stack's private ES256 JWT signing key, created with `supabase gen signing-key --algorithm ES256 --append`. It is git-ignored (`supabase/.gitignore`). Never open, print or commit it. If you delete it, generate a new one. On `/mnt/d` (NTFS) Linux file modes are emulated, so the `0600` mode the CLI sets may not be kept. The key only signs tokens for your local stack, but treat it as a secret anyway.

## Network exposure

The CLI binds 54321, 54322 and 54324 to all addresses. Under WSL2's default NAT networking they are reachable only from the Windows host. If you switch WSL to mirrored networking or open the firewall, the stack becomes reachable from your network: stop it first.

## Settings worth knowing

Email confirmation is on and the link expires after 24 h (`otp_expiry` 86400). The local rate limits are raised so tests can run; do not copy them to a hosted project. Anonymous sign-ins stay off. The confirmation email template is `templates/confirmation.html`.

## Undoing the install

Run `supabase stop --no-backup`, then remove the packages you installed yourself (the Supabase CLI `.deb` and Docker Engine from Docker's apt repository) and delete `supabase/signing_keys.json`.
