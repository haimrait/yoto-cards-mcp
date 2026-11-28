# Setting up the Yoto connection

The server needs a Yoto **client ID** before anyone can sign in. It is free, takes a few
minutes, and is not a secret (it is a public ID; there is no password in it), so it is safe
to paste into a config file. Say this, because parents rightly hesitate before pasting
anything that looks like a credential.

## Get a client ID

1. Go to https://dashboard.yoto.dev and sign in with the Yoto account.
2. Create a new app. Choose a **public client** (the kind used by apps that run on your
   own device, with no client secret).
3. Add this callback URL exactly: `http://127.0.0.1:8787/callback`
4. Tick these scopes: `user:content:view`, `user:content:manage`, `user:icons:manage` and
   `offline_access`. Leave the family and player scopes off. (Ticking in the dashboard is
   not the whole story: the server also asks for each of these by name when signing in.)
5. Copy the **client ID**.

## Put it in the agent's MCP config

The server reads it from the `YOTO_CLIENT_ID` environment variable. Where it goes depends
on the app:

- **Claude Code (terminal):**
  `claude mcp add cards-for-yoto -e YOTO_CLIENT_ID=<id> -- node /absolute/path/to/dist/bin/cli.js`
- **Claude Desktop and other desktop agents:** add to the MCP servers config:
  ```json
  {
    "mcpServers": {
      "cards-for-yoto": {
        "command": "node",
        "args": ["/absolute/path/to/dist/bin/cli.js"],
        "env": { "YOTO_CLIENT_ID": "<id>" }
      }
    }
  }
  ```

Then **fully quit and reopen the app**. A new chat is not enough: MCP servers are only
started when the app starts. Until then the tools will not appear, which looks broken but
is not.

## Sign in

Call `sign_in`. The parent opens the link, logs in to Yoto and approves. A page saying
"Signed in to Yoto" means it worked; they can close it. Confirm with `account_status`.

If `sign_in` says it could not listen (usually because another copy of the server is
running and already using the callback port), the browser will end on an error page after
approving. That is expected: ask the parent to copy the whole address from the address bar
and pass it to `finish_sign_in`.

The session renews itself. The parent should only need to sign in again if they revoke
access or the server's data folder is deleted.
