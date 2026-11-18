import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Mints a short-lived token for the browser.
 *
 * Recommended flow: the API key never leaves the server. The browser gets a
 * JWT (60s TTL) and opens the Deepgram WebSocket directly, passing the token
 * through the Sec-WebSocket-Protocol header.
 *
 * Set API_KEY_STRATEGY=provided to return the raw key instead (local dev only).
 */
export async function POST() {
  const apiKey = process.env.DEEPGRAM_API_KEY;

  if (!apiKey) {
    return NextResponse.json(
      { error: "DEEPGRAM_API_KEY is not set. Add it to .env.local." },
      { status: 500 },
    );
  }

  if (process.env.API_KEY_STRATEGY === "provided") {
    // Raw API keys authenticate with the "token" subprotocol; JWTs use
    // "bearer". The client needs to know which one it received.
    return NextResponse.json({
      access_token: apiKey,
      expires_in: 0,
      scheme: "token",
    });
  }

  const response = await fetch("https://api.deepgram.com/v1/auth/grant", {
    method: "POST",
    headers: {
      Authorization: `Token ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ttl_seconds: 60 }),
    cache: "no-store",
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message =
      data?.err_msg ||
      data?.message ||
      `Deepgram token grant failed (${response.status}).`;
    return NextResponse.json({ error: message }, { status: response.status });
  }

  // Short-lived JWTs must be sent as the "bearer" WebSocket subprotocol.
  // Using "token" here fails the handshake with a 1006 / auth error.
  return NextResponse.json({ ...data, scheme: "bearer" });
}
