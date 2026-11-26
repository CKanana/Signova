/**
 * One-time helper: obtain a Gmail API refresh token for the sending account.
 *
 * Usage (run locally, not on Render):
 *   GMAIL_CLIENT_ID=... GMAIL_CLIENT_SECRET=... npx tsx src/scripts/gmailRefreshToken.ts
 *
 * Requires a Google Cloud OAuth client of type "Desktop app" with the Gmail
 * API enabled. Open the printed URL, sign in as the sending Gmail account
 * (SMTP_USER), approve, and copy the printed GMAIL_REFRESH_TOKEN into Render.
 */
import http from "node:http";
import "dotenv/config";

const PORT = 53682;
const REDIRECT_URI = `http://127.0.0.1:${PORT}`;
const SCOPE = "https://www.googleapis.com/auth/gmail.send";

const clientId = process.env.GMAIL_CLIENT_ID?.trim();
const clientSecret = process.env.GMAIL_CLIENT_SECRET?.trim();
if (!clientId || !clientSecret) {
  console.error("Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET first (env or server/.env).");
  process.exit(1);
}

const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
authUrl.searchParams.set("client_id", clientId);
authUrl.searchParams.set("redirect_uri", REDIRECT_URI);
authUrl.searchParams.set("response_type", "code");
authUrl.searchParams.set("scope", SCOPE);
authUrl.searchParams.set("access_type", "offline");
// Force a consent screen so Google always returns a refresh token.
authUrl.searchParams.set("prompt", "consent");

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", REDIRECT_URI);
  const code = url.searchParams.get("code");
  const error = url.searchParams.get("error");
  if (!code) {
    res.writeHead(400).end(error ? `Authorization failed: ${error}` : "Missing code.");
    if (error) {
      console.error(`Authorization failed: ${error}`);
      server.close();
    }
    return;
  }

  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: REDIRECT_URI,
        grant_type: "authorization_code",
      }),
    });
    const body = (await tokenRes.json()) as { refresh_token?: string; error?: string; error_description?: string };
    if (!tokenRes.ok || !body.refresh_token) {
      throw new Error(`${body.error ?? tokenRes.status} ${body.error_description ?? "no refresh_token returned"}`);
    }
    res.writeHead(200, { "content-type": "text/plain" }).end("Done. Return to the terminal.");
    console.log("\nAdd this to Render (signova-api → Environment):\n");
    console.log(`GMAIL_REFRESH_TOKEN=${body.refresh_token}\n`);
  } catch (err) {
    res.writeHead(500).end("Token exchange failed. See the terminal.");
    console.error("Token exchange failed:", (err as Error).message);
  } finally {
    server.close();
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("Open this URL and sign in as the sending Gmail account:\n");
  console.log(authUrl.toString());
});
