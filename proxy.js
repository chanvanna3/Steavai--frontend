import { createHmac, timingSafeEqual } from "node:crypto";
import { next } from "@vercel/functions";

const accessPath = "/__pin/access";
const sessionCookie = "steav_pin_session";
const sessionDurationSeconds = 12 * 60 * 60;
const maxAttempts = 5;
const attemptWindowMs = 15 * 60 * 1000;
const attemptsByAddress = new Map();
let lastAttemptCleanup = 0;

function responseHeaders(contentType) {
  return {
    "Cache-Control": "no-store",
    "Content-Type": contentType,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
  };
}

function accessPage(invalidPin = false) {
  const error = invalidPin
    ? '<p class="error" role="alert">PIN មិនត្រឹមត្រូវទេ។ សូមព្យាយាមម្ដងទៀត។</p>'
    : "";
  const html = `<!doctype html>
<html lang="km">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex, nofollow" />
    <title>បញ្ចូល PIN · Steav AI</title>
    <style>
      :root { color-scheme: dark; font-family: Inter, "Noto Sans Khmer", system-ui, sans-serif; color: #e8f4f4; background: #07101d; }
      * { box-sizing: border-box; }
      body { display: grid; min-width: 320px; min-height: 100vh; place-items: center; margin: 0; padding: 24px; background: radial-gradient(ellipse at 50% 0%, rgba(35, 155, 167, .17), transparent 38rem), #07101d; }
      .access-shell { width: min(100%, 390px); }
      main { width: 100%; padding: 32px; border: 1px solid #244150; border-radius: 16px; background: rgba(8, 22, 34, .94); box-shadow: 0 24px 70px rgba(0, 0, 0, .35); }
      .server-link { display: inline-flex; min-height: 30px; align-items: center; gap: 7px; margin: 0 0 7px; padding: 5px 10px; border: 1px solid rgba(81, 213, 198, .27); border-radius: 999px; background: rgba(8, 22, 34, .88); color: #a9e8df; font-size: 11px; font-weight: 750; text-decoration: none; transition: border-color .2s ease, background .2s ease; }
      .server-link:hover { border-color: #51d5c6; background: rgba(22, 68, 77, .7); }
      .server-link:focus-visible, .telegram-contact:focus-visible { outline: 2px solid #78e9db; outline-offset: 3px; }
      .server-indicator { width: 7px; height: 7px; border-radius: 50%; background: #54dfad; box-shadow: 0 0 9px rgba(84, 223, 173, .65); }
      .brand { display: flex; align-items: center; gap: 14px; margin-bottom: 26px; }
      .brand img { width: 58px; height: 58px; border-radius: 12px; object-fit: contain; }
      .brand span { color: #7cd8cd; font-size: 11px; font-weight: 800; letter-spacing: .14em; }
      h1 { margin: 0 0 9px; font-size: 21px; line-height: 1.5; }
      .hint { margin: 0 0 22px; color: #9cb1bb; font-size: 13px; line-height: 1.7; }
      label { display: block; margin-bottom: 8px; color: #c1d4d8; font-size: 12px; font-weight: 700; }
      input { width: 100%; height: 48px; padding: 0 14px; border: 1px solid #355467; border-radius: 8px; outline: none; background: #0b1c2a; color: #f3ffff; font-size: 19px; letter-spacing: .3em; }
      input:focus-visible { border-color: #51d5c6; outline: 2px solid rgba(81, 213, 198, .35); outline-offset: 2px; }
      button { display: flex; width: 100%; min-height: 46px; align-items: center; justify-content: center; gap: 8px; margin-top: 15px; border: 1px solid #2e9e9a; border-radius: 8px; background: linear-gradient(110deg, #168b82, #2867a7); color: #f2fffd; font: inherit; font-size: 13px; font-weight: 750; cursor: pointer; }
      button:hover { filter: brightness(1.12); }
      button:focus-visible { outline: 2px solid #78e9db; outline-offset: 3px; }
      .error { margin: 13px 0 0; color: #ff9a9a; font-size: 12px; }
      .telegram-contact { display: flex; min-height: 68px; align-items: center; gap: 12px; margin-top: 10px; padding: 12px 15px; border: 1px solid rgba(39, 168, 224, .3); border-radius: 13px; background: linear-gradient(110deg, rgba(22, 139, 130, .14), rgba(40, 103, 167, .18)); color: #e8f4f4; text-decoration: none; transition: border-color .2s ease, transform .2s ease; }
      .telegram-contact:hover { transform: translateY(-2px); border-color: rgba(65, 190, 235, .72); }
      .telegram-icon { position: relative; display: grid; width: 38px; height: 38px; flex: 0 0 38px; place-items: center; border-radius: 50%; background: #168fc1; box-shadow: 0 0 0 5px rgba(39, 168, 224, .12); animation: telegram-float 2.4s ease-in-out infinite; }
      .telegram-icon::before { position: absolute; inset: -5px; border: 1px solid rgba(39, 168, 224, .58); border-radius: inherit; content: ""; animation: telegram-pulse 2.4s ease-out infinite; }
      .telegram-icon svg { width: 19px; height: 19px; }
      .telegram-copy { display: grid; gap: 3px; }
      .telegram-copy strong { font-size: 12px; }
      .telegram-copy span { color: #9cbac7; font-size: 11px; }
      .telegram-action { margin-left: auto; color: #8be4dc; font-size: 11px; font-weight: 750; white-space: nowrap; }
      @keyframes telegram-float { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
      @keyframes telegram-pulse { 0% { opacity: .7; transform: scale(.85); } 100% { opacity: 0; transform: scale(1.45); } }
      @media (max-width: 420px) { main { padding: 25px 20px; } }
      @media (prefers-reduced-motion: reduce) { .telegram-icon, .telegram-icon::before { animation: none; } .telegram-contact { transition: none; } }
    </style>
  </head>
  <body>
    <div class="access-shell">
      <a class="server-link" href="https://steav.sombokrean.com/" target="_blank" rel="noopener noreferrer">
        <span class="server-indicator" aria-hidden="true"></span>
        <span>Server1</span>
      </a>
      <main>
        <div class="brand">
          <img src="/steav-dubbing-logo.png" alt="Steav Dubbing" />
          <span>STEAV AI · KHMER VIDEO STUDIO</span>
        </div>
        <h1>បញ្ចូល PIN ដើម្បីចូលប្រើវេបសាយ</h1>
        <p class="hint">សូមបញ្ចូល PIN ដែលអ្នកគ្រប់គ្រងបានផ្ដល់ឲ្យ។</p>
        <form method="post" action="${accessPath}">
          <label for="site-pin">PIN</label>
          <input id="site-pin" name="pin" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="current-password" required autofocus />
          <button type="submit">ចូលប្រើ</button>
          ${error}
        </form>
      </main>
      <a class="telegram-contact" href="http://t.me/babyhena" target="_blank" rel="noopener noreferrer" aria-label="Contact admin @babyhena on Telegram">
        <span class="telegram-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="white" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8">
            <path d="m21.5 3.5-7.3 17.4-4.2-7-7-4.2 18.5-6.2Z" />
            <path d="M21.5 3.5 10 13.9" />
          </svg>
        </span>
        <span class="telegram-copy"><strong>Admin Telegram</strong><span>@babyhena</span></span>
        <span class="telegram-action">Contact ↗</span>
      </a>
    </div>
  </body>
</html>`;
  return new Response(html, {
    status: invalidPin ? 401 : 200,
    headers: {
      ...responseHeaders("text/html; charset=utf-8"),
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

function configurationError(issues) {
  return new Response(`Site access is unavailable: ${issues.join("; ")}.`, {
    status: 503,
    headers: responseHeaders("text/plain; charset=utf-8"),
  });
}

function getSessionToken(request) {
  const cookieHeader = request.headers.get("cookie") ?? "";
  const prefix = `${sessionCookie}=`;
  const part = cookieHeader.split(";").map((cookie) => cookie.trim()).find((cookie) => cookie.startsWith(prefix));
  return part ? part.slice(prefix.length) : "";
}

function hasValidSession(request, secret) {
  const token = getSessionToken(request);
  const [expiresAtText, signature, extra] = token.split(".");
  if (!expiresAtText || !signature || extra !== undefined || !/^\d+$/.test(expiresAtText)) return false;

  const expiresAt = Number(expiresAtText);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(Date.now() / 1000)) return false;

  const host = new URL(request.url).host;
  const payload = `${expiresAtText}.${host}`;
  const expected = createHmac("sha256", secret).update(payload).digest();
  const provided = Buffer.from(signature, "base64url");
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

function getRecentAttempts(address, now) {
  const attempts = attemptsByAddress.get(address) ?? [];
  const recent = attempts.filter((timestamp) => now - timestamp < attemptWindowMs);
  if (recent.length) attemptsByAddress.set(address, recent);
  else attemptsByAddress.delete(address);

  if (now - lastAttemptCleanup > attemptWindowMs) {
    for (const [key, timestamps] of attemptsByAddress) {
      if (timestamps.every((timestamp) => now - timestamp >= attemptWindowMs)) {
        attemptsByAddress.delete(key);
      }
    }
    lastAttemptCleanup = now;
  }
  return recent;
}

function getClientAddress(request) {
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

function accessRateLimitResponse(attempts, now) {
  const retryAfter = Math.max(1, Math.ceil((attempts[0] + attemptWindowMs - now) / 1000));
  return new Response("Too many incorrect PIN attempts. Please try again later.", {
    status: 429,
    headers: {
      ...responseHeaders("text/plain; charset=utf-8"),
      "Retry-After": String(retryAfter),
    },
  });
}

async function verifyPin(request, sitePin, sessionSecret) {
  if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
    return new Response("Unsupported request.", {
      status: 415,
      headers: responseHeaders("text/plain; charset=utf-8"),
    });
  }

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (contentLength > 128) {
    return new Response("Request too large.", {
      status: 413,
      headers: responseHeaders("text/plain; charset=utf-8"),
    });
  }

  const body = await request.text();
  if (body.length > 128) {
    return new Response("Request too large.", {
      status: 413,
      headers: responseHeaders("text/plain; charset=utf-8"),
    });
  }

  const suppliedPin = new URLSearchParams(body).get("pin") ?? "";
  const address = getClientAddress(request);
  const now = Date.now();
  const attempts = getRecentAttempts(address, now);
  if (attempts.length >= maxAttempts) return accessRateLimitResponse(attempts, now);

  const supplied = Buffer.from(suppliedPin);
  const expectedPin = Buffer.from(sitePin);
  const matches = supplied.length === expectedPin.length && timingSafeEqual(supplied, expectedPin);
  if (!matches) {
    const updatedAttempts = [...attempts, now];
    attemptsByAddress.set(address, updatedAttempts);
    if (updatedAttempts.length >= maxAttempts) return accessRateLimitResponse(updatedAttempts, now);
    return accessPage(true);
  }

  attemptsByAddress.delete(address);
  const expiresAt = Math.floor(now / 1000) + sessionDurationSeconds;
  const host = new URL(request.url).host;
  const payload = `${expiresAt}.${host}`;
  const signature = createHmac("sha256", sessionSecret).update(payload).digest("base64url");
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return new Response(null, {
    status: 303,
    headers: {
      "Cache-Control": "no-store",
      Location: "/",
      "Set-Cookie": `${sessionCookie}=${expiresAt}.${signature}; Path=/; Max-Age=${sessionDurationSeconds}; HttpOnly; SameSite=Strict${secure}`,
    },
  });
}

export default async function proxy(request) {
  const url = new URL(request.url);

  if (url.pathname === "/robots.txt" || url.pathname === "/steav-dubbing-logo.png") {
    return next();
  }

  const sitePin = process.env.SITE_PIN?.trim() ?? "";
  const sessionSecret = process.env.SITE_PIN_SESSION_SECRET?.trim() ?? "";
  const configurationIssues = [];
  if (!/^\d{6}$/.test(sitePin)) configurationIssues.push("SITE_PIN must be exactly six digits");
  if (Buffer.byteLength(sessionSecret) < 32) {
    configurationIssues.push("SITE_PIN_SESSION_SECRET must be at least 32 characters");
  }
  if (configurationIssues.length) return configurationError(configurationIssues);

  if (url.pathname === accessPath) {
    if (request.method !== "POST") {
      return new Response("Method not allowed.", {
        status: 405,
        headers: {
          ...responseHeaders("text/plain; charset=utf-8"),
          Allow: "POST",
        },
      });
    }
    return verifyPin(request, sitePin, sessionSecret);
  }

  if (hasValidSession(request, sessionSecret)) return next();
  if (request.method === "GET" || request.method === "HEAD") return accessPage();

  return new Response("PIN required.", {
    status: 401,
    headers: responseHeaders("text/plain; charset=utf-8"),
  });
}
