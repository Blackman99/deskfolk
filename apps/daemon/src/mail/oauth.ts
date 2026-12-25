/**
 * OAuth 2.0 + PKCE loopback authorization flow & in-memory Access Token manager
 * for Gmail (`oauth_google`) and Outlook / Microsoft 365 (`oauth_microsoft`) (ADR 0125).
 * Only refresh tokens are persisted in Keychain (`mail-auth:<accountId>`); access tokens stay in RAM.
 */
import { createHash, randomBytes } from "node:crypto";
import type { MailAuthKind } from "@real-bot/protocol";
import { ulid } from "../ids";

export type OAuthProviderConfig = {
  authEndpoint: string;
  tokenEndpoint: string;
  scopes: string[];
  defaultClientId: string;
  defaultClientSecret: string;
};

export const OAUTH_PROVIDERS: Record<"oauth_google" | "oauth_microsoft", OAuthProviderConfig> = {
  oauth_google: {
    authEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    scopes: ["openid", "email", "profile", "https://mail.google.com/"],
    defaultClientId: process.env.DESKFOLK_GOOGLE_MAIL_CLIENT_ID ?? "",
    defaultClientSecret: process.env.DESKFOLK_GOOGLE_MAIL_CLIENT_SECRET ?? "",
  },
  oauth_microsoft: {
    authEndpoint: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenEndpoint: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scopes: [
      "offline_access",
      "https://outlook.office.com/IMAP.AccessAsUser.All",
      "https://outlook.office.com/SMTP.Send",
      "openid",
      "email",
    ],
    defaultClientId: process.env.DESKFOLK_MICROSOFT_MAIL_CLIENT_ID ?? "",
    defaultClientSecret: process.env.DESKFOLK_MICROSOFT_MAIL_CLIENT_SECRET ?? "",
  },
};

export function envOAuthDefaults(provider: "oauth_google" | "oauth_microsoft"): { clientId: string; clientSecret: string } {
  if (provider === "oauth_google") {
    return {
      clientId: (process.env.DESKFOLK_GOOGLE_MAIL_CLIENT_ID ?? OAUTH_PROVIDERS.oauth_google.defaultClientId).trim(),
      clientSecret: (process.env.DESKFOLK_GOOGLE_MAIL_CLIENT_SECRET ?? OAUTH_PROVIDERS.oauth_google.defaultClientSecret).trim(),
    };
  }
  return {
    clientId: (process.env.DESKFOLK_MICROSOFT_MAIL_CLIENT_ID ?? OAUTH_PROVIDERS.oauth_microsoft.defaultClientId).trim(),
    clientSecret: (process.env.DESKFOLK_MICROSOFT_MAIL_CLIENT_SECRET ?? OAUTH_PROVIDERS.oauth_microsoft.defaultClientSecret).trim(),
  };
}

export type StoredOAuthCredential = {
  kind: "oauth";
  refresh_token: string;
  client_id: string;
  client_secret?: string;
};

export type PendingOAuthFlow = {
  id: string;
  provider: "oauth_google" | "oauth_microsoft";
  status: "pending" | "completed" | "failed";
  authUrl: string;
  clientId: string;
  email?: string;
  name?: string;
  credentialJson?: string;
  error?: string;
  expiresAt: number;
};

