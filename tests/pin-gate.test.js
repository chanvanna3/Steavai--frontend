import assert from "node:assert/strict";
import test from "node:test";

process.env.SITE_PIN = "654321";
process.env.SITE_PIN_SESSION_SECRET = "test-only-session-secret-with-over-32-bytes";

const { default: proxy } = await import("../proxy.js");

function pinRequest(pin, address) {
  return new Request("https://pin-test.example/__pin/access", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-real-ip": address,
    },
    body: new URLSearchParams({ pin }),
  });
}

test("fails closed when server-side PIN configuration is missing", async () => {
  const configuredPin = process.env.SITE_PIN;
  delete process.env.SITE_PIN;

  try {
    const response = await proxy(new Request("https://pin-test.example/"));
    assert.equal(response.status, 503);
    assert.match(await response.text(), /SITE_PIN must be exactly six digits/);
  } finally {
    process.env.SITE_PIN = configuredPin;
  }
});

test("trims whitespace around server-side environment values", async () => {
  const configuredPin = process.env.SITE_PIN;
  const configuredSecret = process.env.SITE_PIN_SESSION_SECRET;
  process.env.SITE_PIN = ` ${configuredPin} `;
  process.env.SITE_PIN_SESSION_SECRET = ` ${configuredSecret} `;

  try {
    const response = await proxy(pinRequest(configuredPin, "198.51.100.22"));
    assert.equal(response.status, 303);
  } finally {
    process.env.SITE_PIN = configuredPin;
    process.env.SITE_PIN_SESSION_SECRET = configuredSecret;
  }
});

test("serves the PIN screen instead of protected static assets", async () => {
  const response = await proxy(new Request("https://pin-test.example/assets/app.js"));
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /name="pin"/);
  assert.ok(html.includes('href="https://steav.sombokrean.com/"'));
  assert.ok(html.includes('href="http://t.me/babyhena"'));
  assert.match(html, /Admin Telegram/);
  assert.match(html, /@babyhena/);
});

test("rejects incorrect PINs and rate-limits repeated failures", async () => {
  const address = "198.51.100.20";

  for (let attempt = 0; attempt < 4; attempt++) {
    const response = await proxy(pinRequest("000000", address));
    assert.equal(response.status, 401);
  }

  const limited = await proxy(pinRequest("000000", address));
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
});

test("issues an HttpOnly signed session for the correct PIN", async () => {
  const response = await proxy(pinRequest("654321", "198.51.100.21"));
  assert.equal(response.status, 303);

  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Secure/);

  const authenticated = await proxy(new Request("https://pin-test.example/", {
    headers: { cookie: cookie.split(";")[0] },
  }));
  assert.equal(authenticated.headers.get("x-middleware-next"), "1");
});
