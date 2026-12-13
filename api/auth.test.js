import test from "node:test";
import assert from "node:assert/strict";
import handler from "./cache.js";

function responseStub() {
  return {
    headers: {},
    statusCode: 0,
    body: "",
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(body = "") {
      this.body = body;
    }
  };
}

async function callHandler({ method = "GET", url, headers = {}, body } = {}) {
  const response = responseStub();
  await handler({ method, url, headers, body }, response);
  return response;
}

test("Discord OAuth verifies state, creates an HttpOnly session, and allows anonymous submissions", async () => {
  const env = {
    DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID,
    DISCORD_CLIENT_SECRET: process.env.DISCORD_CLIENT_SECRET,
    DISCORD_REDIRECT_URI: process.env.DISCORD_REDIRECT_URI,
    DISCORD_SESSION_SECRET: process.env.DISCORD_SESSION_SECRET
  };
  const originalFetch = globalThis.fetch;
  process.env.DISCORD_CLIENT_ID = "test-client";
  process.env.DISCORD_CLIENT_SECRET = "test-client-secret";
  process.env.DISCORD_REDIRECT_URI = "https://lyrics.adi.rest/api/auth/discord/callback";
  process.env.DISCORD_SESSION_SECRET = "test-session-secret-that-is-at-least-thirty-two-characters";

  try {
    const anonymousSubmission = await callHandler({
      method: "POST",
      url: "/api/community-lyrics",
      headers: { origin: "https://lyrics.adi.rest", host: "lyrics.adi.rest" },
      body: { track: "Song", artist: "Artist", lyrics: "" }
    });
    assert.equal(anonymousSubmission.statusCode, 400);
    assert.equal(JSON.parse(anonymousSubmission.body).error, "invalid_submission");

    const start = await callHandler({
      url: "/api/auth/discord?return_to=%2F%3Ftrack%3DSong%26artist%3DArtist"
    });
    assert.equal(start.statusCode, 302);
    const authorizationUrl = new URL(start.headers.location);
    assert.equal(authorizationUrl.origin, "https://discord.com");
    assert.equal(authorizationUrl.searchParams.get("scope"), "identify");
    assert.equal(authorizationUrl.searchParams.get("redirect_uri"), process.env.DISCORD_REDIRECT_URI);
    const state = authorizationUrl.searchParams.get("state");
    const stateCookie = String(start.headers["set-cookie"]).split(";")[0];
    assert.match(stateCookie, /^adi_lyrics_state=/);
    const invalidCallback = await callHandler({
      url: "/api/auth/discord/callback?code=mock-code&state=invalid",
      headers: { cookie: stateCookie }
    });
    assert.match(invalidCallback.headers.location, /discord=invalid_state/);

    globalThis.fetch = async (url, options) => {
      if (String(url) === "https://discord.com/api/oauth2/token") {
        assert.equal(options.method, "POST");
        return new Response(JSON.stringify({ access_token: "mock-access-token" }), { status: 200 });
      }
      assert.equal(String(url), "https://discord.com/api/users/@me");
      assert.equal(options.headers.authorization, "Bearer mock-access-token");
      return new Response(JSON.stringify({
        id: "123456789012345678",
        username: "verified-user",
        global_name: "Verified Contributor"
      }), { status: 200 });
    };

    const callback = await callHandler({
      url: `/api/auth/discord/callback?code=mock-code&state=${encodeURIComponent(state)}`,
      headers: { cookie: stateCookie }
    });
    assert.equal(callback.statusCode, 302);
    assert.match(callback.headers.location, /discord=connected/);
    const cookies = callback.headers["set-cookie"];
    const sessionCookie = cookies.find(cookie => cookie.startsWith("adi_lyrics_session="));
    assert.match(sessionCookie, /HttpOnly; Secure; SameSite=Lax/);

    const session = await callHandler({
      url: "/api/auth/session",
      headers: { cookie: sessionCookie.split(";")[0] }
    });
    assert.deepEqual(JSON.parse(session.body), {
      configured: true,
      authenticated: true,
      user: { displayName: "Verified Contributor", username: "verifieduser", verified: true }
    });
    assert.equal(session.headers["cache-control"], "no-store");
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("anonymous submissions remain available without Discord configuration", async () => {
  const env = {
    DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID,
    DISCORD_CLIENT_SECRET: process.env.DISCORD_CLIENT_SECRET,
    DISCORD_REDIRECT_URI: process.env.DISCORD_REDIRECT_URI,
    DISCORD_SESSION_SECRET: process.env.DISCORD_SESSION_SECRET
  };
  for (const key of Object.keys(env)) delete process.env[key];

  try {
    const response = await callHandler({
      method: "POST",
      url: "/api/community-lyrics",
      headers: { origin: "https://lyrics.adi.rest", host: "lyrics.adi.rest" },
      body: { track: "Song", artist: "Artist", lyrics: "" }
    });
    assert.equal(response.statusCode, 400);
    assert.equal(JSON.parse(response.body).error, "invalid_submission");
  } finally {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