function base64Url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = base64Url(randomBytes(32));
  const challenge = base64Url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export function parseOAuthCredential(raw: string): StoredOAuthCredential | null {
  try {
    const parsed = JSON.parse(raw) as Partial<StoredOAuthCredential> | null;
    if (parsed?.kind === "oauth" && typeof parsed.refresh_token === "string" && parsed.refresh_token.length > 0) {
      return {
        kind: "oauth",
        refresh_token: parsed.refresh_token,
        client_id: typeof parsed.client_id === "string" ? parsed.client_id : "",
        ...(typeof parsed.client_secret === "string" ? { client_secret: parsed.client_secret } : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

/** In-memory Access Token cache keyed by accountId (never persisted to Keychain). */
export class OAuthAccessTokenCache {
  private readonly cache = new Map<string, { token: string; expiresAt: number }>();

  clear(accountId: string): void {
    this.cache.delete(accountId);
  }

  async resolveAccessToken(
    accountId: string,
    authKind: MailAuthKind,
    rawCredential: string,
    overrideClientId?: string | null,
    onRefreshTokenRotated?: (accountId: string, newCredentialJson: string) => void | Promise<void>,
  ): Promise<string> {
    if (authKind === "password") return rawCredential;
    const hit = this.cache.get(accountId);
    if (hit && hit.expiresAt > Date.now() + 5 * 60_000) return hit.token;

    const stored = parseOAuthCredential(rawCredential);
    if (!stored) {
      // Allow tests / advanced setups to pass a direct bearer token string if not JSON.
      return rawCredential;
    }
    const cfg = OAUTH_PROVIDERS[authKind];
    const clientId = overrideClientId?.trim() || stored.client_id || cfg.defaultClientId;
    if (!clientId) throw new Error(`OAuth client_id is required for ${authKind}`);

    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: stored.refresh_token,
      client_id: clientId,
    });
    if (stored.client_secret) body.set("client_secret", stored.client_secret);

    const res = await fetch(cfg.tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    if (!res.ok || !data.access_token) {
      throw new Error(`OAuth token refresh failed: ${data.error_description ?? data.error ?? res.status}`);
    }
    if (data.refresh_token && data.refresh_token !== stored.refresh_token && onRefreshTokenRotated) {
      const updated: StoredOAuthCredential = {
        ...stored,
        refresh_token: data.refresh_token,
      };
      await onRefreshTokenRotated(accountId, JSON.stringify(updated));
    }
    const ttlMs = Math.max(60, Number(data.expires_in ?? 3600)) * 1000;
    this.cache.set(accountId, { token: data.access_token, expiresAt: Date.now() + ttlMs });
    return data.access_token;
  }
}

/** Manages ephemeral loopback HTTP servers for system-browser PKCE OAuth login flows. */
export class MailOAuthFlowManager {
  private readonly flows = new Map<string, PendingOAuthFlow>();
  private readonly servers = new Map<string, ReturnType<typeof Bun.serve>>();

  start(input: {
    provider: "oauth_google" | "oauth_microsoft";
    clientId?: string;
    clientSecret?: string;
    loginHint?: string;
  }): PendingOAuthFlow {
    const cfg = OAUTH_PROVIDERS[input.provider];
    const envDefaults = envOAuthDefaults(input.provider);
    const clientId = input.clientId?.trim() || envDefaults.clientId;
    const clientSecret = input.clientSecret?.trim() || envDefaults.clientSecret;
    if (!clientId) {
      throw new Error(
        `No OAuth Client ID configured for ${input.provider}. Configure Google OAuth credentials in Settings > Mail or set DESKFOLK_*_MAIL_CLIENT_ID.`,
      );
    }

    const id = ulid();
    const state = base64Url(randomBytes(24));
    const { verifier, challenge } = createPkcePair();
    const expiresAt = Date.now() + 5 * 60_000;

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (req) => {
        const url = new URL(req.url);
        if (url.pathname !== "/oauth/callback") return new Response("Not Found", { status: 404 });
        const returnedState = url.searchParams.get("state");
        const code = url.searchParams.get("code");
        const err = url.searchParams.get("error");
        const flow = this.flows.get(id);
        if (!flow || returnedState !== state) {
          return new Response("Invalid OAuth state", { status: 400 });
        }
        if (err || !code) {
          flow.status = "failed";
          flow.error = err ?? "Authorization cancelled";
          this.stopServer(id);
          return new Response("<html><body><h3>Deskfolk Mail sign-in cancelled. You can close this tab.</h3></body></html>", {
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        }
        try {
          const redirectUri = `http://127.0.0.1:${server.port}/oauth/callback`;
          const body = new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: redirectUri,
            client_id: clientId,
            code_verifier: verifier,
          });
          if (clientSecret) body.set("client_secret", clientSecret);
          const tokenRes = await fetch(cfg.tokenEndpoint, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: body.toString(),
          });
          const tokenData = (await tokenRes.json().catch(() => ({}))) as {
            refresh_token?: string;
            access_token?: string;
            id_token?: string;
            error?: string;
            error_description?: string;
          };
          if (!tokenRes.ok || !tokenData.refresh_token) {
            throw new Error(tokenData.error_description ?? tokenData.error ?? "No refresh_token returned");
          }
          const cred: StoredOAuthCredential = {
            kind: "oauth",
            refresh_token: tokenData.refresh_token,
            client_id: clientId,
            ...(clientSecret ? { client_secret: clientSecret } : {}),
          };
          const profile = extractProfileFromIdToken(tokenData.id_token);
          let email = profile.email ?? input.loginHint;
          let name = profile.name;
          if (!email && input.provider === "oauth_google" && tokenData.access_token) {
            const fetched = await fetchGoogleUserInfo(tokenData.access_token);
            email = fetched.email ?? email;
            name = fetched.name ?? name;
          }
          flow.credentialJson = JSON.stringify(cred);
          flow.email = email;
          flow.name = name;
          flow.status = "completed";
        } catch (exchangeErr) {
          flow.status = "failed";
          flow.error = exchangeErr instanceof Error ? exchangeErr.message : String(exchangeErr);
        } finally {
          this.stopServer(id);
        }
        return new Response(
          "<html><body style='font-family:system-ui;padding:32px'><h3>Deskfolk Mail connected.</h3><p>You can close this browser tab and return to Deskfolk.</p></body></html>",
          { headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
      },
    });

    const redirectUri = `http://127.0.0.1:${server.port}/oauth/callback`;
    const loginHint = input.loginHint?.trim();
    // Always show Google's account picker when adding another account so multi-Google users can
    // choose any signed-in profile; keep `consent` so Google reliably returns a refresh_token.
    const prompt =
      input.provider === "oauth_google" && !loginHint ? "select_account consent" : "consent";
    const authParams = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: cfg.scopes.join(" "),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      access_type: "offline",
      prompt,
    });
    if (loginHint) authParams.set("login_hint", loginHint);

    const flow: PendingOAuthFlow = {
      id,
      provider: input.provider,
      status: "pending",
      authUrl: `${cfg.authEndpoint}?${authParams.toString()}`,
      clientId,
      expiresAt,
    };
    this.flows.set(id, flow);
    this.servers.set(id, server);
    setTimeout(() => {
      const f = this.flows.get(id);
      if (f && f.status === "pending") {
        f.status = "failed";
        f.error = "OAuth authorization timed out";
      }
      this.stopServer(id);
    }, 5 * 60_000).unref();
    return flow;
  }

  get(id: string): PendingOAuthFlow | null {
    return this.flows.get(id) ?? null;
  }

  cancel(id: string): boolean {
    const flow = this.flows.get(id);
    if (!flow) return false;
    if (flow.status === "pending") {
      flow.status = "failed";
      flow.error = "Authorization cancelled";
    }
    this.stopServer(id);
    return true;
  }

  consumeCredential(id: string): string | null {
    const flow = this.flows.get(id);
    if (!flow || flow.status !== "completed" || !flow.credentialJson) return null;
    const cred = flow.credentialJson;
    flow.credentialJson = undefined;
    return cred;
  }

  private stopServer(id: string): void {
    const srv = this.servers.get(id);
    if (srv) {
      srv.stop(true);
      this.servers.delete(id);
    }
  }

  closeAll(): void {
    for (const id of this.servers.keys()) this.stopServer(id);
  }
}

export function extractProfileFromIdToken(jwt?: string): { email?: string; name?: string } {
  if (!jwt) return {};
  const parts = jwt.split(".");
  if (parts.length < 2) return {};
  try {
    const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as {
      email?: string;
      preferred_username?: string;
      name?: string;
    };
    return {
      email: payload.email ?? payload.preferred_username,
      name: payload.name,
    };
  } catch {
    return {};
  }
}

async function fetchGoogleUserInfo(accessToken: string): Promise<{ email?: string; name?: string }> {
  try {
    const res = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return {};
    const data = (await res.json()) as { email?: string; name?: string };
    return { email: data.email, name: data.name };
  } catch {
    return {};
  }
}
