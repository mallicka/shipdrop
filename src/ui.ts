export const UI_HTML = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>ShipDrop — Static Site Publisher</title>
<style>
  :root {
    --bg: #080c12;
    --panel: #101722;
    --panel-2: #0d141d;
    --border: #1e2a3a;
    --border-strong: #2b3c52;
    --text: #e8eef6;
    --muted: #8a9bb0;
    --accent: #4c8dff;
    --accent-2: #22d3ee;
    --ok: #34d399;
    --err: #f87171;
    --radius: 14px;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    background:
      radial-gradient(1000px 500px at 10% -10%, rgba(76, 141, 255, 0.14), transparent 60%),
      radial-gradient(800px 400px at 100% 0%, rgba(34, 211, 238, 0.08), transparent 55%),
      var(--bg);
    color: var(--text);
    font-family: Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    line-height: 1.5;
    min-height: 100vh;
  }
  .topbar { padding: 30px 20px 10px; }
  .topbar-inner { max-width: 1120px; margin: 0 auto; display: flex; align-items: center; gap: 14px; }
  .brand-mark {
    width: 42px; height: 42px; border-radius: 12px;
    background: linear-gradient(135deg, var(--accent), var(--accent-2));
    display: flex; align-items: center; justify-content: center;
    font-size: 22px; font-weight: 800; color: #06101c;
    box-shadow: 0 8px 24px rgba(76, 141, 255, 0.35);
  }
  .brand-title { font-size: 22px; font-weight: 800; letter-spacing: -0.02em; margin: 0; }
  .brand-title span { color: var(--accent-2); }
  .brand-sub { color: var(--muted); font-size: 13px; margin: 0; }
  .wrap { max-width: 1120px; margin: 0 auto; padding: 14px 20px 60px; }
  .card {
    background: linear-gradient(180deg, #111a26, var(--panel-2));
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 20px;
    margin-bottom: 18px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.25);
  }
  .card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 14px; flex-wrap: wrap; }
  h2 { margin: 0 0 3px; font-size: 16px; letter-spacing: 0.01em; }
  .hint { color: var(--muted); font-size: 12.5px; margin: 0; }
  .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .field { display: flex; flex-direction: column; }
  .field label { font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); margin-bottom: 6px; font-weight: 600; }
  input[type="text"], input[type="password"], input[type="url"], input[type="email"], select, textarea {
    width: 100%; background: #0a111a; border: 1px solid var(--border-strong);
    color: var(--text); border-radius: 9px; padding: 10px 12px;
    font: inherit; font-size: 13.5px; transition: border-color 0.15s, box-shadow 0.15s;
  }
  input:focus, select:focus, textarea:focus {
    outline: none; border-color: var(--accent);
    box-shadow: 0 0 0 3px rgba(76, 141, 255, 0.18);
  }
  input::placeholder, textarea::placeholder { color: #56677c; }
  select { appearance: none; cursor: pointer; }
  textarea { resize: vertical; min-height: 76px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; }
  .checkbox-row { display: flex; align-items: center; gap: 9px; padding-top: 22px; font-size: 13px; color: var(--text); }
  .checkbox-row input { width: 16px; height: 16px; accent-color: var(--accent); cursor: pointer; }
  .row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .row-between { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .mt { margin-top: 14px; }
  .mt-sm { margin-top: 8px; }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    border: 1px solid var(--border-strong); background: #162131; color: var(--text);
    padding: 9px 14px; border-radius: 9px; cursor: pointer; font-weight: 600;
    font-size: 13px; font-family: inherit; text-decoration: none;
    transition: background 0.15s, border-color 0.15s, transform 0.08s;
    white-space: nowrap;
  }
  .btn:hover { background: #1c2a3e; }
  .btn:active { transform: translateY(1px); }
  .btn.primary {
    background: linear-gradient(135deg, var(--accent), #3b7bff);
    border-color: transparent; color: #fff;
    box-shadow: 0 6px 18px rgba(76, 141, 255, 0.28);
  }
  .btn.primary:hover { filter: brightness(1.08); }
  .btn.ghost { background: transparent; }
  .btn.ghost:hover { background: rgba(255, 255, 255, 0.05); }
  .btn.danger { background: rgba(248, 113, 113, 0.1); color: #fca5a5; border-color: rgba(248, 113, 113, 0.35); }
  .btn.danger:hover { background: rgba(248, 113, 113, 0.18); }
  .btn.small { padding: 6px 10px; font-size: 12px; border-radius: 7px; }
  .btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .status { font-size: 12.5px; margin-top: 10px; padding: 9px 11px; border-radius: 9px; border: 1px solid transparent; }
  .status:empty { display: none; }
  .status.ok { color: #a7f3d0; background: rgba(52, 211, 153, 0.08); border-color: rgba(52, 211, 153, 0.3); }
  .status.err { color: #fecaca; background: rgba(248, 113, 113, 0.08); border-color: rgba(248, 113, 113, 0.3); }
  .status.info { color: #bfdbfe; background: rgba(76, 141, 255, 0.08); border-color: rgba(76, 141, 255, 0.3); }
  .drop-zone {
    border: 2px dashed var(--border-strong); border-radius: 14px;
    padding: 34px 20px; text-align: center; background: rgba(76, 141, 255, 0.03);
    transition: border-color 0.15s, background 0.15s; cursor: pointer;
  }
  .drop-zone:hover, .drop-zone.dragover {
    border-color: var(--accent); background: rgba(76, 141, 255, 0.09);
  }
  .drop-icon { font-size: 28px; line-height: 1; margin-bottom: 8px; color: var(--accent-2); }
  .drop-title { font-size: 15px; font-weight: 600; }
  .drop-sub { color: var(--muted); font-size: 12.5px; margin-top: 5px; }
  .drop-actions { display: flex; justify-content: center; gap: 10px; margin-top: 14px; flex-wrap: wrap; }
  .staged-list { margin-top: 14px; max-height: 200px; overflow: auto; border: 1px solid var(--border); border-radius: 10px; display: none; }
  .staged-list.has-items { display: block; }
  .staged-item { display: flex; justify-content: space-between; gap: 12px; padding: 6px 11px; border-bottom: 1px solid var(--border); font-size: 12px; }
  .staged-item:last-child { border-bottom: none; }
  .staged-path { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #c7d7ea; word-break: break-all; }
  .staged-size { color: var(--muted); white-space: nowrap; }
  .env-row { display: grid; grid-template-columns: 1fr 1fr auto; gap: 8px; margin-bottom: 8px; }
  .env-row input { padding: 8px 10px; font-size: 12.5px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  .env-row .btn { padding: 8px 11px; }
  .deploy-success {
    border: 1px solid rgba(52, 211, 153, 0.4); background: rgba(52, 211, 153, 0.07);
    border-radius: 12px; padding: 15px; margin-top: 14px;
  }
  .result-title { font-weight: 700; color: #a7f3d0; margin-bottom: 8px; }
  .result-url code {
    display: block; background: #08101a; border: 1px solid var(--border);
    padding: 9px 11px; border-radius: 8px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12.5px; color: #a5f3fc; word-break: break-all; margin-bottom: 9px;
  }
  .result-meta { color: var(--muted); font-size: 12.5px; margin-bottom: 12px; }
  .result-actions { display: flex; gap: 9px; flex-wrap: wrap; }
  .empty { color: var(--muted); font-size: 13px; padding: 18px 12px; text-align: center; border: 1px dashed var(--border); border-radius: 10px; margin-top: 10px; }
  .site-card { border: 1px solid var(--border); border-radius: 12px; padding: 14px; background: #0b121b; margin-top: 10px; }
  .site-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
  .site-slug-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .site-slug { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 14px; font-weight: 700; color: #cfe2ff; }
  .site-meta { color: var(--muted); font-size: 12px; margin-top: 3px; }
  .site-actions { display: flex; gap: 7px; align-items: center; flex-wrap: wrap; }
  .site-url { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; color: #8fb3d9; word-break: break-all; margin-top: 8px; }
  .site-url-secondary { color: var(--muted); font-size: 11.5px; margin-top: 4px; }
  .rename-form { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
  .rename-input { width: auto; min-width: 200px; max-width: 280px; min-height: 36px; padding: 6px 10px; font-size: 16px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  .rename-form .btn { min-height: 36px; }
  .rename-error { flex-basis: 100%; font-size: 12.5px; color: #fecaca; }
  .result-direct { font-size: 12px; color: var(--muted); margin: -2px 0 10px; word-break: break-all; }
  .result-direct a { color: #8fb3d9; }
  .btn:focus-visible, a:focus-visible { outline: 2px solid var(--accent-2); outline-offset: 2px; }
  .visually-hidden { position: absolute; clip-path: inset(50%); overflow: hidden; width: 1px; height: 1px; margin: -1px; padding: 0; border: 0; white-space: nowrap; }
  .site-env { margin-top: 8px; font-size: 11.5px; color: var(--muted); display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
  .chip {
    background: rgba(34, 211, 238, 0.1); color: #67e8f9; border: 1px solid rgba(34, 211, 238, 0.25);
    padding: 1px 7px; border-radius: 999px; font-size: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  .toasts { position: fixed; right: 18px; bottom: 18px; display: flex; flex-direction: column; gap: 8px; z-index: 100; }
  .toast {
    background: #162131; border: 1px solid var(--border-strong); color: var(--text);
    padding: 10px 14px; border-radius: 10px; font-size: 13px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.4); transition: opacity 0.25s, transform 0.25s;
  }
  .toast.hide { opacity: 0; transform: translateY(6px); }
  footer { color: #5f7188; font-size: 12px; text-align: center; padding: 10px 0 0; }
  .divider { height: 1px; background: var(--border); margin: 14px 0; }
  [hidden] { display: none !important; }
  .topbar-user { margin-left: auto; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .user-chip {
    font-size: 12.5px; color: #cfe2ff; background: rgba(76, 141, 255, 0.12);
    border: 1px solid rgba(76, 141, 255, 0.3); padding: 5px 10px; border-radius: 999px;
    max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .config-error-panel {
    background: linear-gradient(180deg, #2a1015, #1a0b10);
    border: 1px solid rgba(248, 113, 113, 0.55);
    border-left: 4px solid #f87171;
    border-radius: var(--radius); padding: 20px 22px; margin-bottom: 18px;
    box-shadow: 0 16px 40px rgba(248, 113, 113, 0.12);
  }
  .config-error-head { display: flex; align-items: flex-start; gap: 12px; }
  .config-error-mark {
    flex: none; width: 30px; height: 30px; border-radius: 8px;
    background: rgba(248, 113, 113, 0.18); border: 1px solid rgba(248, 113, 113, 0.55);
    color: #fecaca; font-weight: 800; display: flex; align-items: center; justify-content: center;
  }
  .config-error-panel h2 { margin: 0 0 4px; font-size: 17px; color: #fee2e2; }
  .config-error-lead { margin: 0; color: #fecaca; font-size: 13.5px; line-height: 1.5; }
  .config-error-sub { margin: 14px 0 6px; font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.06em; color: #fca5a5; font-weight: 700; }
  .config-error-list { margin: 12px 0 0; padding-left: 20px; color: #fecaca; font-size: 13px; line-height: 1.55; }
  .config-error-list code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: rgba(8, 12, 18, 0.6); padding: 1px 5px; border-radius: 5px; color: #fde68a; }
  .config-error-format {
    margin-top: 16px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
    background: rgba(8, 12, 18, 0.6); border: 1px solid rgba(248, 113, 113, 0.3); border-radius: 10px; padding: 10px 12px;
  }
  .config-error-format span { font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.06em; color: #fca5a5; font-weight: 700; }
  .config-error-format code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #fde68a; font-size: 13px; }
  .api-banner {
    border-radius: 12px; padding: 12px 14px; margin-bottom: 16px; font-size: 13px; line-height: 1.5;
    border: 1px solid rgba(248, 113, 113, 0.4); background: rgba(248, 113, 113, 0.09); color: #fecaca;
  }
  .api-banner.warn { border-color: rgba(251, 191, 36, 0.4); background: rgba(251, 191, 36, 0.09); color: #fde68a; }
  .api-banner.info { border-color: rgba(76, 141, 255, 0.4); background: rgba(76, 141, 255, 0.09); color: #bfdbfe; }
  .api-banner-title { font-weight: 700; }
  .api-banner-list { margin: 8px 0 0; padding-left: 20px; }
  .auth-gate { display: flex; justify-content: center; padding: 26px 0 14px; }
  .auth-gate-shell {
    width: 100%; max-width: 470px;
    background: linear-gradient(180deg, #111a26, #0b121b);
    border: 1px solid var(--border-strong); border-radius: 18px;
    padding: 28px; box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
  }
  .auth-gate-head { margin-bottom: 18px; }
  .auth-gate-head h2 { font-size: 21px; letter-spacing: -0.015em; margin: 0 0 6px; }
  .auth-gate-head .hint { font-size: 13.5px; line-height: 1.5; }
  .auth-form { display: flex; flex-direction: column; gap: 14px; }
  .auth-submit { width: 100%; min-height: 44px; font-size: 14px; }
  .auth-error {
    margin-bottom: 14px; padding: 11px 13px; border-radius: 10px; font-size: 13px; line-height: 1.5;
    background: rgba(248, 113, 113, 0.1); border: 1px solid rgba(248, 113, 113, 0.45); color: #fecaca;
  }
  .auth-error strong { display: block; color: #fee2e2; }
  .auth-error ul { margin: 8px 0 0; padding-left: 18px; }
  .auth-notice {
    margin-bottom: 14px; padding: 10px 12px; border-radius: 10px; font-size: 13px;
    background: rgba(52, 211, 153, 0.09); border: 1px solid rgba(52, 211, 153, 0.3); color: #a7f3d0;
  }
  .auth-sent-to { font-size: 13px; color: var(--muted); }
  .auth-sent-to strong { color: #cfe2ff; font-weight: 600; }
  .auth-alt-actions { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  #authOtp { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 22px; letter-spacing: 0.32em; text-align: center; min-height: 52px; padding: 10px 12px 10px 20px; }
  .preset-callout {
    margin-top: 14px; padding: 11px 13px; border-radius: 10px; font-size: 12.5px; line-height: 1.55;
    background: rgba(34, 211, 238, 0.07); border: 1px solid rgba(34, 211, 238, 0.25); color: #a5f3fc;
  }
  .preset-callout code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #67e8f9; }
  .email-warning {
    margin-top: 10px; padding: 9px 11px; border-radius: 9px; font-size: 12.5px;
    background: rgba(251, 191, 36, 0.09); border: 1px solid rgba(251, 191, 36, 0.35); color: #fde68a;
  }
  .email-sent { margin-top: 10px; font-size: 12.5px; color: #a7f3d0; }
  @media (max-width: 720px) {
    .grid-2 { grid-template-columns: 1fr; }
    .checkbox-row { padding-top: 0; }
    .env-row { grid-template-columns: 1fr; }
    .topbar { padding-top: 20px; }
    .topbar-user { width: 100%; margin-left: 0; }
    .auth-gate-shell { padding: 22px 18px; }
    .rename-input { width: 100%; max-width: none; }
  }
</style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand-mark">↑</div>
      <div>
        <h1 class="brand-title">Ship<span>Drop</span></h1>
        <p class="brand-sub">Publish static sites straight to your own S3, R2, or MinIO bucket. Credentials stay in your browser.</p>
      </div>
      <div class="topbar-user" id="authUserArea" hidden>
        <span class="user-chip" id="authUserEmail" title="Signed-in user"></span>
        <button class="btn small ghost" id="signOutBtn" type="button">Sign Out</button>
      </div>
    </div>
  </header>

  <main class="wrap">
    <section class="config-error-panel" id="configErrorPanel" role="alert" aria-live="assertive" hidden></section>
    <div class="api-banner" id="apiBanner" role="alert" aria-live="assertive" hidden></div>

    <section class="auth-gate" id="authGate" hidden aria-labelledby="authGateTitle">
      <div class="auth-gate-shell">
        <div class="auth-gate-head">
          <h2 id="authGateTitle">Sign in to ShipDrop</h2>
          <p class="hint" id="authGateSub">We will email you a 6-digit code. No password needed.</p>
        </div>
        <div class="auth-notice" id="authNotice" role="status" aria-live="polite" hidden></div>
        <div class="auth-error" id="authError" role="alert" aria-live="assertive" hidden></div>
        <form class="auth-form" id="emailForm" novalidate>
          <div class="field">
            <label for="authEmail">Email address</label>
            <input type="email" id="authEmail" name="email" placeholder="you@example.com" autocomplete="email" inputmode="email" required />
          </div>
          <button class="btn primary auth-submit" id="sendCodeBtn" type="submit">Send 6-digit code</button>
        </form>
        <form class="auth-form" id="otpForm" hidden novalidate>
          <div class="auth-sent-to">Code sent to <strong id="otpSentEmail"></strong></div>
          <div class="field">
            <label for="authOtp">Verification code</label>
            <p class="hint" id="authOtpHint">Enter the 6-digit code from your email. It expires in 10 minutes.</p>
            <input type="text" id="authOtp" name="otp" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="000000" aria-describedby="authOtpHint" required />
          </div>
          <button class="btn primary auth-submit" id="verifyCodeBtn" type="submit">Verify &amp; Sign In</button>
          <div class="auth-alt-actions">
            <button class="btn ghost small" id="changeEmailBtn" type="button">Change email</button>
            <button class="btn ghost small" id="resendCodeBtn" type="button">Resend code</button>
          </div>
        </form>
      </div>
    </section>

    <div id="workspace" hidden>
    <section class="card" id="storageCard">
      <div class="card-head">
        <div>
          <h2>Storage Profile</h2>
          <p class="hint">Profiles live only in your browser (IndexedDB). Credentials are sent per request and never stored on the server.</p>
        </div>
        <div class="row">
          <button class="btn small ghost" id="newProfileBtn" type="button">+ New</button>
          <button class="btn small danger" id="deleteProfileBtn" type="button">Delete Profile</button>
        </div>
      </div>

      <div class="grid-2">
        <div class="field">
          <label for="profileSelect">Saved Profile</label>
          <select id="profileSelect"></select>
        </div>
        <div class="field">
          <label for="pfName">Profile Name</label>
          <input type="text" id="pfName" placeholder="Local MinIO" autocomplete="off" />
        </div>
        <div class="field">
          <label for="pfEndpoint">Endpoint URL <span style="text-transform:none">(optional for AWS)</span></label>
          <input type="url" id="pfEndpoint" placeholder="http://localhost:9000" autocomplete="off" />
        </div>
        <div class="field">
          <label for="pfRegion">Region</label>
          <input type="text" id="pfRegion" placeholder="us-east-1" autocomplete="off" />
        </div>
        <div class="field">
          <label for="pfBucket">Bucket Name</label>
          <input type="text" id="pfBucket" placeholder="shipdrop" autocomplete="off" />
        </div>
        <div class="field">
          <label for="pfAccessKey">Access Key ID</label>
          <input type="text" id="pfAccessKey" placeholder="minioadmin" autocomplete="off" />
        </div>
        <div class="field">
          <label for="pfSecretKey">Secret Access Key</label>
          <input type="password" id="pfSecretKey" placeholder="minioadmin" autocomplete="off" />
        </div>
        <div class="field">
          <label for="pfPublicBaseUrl">Public Base URL / CloudFront URL <span style="text-transform:none">(optional)</span></label>
          <input type="url" id="pfPublicBaseUrl" placeholder="https://dxxxx.cloudfront.net" autocomplete="off" />
        </div>
        <div class="field checkbox-row">
          <input type="checkbox" id="pfForcePathStyle" />
          <label for="pfForcePathStyle" style="margin:0;text-transform:none;letter-spacing:0;font-size:13px;color:var(--text)">Force Path Style</label>
        </div>
      </div>

      <div class="preset-callout" id="r2Hint" hidden>
        <strong>Cloudflare R2 tip:</strong> replace <code>&lt;ACCOUNT_ID&gt;</code> in the endpoint with your R2 account ID, set Access Key ID / Secret Access Key to an R2 API token, and keep Force Path Style off. For the Public Base URL, use your bucket's public <code>r2.dev</code> URL or a custom domain (for example <code>https://pub-xxxx.r2.dev</code>).
      </div>

      <div class="row mt">
        <button class="btn primary" id="saveProfileBtn" type="button">Save Profile</button>
        <button class="btn" id="presetBtn" type="button">⚡ Local MinIO Preset</button>
        <button class="btn" id="r2PresetBtn" type="button">☁ Cloudflare R2 Preset</button>
        <button class="btn" id="testConnectionBtn" type="button">Test Connection</button>
        <button class="btn ghost" id="exportBtn" type="button">Export Settings (JSON)</button>
        <button class="btn ghost" id="importBtn" type="button">Import Settings (JSON)</button>
        <input type="file" id="importInput" accept=".json,application/json" style="display:none" />
      </div>
      <div class="status" id="profileStatus"></div>
    </section>

    <section class="card" id="deployCard">
      <div class="card-head">
        <div>
          <h2>Publish a Site</h2>
          <p class="hint">Drop a single HTML file, a folder, or a .zip archive. Folders and zips are normalized automatically.</p>
        </div>
      </div>

      <div class="drop-zone" id="dropZone">
        <div class="drop-icon">⇪</div>
        <div class="drop-title">Drag &amp; drop your site here</div>
        <div class="drop-sub">Single .html file, a folder, or a .zip archive</div>
        <div class="drop-actions">
          <button class="btn" id="selectFilesBtn" type="button">Select Files / .zip</button>
          <button class="btn" id="selectFolderBtn" type="button">Select Folder</button>
        </div>
        <input type="file" id="fileInput" multiple style="display:none" />
        <input type="file" id="folderInput" webkitdirectory multiple style="display:none" />
      </div>

      <div class="row-between mt-sm">
        <div class="hint" id="stagedSummary">No files staged yet.</div>
        <button class="btn small ghost" id="clearStagedBtn" type="button" style="display:none">Clear files</button>
      </div>
      <div class="staged-list" id="stagedList"></div>

      <div class="divider"></div>

      <div class="field">
        <label for="slugInput">Custom Slug <span style="text-transform:none">(optional)</span></label>
        <input type="text" id="slugInput" placeholder="auto-generated, e.g. swift-maple-4219" autocomplete="off" />
      </div>

      <div class="mt">
        <div class="row-between">
          <label style="font-size:11.5px;text-transform:uppercase;letter-spacing:0.06em;color:var(--muted);font-weight:600">Environment Variables</label>
          <button class="btn small ghost" id="addEnvBtn" type="button">+ Add Variable</button>
        </div>
        <div id="envRows" class="mt-sm"></div>
        <details class="mt-sm">
          <summary style="cursor:pointer;color:var(--muted);font-size:12.5px">Paste .env</summary>
          <textarea id="envPaste" class="mt-sm" placeholder="API_URL=https://api.example.com&#10;# comments are ignored&#10;DEBUG=true"></textarea>
          <button class="btn small mt-sm" id="importEnvBtn" type="button">Import .env</button>
        </details>
      </div>

      <div class="row mt">
        <button class="btn primary" id="deployBtn" type="button">🚀 Deploy Site</button>
      </div>
      <div class="status" id="deployStatus"></div>
      <div id="deployResult"></div>
    </section>

    <section class="card" id="sitesCard">
      <div class="card-head">
        <div>
          <h2>Deployed Sites</h2>
          <p class="hint">Sites found under <code>sites/</code> in the currently selected profile's bucket.</p>
        </div>
        <button class="btn small" id="refreshSitesBtn" type="button">↻ Refresh</button>
      </div>
      <div id="sitesList"><div class="empty">Select a storage profile to load deployed sites.</div></div>
    </section>

    <footer>ShipDrop · stateless publishing · your bucket, your keys, your data</footer>
    </div>
  </main>

  <div class="toasts" id="toasts"></div>

<script>
(function () {
  'use strict';

  var DB_NAME = 'shipdrop-db';
  var STORE = 'profiles';
  var SELECTED_KEY = 'shipdrop:selectedProfile';

  var profiles = [];
  var currentProfileId = null;
  var staged = [];
  var authState = { authRequired: false, authenticated: false, user: null, mode: 'open', publicSitesEnabled: false };
  var pendingEmail = '';
  var workspaceReady = false;
  var currentSites = [];

  function sanitizeSlugClient(value) {
    return String(value || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 63)
      .replace(/-+$/g, '');
  }

  function publicSiteUrl(slug) {
    var origin = '';
    try { origin = window.location.origin; } catch (e) { origin = ''; }
    return origin + '/sites/' + encodeURIComponent(slug) + '/';
  }

  function $(id) { return document.getElementById(id); }

  function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatBytes(bytes) {
    var n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + ' MB';
    return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  function formatDate(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso || '');
    return d.toLocaleString();
  }

  function toast(message) {
    var t = document.createElement('div');
    t.className = 'toast';
    t.textContent = message;
    $('toasts').appendChild(t);
    setTimeout(function () {
      t.classList.add('hide');
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 300);
    }, 2600);
  }

  function setStatus(el, message, kind) {
    el.textContent = message || '';
    el.className = 'status' + (kind ? ' ' + kind : '');
  }

  /* ---------- Error surfacing & auth state ---------- */

  function malformedDetails(data) {
    var lines = [];
    if (data && data.details && data.details.length) {
      lines = lines.concat(data.details);
    }
    if (data && data.invalidTokens && data.invalidTokens.length) {
      data.invalidTokens.forEach(function (t) {
        lines.push('Token ' + t.index + (t.value ? ' ("' + t.value + '")' : '') + ': ' + t.reason);
      });
    }
    if (data && data.expectedFormat) {
      lines.push('Expected format: ' + data.expectedFormat);
    }
    return lines;
  }

  function showConfigError(data) {
    var panel = $('configErrorPanel');
    var error = (data && (data.configError || data.error)) || 'ALLOWED_EMAILS is invalid.';
    var details = (data && data.details) || [];
    var tokens = (data && data.invalidTokens) || [];
    var expected = (data && data.expectedFormat) || 'alice@example.com, bob@example.com';
    var html = '<div class="config-error-head">' +
      '<span class="config-error-mark" aria-hidden="true">!</span>' +
      '<div><h2>ALLOWED_EMAILS Configuration Error</h2>' +
      '<p class="config-error-lead">' + escapeHtml(error) + '</p></div></div>';
    if (details.length) {
      html += '<ul class="config-error-list">' + details.map(function (d) {
        return '<li>' + escapeHtml(d) + '</li>';
      }).join('') + '</ul>';
    }
    if (tokens.length) {
      html += '<div class="config-error-sub">Invalid tokens</div><ul class="config-error-list">' +
        tokens.map(function (t) {
          return '<li><code>#' + escapeHtml(t.index) + '</code> ' +
            (t.value ? '<code>' + escapeHtml(t.value) + '</code> ' : '') +
            escapeHtml(t.reason) + '</li>';
        }).join('') + '</ul>';
    }
    html += '<div class="config-error-format"><span>Expected format</span><code>' +
      escapeHtml(expected) + '</code></div>';
    panel.innerHTML = html;
    panel.hidden = false;
  }

  function hideConfigError() {
    var panel = $('configErrorPanel');
    panel.hidden = true;
    panel.innerHTML = '';
  }

  function showApiBanner(kind, message, lines) {
    var el = $('apiBanner');
    if (!message) {
      el.hidden = true;
      el.innerHTML = '';
      el.className = 'api-banner';
      return;
    }
    el.className = 'api-banner' + (kind && kind !== 'err' ? ' ' + kind : '');
    var html = '<div class="api-banner-title">' + escapeHtml(message) + '</div>';
    if (lines && lines.length) {
      html += '<ul class="api-banner-list">' + lines.map(function (line) {
        return '<li>' + escapeHtml(line) + '</li>';
      }).join('') + '</ul>';
    }
    el.innerHTML = html;
    el.hidden = false;
  }

  function clearApiBanner() {
    showApiBanner('err', '', []);
  }

  function surfaceApiFailure(res, data, fallback) {
    var message = (data && data.error) || (fallback || ('Request failed (HTTP ' + res.status + ')'));
    if (data && data.code === 'MALFORMED_ALLOWED_EMAILS') {
      showConfigError(data);
      hideGate();
      $('workspace').hidden = true;
    } else {
      showApiBanner('err', message, malformedDetails(data));
    }
    if (res.status === 401 || (data && data.code === 'EMAIL_NOT_ALLOWED')) {
      loadAuthStatus();
    }
    return message;
  }

  function setAuthError(message, lines) {
    var el = $('authError');
    if (!message) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    var html = '<strong>' + escapeHtml(message) + '</strong>';
    if (lines && lines.length) {
      html += '<ul>' + lines.map(function (l) { return '<li>' + escapeHtml(l) + '</li>'; }).join('') + '</ul>';
    }
    el.innerHTML = html;
    el.hidden = false;
  }

  function setAuthNotice(message) {
    var el = $('authNotice');
    if (!message) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.textContent = message;
    el.hidden = false;
  }

  function showGateStep1(message) {
    $('authGate').hidden = false;
    $('emailForm').hidden = false;
    $('otpForm').hidden = true;
    setAuthNotice('');
    setAuthError(message || '', []);
    try { $('authEmail').focus(); } catch (e) {}
  }

  function showGateStep2(email) {
    $('authGate').hidden = false;
    $('emailForm').hidden = true;
    $('otpForm').hidden = false;
    $('otpSentEmail').textContent = email;
    $('authOtp').value = '';
    setAuthError('', []);
    setAuthNotice('Verification code sent. Check your inbox.');
    setTimeout(function () { try { $('authOtp').focus(); } catch (e) {} }, 0);
  }

  function hideGate() {
    $('authGate').hidden = true;
    setAuthError('', []);
    setAuthNotice('');
  }

  async function requestOtp(email) {
    var res = await fetch('/api/auth/email-otp/send-verification-otp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ email: email, type: 'sign-in' })
    });
    var data = await res.json().catch(function () { return { ok: false, error: 'Invalid server response' }; });
    if (!res.ok || !data.ok) {
      if (data && data.code === 'MALFORMED_ALLOWED_EMAILS') {
        hideGate();
        $('workspace').hidden = true;
        showConfigError(data);
        return false;
      }
      setAuthError((data && data.error) || ('Could not send code (HTTP ' + res.status + ')'), malformedDetails(data));
      return false;
    }
    pendingEmail = email;
    $('authEmail').value = email;
    showGateStep2(email);
    return true;
  }

  async function loadAuthStatus() {
    try {
      var res = await fetch('/api/auth/status', { headers: { accept: 'application/json' } });
      var data = await res.json().catch(function () { return { ok: false, error: 'Invalid server response' }; });
      if (!res.ok || !data.ok) {
        hideGate();
        $('workspace').hidden = true;
        showApiBanner('err', data.error || ('Could not check auth status (HTTP ' + res.status + ')'), []);
        return;
      }
      authState.authRequired = !!data.authRequired;
      authState.authenticated = !!data.authenticated;
      authState.user = data.user || null;
      authState.mode = data.mode || 'open';
      authState.publicSitesEnabled = !!data.publicSitesEnabled;
      if (data.configValid === false) {
        hideGate();
        $('workspace').hidden = true;
        $('authUserArea').hidden = true;
        showConfigError(data);
        return;
      }
      hideConfigError();
      if (data.authRequired && !data.authenticated) {
        $('workspace').hidden = true;
        $('authUserArea').hidden = true;
        showGateStep1('');
        return;
      }
      hideGate();
      $('authUserArea').hidden = !(data.authRequired && data.authenticated);
      if (data.user && data.user.email) {
        $('authUserEmail').textContent = data.user.email;
      }
      $('workspace').hidden = false;
      clearApiBanner();
      await initWorkspaceData();
    } catch (e) {
      hideGate();
      $('workspace').hidden = true;
      showApiBanner('err', 'Could not check authentication status: ' + (e && e.message ? e.message : String(e)), []);
    }
  }

  async function initWorkspaceData() {
    if (workspaceReady) {
      if (profiles.length) await refreshSites();
      return;
    }
    workspaceReady = true;
    await loadProfiles().then(function () {
      if (!profiles.length) {
        setStatus($('profileStatus'), 'No storage profiles yet. Click "Local MinIO Preset" or fill in your S3 details.', 'info');
      } else if (currentProfileId) {
        refreshSites();
      }
    }).catch(function (e) {
      setStatus($('profileStatus'), 'Could not open browser storage: ' + (e && e.message ? e.message : String(e)), 'err');
    });
  }

  /* ---------- IndexedDB ---------- */

  function openDb() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('IndexedDB open failed')); };
    });
  }

  function dbGetAll() {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE, 'readonly');
        var req = tx.objectStore(STORE).getAll();
        req.onsuccess = function () { resolve(req.result || []); };
        req.onerror = function () { reject(req.error); };
      });
    });
  }

  function dbPut(profile) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE, 'readwrite');
        var req = tx.objectStore(STORE).put(profile);
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error); };
      });
    });
  }

  function dbDelete(id) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE, 'readwrite');
        var req = tx.objectStore(STORE).delete(id);
        req.onsuccess = function () { resolve(); };
        req.onerror = function () { reject(req.error); };
      });
    });
  }

  /* ---------- Profile form ---------- */

  function getFormProfile() {
    return {
      name: $('pfName').value.trim(),
      endpoint: $('pfEndpoint').value.trim(),
      region: $('pfRegion').value.trim(),
      bucket: $('pfBucket').value.trim(),
      accessKeyId: $('pfAccessKey').value.trim(),
      secretAccessKey: $('pfSecretKey').value,
      forcePathStyle: $('pfForcePathStyle').checked,
      publicBaseUrl: $('pfPublicBaseUrl').value.trim()
    };
  }

  function getConfig() {
    var p = getFormProfile();
    return {
      endpoint: p.endpoint || undefined,
      region: p.region,
      bucket: p.bucket,
      accessKeyId: p.accessKeyId,
      secretAccessKey: p.secretAccessKey,
      forcePathStyle: p.forcePathStyle,
      publicBaseUrl: p.publicBaseUrl || undefined
    };
  }

  function missingConfigFields(p) {
    var missing = [];
    if (!p.region) missing.push('Region');
    if (!p.bucket) missing.push('Bucket Name');
    if (!p.accessKeyId) missing.push('Access Key ID');
    if (!p.secretAccessKey) missing.push('Secret Access Key');
    return missing;
  }

  function fillForm(profile) {
    $('pfName').value = profile.name || '';
    $('pfEndpoint').value = profile.endpoint || '';
    $('pfRegion').value = profile.region || 'us-east-1';
    $('pfBucket').value = profile.bucket || '';
    $('pfAccessKey').value = profile.accessKeyId || '';
    $('pfSecretKey').value = profile.secretAccessKey || '';
    $('pfForcePathStyle').checked = !!profile.forcePathStyle;
    $('pfPublicBaseUrl').value = profile.publicBaseUrl || '';
  }

  function clearForm() {
    fillForm({
      name: '', endpoint: '', region: 'us-east-1', bucket: '',
      accessKeyId: '', secretAccessKey: '', forcePathStyle: false, publicBaseUrl: ''
    });
  }

  function fillPreset() {
    fillForm({
      name: 'Local MinIO',
      endpoint: 'http://localhost:9000',
      region: 'us-east-1',
      bucket: 'shipdrop',
      accessKeyId: 'minioadmin',
      secretAccessKey: 'minioadmin',
      forcePathStyle: true,
      publicBaseUrl: 'http://localhost:9000/shipdrop'
    });
    $('pfEndpoint').placeholder = 'http://localhost:9000';
    $('pfPublicBaseUrl').placeholder = 'https://dxxxx.cloudfront.net';
    $('r2Hint').hidden = true;
  }

  function fillR2Preset() {
    fillForm({
      name: 'Cloudflare R2',
      endpoint: 'https://<ACCOUNT_ID>.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'shipdrop',
      accessKeyId: '',
      secretAccessKey: '',
      forcePathStyle: false,
      publicBaseUrl: ''
    });
    $('pfEndpoint').placeholder = 'https://<ACCOUNT_ID>.r2.cloudflarestorage.com';
    $('pfPublicBaseUrl').placeholder = 'https://pub-xxxx.r2.dev';
    $('r2Hint').hidden = false;
  }

  function renderProfileSelect() {
    var select = $('profileSelect');
    select.innerHTML = '';
    var placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = profiles.length ? '— Select a profile —' : '— No saved profiles —';
    select.appendChild(placeholder);
    profiles.forEach(function (p) {
      var opt = document.createElement('option');
      opt.value = String(p.id);
      opt.textContent = p.name || ('Profile ' + p.id);
      select.appendChild(opt);
    });
    select.value = currentProfileId ? String(currentProfileId) : '';
  }

  async function loadProfiles(preferredId) {
    profiles = await dbGetAll();
    profiles.sort(function (a, b) {
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
    if (preferredId !== undefined && preferredId !== null) {
      currentProfileId = preferredId;
    } else {
      var saved = null;
      try {
        var raw = localStorage.getItem(SELECTED_KEY);
        if (raw) saved = Number(raw);
      } catch (e) { saved = null; }
      if (saved && profiles.some(function (p) { return p.id === saved; })) {
        currentProfileId = saved;
      } else if (!profiles.some(function (p) { return p.id === currentProfileId; })) {
        currentProfileId = profiles.length ? profiles[0].id : null;
      }
    }
    renderProfileSelect();
    var active = profiles.find(function (p) { return p.id === currentProfileId; });
    if (active) fillForm(active);
    else clearForm();
    if (currentProfileId) {
      try { localStorage.setItem(SELECTED_KEY, String(currentProfileId)); } catch (e) {}
    }
  }

  async function saveProfile() {
    var p = getFormProfile();
    var missing = missingConfigFields(p);
    if (!p.name) missing.unshift('Profile Name');
    if (missing.length) {
      setStatus($('profileStatus'), 'Missing: ' + missing.join(', '), 'err');
      return;
    }
    try {
      var toSave = {
        name: p.name,
        endpoint: p.endpoint,
        region: p.region,
        bucket: p.bucket,
        accessKeyId: p.accessKeyId,
        secretAccessKey: p.secretAccessKey,
        forcePathStyle: p.forcePathStyle,
        publicBaseUrl: p.publicBaseUrl
      };
      if (currentProfileId) toSave.id = currentProfileId;
      var id = await dbPut(toSave);
      currentProfileId = id;
      try { localStorage.setItem(SELECTED_KEY, String(id)); } catch (e) {}
      await loadProfiles(id);
      setStatus($('profileStatus'), 'Profile saved in browser storage.', 'ok');
      toast('Profile saved');
    } catch (e) {
      setStatus($('profileStatus'), 'Could not save profile: ' + (e && e.message ? e.message : String(e)), 'err');
    }
  }

  async function deleteProfile() {
    if (!currentProfileId) {
      setStatus($('profileStatus'), 'No saved profile selected.', 'err');
      return;
    }
    var active = profiles.find(function (p) { return p.id === currentProfileId; });
    if (!confirm('Delete profile "' + (active && active.name ? active.name : currentProfileId) + '" from this browser?')) return;
    try {
      await dbDelete(currentProfileId);
      currentProfileId = null;
      try { localStorage.removeItem(SELECTED_KEY); } catch (e) {}
      await loadProfiles();
      setStatus($('profileStatus'), 'Profile deleted.', 'ok');
      toast('Profile deleted');
      $('sitesList').innerHTML = '<div class="empty">Select a storage profile to load deployed sites.</div>';
    } catch (e) {
      setStatus($('profileStatus'), 'Could not delete profile: ' + (e && e.message ? e.message : String(e)), 'err');
    }
  }

  async function testConnection() {
    var p = getFormProfile();
    var missing = missingConfigFields(p);
    if (missing.length) {
      setStatus($('profileStatus'), 'Missing: ' + missing.join(', '), 'err');
      return;
    }
    var btn = $('testConnectionBtn');
    btn.disabled = true;
    setStatus($('profileStatus'), 'Testing connection…', 'info');
    try {
      var res = await fetch('/api/test-connection', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: getConfig() })
      });
      var data = await res.json().catch(function () { return { ok: false, error: 'Invalid server response' }; });
      if (res.ok && data.ok) {
        clearApiBanner();
        setStatus($('profileStatus'), 'Connection OK · bucket "' + data.bucket + '" at ' + data.endpoint, 'ok');
      } else {
        var connErr = surfaceApiFailure(res, data, 'Connection failed');
        setStatus($('profileStatus'), 'Connection failed: ' + connErr, 'err');
      }
    } catch (e) {
      setStatus($('profileStatus'), 'Connection failed: ' + (e && e.message ? e.message : String(e)), 'err');
    } finally {
      btn.disabled = false;
    }
  }

  function exportProfiles() {
    var payload = profiles.map(function (p) {
      return {
        name: p.name || '',
        endpoint: p.endpoint || '',
        region: p.region || '',
        bucket: p.bucket || '',
        accessKeyId: p.accessKeyId || '',
        secretAccessKey: p.secretAccessKey || '',
        forcePathStyle: !!p.forcePathStyle,
        publicBaseUrl: p.publicBaseUrl || ''
      };
    });
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'shipdrop-profiles.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast('Exported ' + payload.length + ' profile(s)');
  }

  async function importProfilesFromText(text) {
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      throw new Error('File is not valid JSON');
    }
    var list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.profiles) ? parsed.profiles : null);
    if (!list) throw new Error('JSON must be an array of profiles or { "profiles": [...] }');
    var count = 0;
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      var profile = {
        name: String(item.name || ('Imported Profile ' + (i + 1))),
        endpoint: typeof item.endpoint === 'string' ? item.endpoint : '',
        region: typeof item.region === 'string' && item.region ? item.region : 'us-east-1',
        bucket: typeof item.bucket === 'string' ? item.bucket : '',
        accessKeyId: typeof item.accessKeyId === 'string' ? item.accessKeyId : '',
        secretAccessKey: typeof item.secretAccessKey === 'string' ? item.secretAccessKey : '',
        forcePathStyle: !!item.forcePathStyle,
        publicBaseUrl: typeof item.publicBaseUrl === 'string' ? item.publicBaseUrl : ''
      };
      await dbPut(profile);
      count += 1;
    }
    await loadProfiles();
    setStatus($('profileStatus'), 'Imported ' + count + ' profile(s).', 'ok');
    toast('Imported ' + count + ' profile(s)');
  }

  /* ---------- File staging ---------- */

  function addStaged(file, path) {
    staged.push({ file: file, path: path || file.name || 'file' });
  }

  function totalStagedBytes() {
    var total = 0;
    staged.forEach(function (item) { total += item.file.size || 0; });
    return total;
  }

  function renderStaged() {
    var list = $('stagedList');
    var summary = $('stagedSummary');
    var clearBtn = $('clearStagedBtn');
    if (!staged.length) {
      list.innerHTML = '';
      list.classList.remove('has-items');
      summary.textContent = 'No files staged yet.';
      clearBtn.style.display = 'none';
      return;
    }
    list.classList.add('has-items');
    clearBtn.style.display = 'inline-flex';
    summary.textContent = staged.length + ' file' + (staged.length === 1 ? '' : 's') + ' staged · ' + formatBytes(totalStagedBytes());
    list.innerHTML = staged.map(function (item) {
      return '<div class="staged-item"><span class="staged-path">' + escapeHtml(item.path) + '</span>' +
        '<span class="staged-size">' + escapeHtml(formatBytes(item.file.size || 0)) + '</span></div>';
    }).join('');
  }

  function traverseEntry(entry, prefix) {
    return new Promise(function (resolve) {
      if (entry.isFile) {
        entry.file(function (file) {
          var p = prefix ? prefix + '/' + entry.name : entry.name;
          addStaged(file, p);
          resolve();
        }, function () { resolve(); });
      } else if (entry.isDirectory) {
        var reader = entry.createReader();
        var nextPrefix = prefix ? prefix + '/' + entry.name : entry.name;
        var readBatch = function () {
          reader.readEntries(function (entries) {
            if (!entries || !entries.length) { resolve(); return; }
            Promise.all(entries.map(function (child) {
              return traverseEntry(child, nextPrefix);
            })).then(readBatch);
          }, function () { resolve(); });
        };
        readBatch();
      } else {
        resolve();
      }
    });
  }

  async function handleDrop(event) {
    event.preventDefault();
    $('dropZone').classList.remove('dragover');
    var dt = event.dataTransfer;
    if (!dt) return;
    var items = dt.items;
    if (items && items.length && typeof items[0].webkitGetAsEntry === 'function') {
      var entries = [];
      for (var i = 0; i < items.length; i++) {
        var en = items[i].webkitGetAsEntry();
        if (en) entries.push(en);
      }
      for (var j = 0; j < entries.length; j++) {
        await traverseEntry(entries[j], '');
      }
    } else if (dt.files) {
      for (var k = 0; k < dt.files.length; k++) {
        addStaged(dt.files[k], dt.files[k].name);
      }
    }
    renderStaged();
  }

  /* ---------- Env vars ---------- */

  function addEnvRow(key, value) {
    var row = document.createElement('div');
    row.className = 'env-row';
    var keyInput = document.createElement('input');
    keyInput.type = 'text';
    keyInput.placeholder = 'KEY';
    keyInput.value = key || '';
    keyInput.setAttribute('aria-label', 'Environment variable key');
    var valInput = document.createElement('input');
    valInput.type = 'text';
    valInput.placeholder = 'value';
    valInput.value = value || '';
    valInput.setAttribute('aria-label', 'Environment variable value');
    var removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn small danger';
    removeBtn.textContent = '✕';
    removeBtn.title = 'Remove variable';
    removeBtn.addEventListener('click', function () {
      row.remove();
      if (!$('envRows').children.length) addEnvRow('', '');
    });
    row.appendChild(keyInput);
    row.appendChild(valInput);
    row.appendChild(removeBtn);
    $('envRows').appendChild(row);
  }

  function collectEnv() {
    var env = {};
    var rows = $('envRows').querySelectorAll('.env-row');
    for (var i = 0; i < rows.length; i++) {
      var inputs = rows[i].querySelectorAll('input');
      var key = inputs[0].value.trim();
      if (!key) continue;
      env[key] = inputs[1].value;
    }
    return env;
  }

  function parseEnvText(text) {
    var out = {};
    var lines = String(text || '').split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line || line.charAt(0) === '#') continue;
      if (line.indexOf('export ') === 0) line = line.slice(7).trim();
      var idx = line.indexOf('=');
      if (idx === -1) continue;
      var key = line.slice(0, idx).trim();
      var value = line.slice(idx + 1).trim();
      if (!key) continue;
      if (value.length >= 2) {
        var first = value.charAt(0);
        var last = value.charAt(value.length - 1);
        if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
          value = value.slice(1, -1);
        }
      }
      out[key] = value;
    }
    return out;
  }

  function importEnvText() {
    var parsed = parseEnvText($('envPaste').value);
    var keys = Object.keys(parsed);
    if (!keys.length) {
      toast('No KEY=VALUE lines found');
      return;
    }
    var existingRows = $('envRows').querySelectorAll('.env-row');
    for (var i = 0; i < existingRows.length; i++) {
      var inputs = existingRows[i].querySelectorAll('input');
      if (!inputs[0].value.trim() && !inputs[1].value.trim()) {
        existingRows[i].remove();
        break;
      }
    }
    keys.forEach(function (key) {
      var rows = $('envRows').querySelectorAll('.env-row');
      for (var j = 0; j < rows.length; j++) {
        var inputs = rows[j].querySelectorAll('input');
        if (inputs[0].value.trim() === key) {
          inputs[1].value = parsed[key];
          return;
        }
      }
      addEnvRow(key, parsed[key]);
    });
    $('envPaste').value = '';
    toast('Imported ' + keys.length + ' variable(s)');
  }

  /* ---------- Deploy ---------- */

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast('Copied to clipboard');
      }).catch(function () { fallbackCopy(text); });
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast('Copied to clipboard');
    } catch (e) {
      toast('Copy failed');
    }
    ta.remove();
  }

  async function deploy() {
    var p = getFormProfile();
    var missing = missingConfigFields(p);
    if (missing.length) {
      setStatus($('deployStatus'), 'Missing storage config: ' + missing.join(', '), 'err');
      return;
    }
    if (!staged.length) {
      setStatus($('deployStatus'), 'Add at least one file first.', 'err');
      return;
    }
    var btn = $('deployBtn');
    btn.disabled = true;
    setStatus($('deployStatus'), 'Uploading ' + staged.length + ' file(s)…', 'info');
    $('deployResult').innerHTML = '';

    try {
      var form = new FormData();
      form.append('config', JSON.stringify(getConfig()));
      var slug = $('slugInput').value.trim();
      if (slug) form.append('slug', slug);
      form.append('env', JSON.stringify(collectEnv()));
      form.append('paths', JSON.stringify(staged.map(function (s) { return s.path; })));
      staged.forEach(function (item) {
        form.append('files', item.file, item.file.name || 'file');
      });

      var res = await fetch('/api/deploy', { method: 'POST', body: form });
      var data = await res.json().catch(function () { return { ok: false, error: 'Invalid server response' }; });
      if (!res.ok || !data.ok) {
        var deployErr = surfaceApiFailure(res, data, 'Deploy failed');
        setStatus($('deployStatus'), 'Deploy failed: ' + deployErr, 'err');
        return;
      }

      setStatus($('deployStatus'), 'Deployed successfully.', 'ok');
      var directUrl = data.publicUrl;
      var customUrl = publicSiteUrl(data.slug);
      var primaryUrl = authState.publicSitesEnabled ? customUrl : directUrl;
      var urlHtml = authState.publicSitesEnabled
        ? '<div class="result-url"><code>' + escapeHtml(customUrl) + '</code>' +
          '<div class="result-direct"><span>Direct R2/S3:</span> <a href="' + escapeHtml(directUrl) +
          '" target="_blank" rel="noopener">' + escapeHtml(directUrl) + '</a></div></div>'
        : '<div class="result-url"><code>' + escapeHtml(directUrl) + '</code></div>';
      var directAction = authState.publicSitesEnabled
        ? '<a class="btn ghost" target="_blank" rel="noopener" href="' + escapeHtml(directUrl) + '">Direct R2/S3</a>'
        : '';
      var envKeys = data.envKeys || [];
      var box = $('deployResult');
      var emailNote = '';
      if (data.emailNotification && data.emailNotification.sent === false && data.emailNotification.warning) {
        emailNote = '<div class="email-warning" role="status">Deploy notification email was not sent: ' +
          escapeHtml(data.emailNotification.warning) + '</div>';
        showApiBanner('warn', 'Site deployed, but the notification email was not sent.', [data.emailNotification.warning]);
      } else if (data.emailNotification && data.emailNotification.sent) {
        emailNote = '<div class="email-sent">Deploy notification email sent.</div>';
        clearApiBanner();
      }
      box.innerHTML = '<div class="deploy-success">' +
        '<div class="result-title">✓ Site is live</div>' +
        urlHtml +
        '<div class="result-meta">slug <strong>' + escapeHtml(data.slug) + '</strong> · ' +
        escapeHtml(data.fileCount) + ' files · ' + escapeHtml(formatBytes(data.totalBytes)) +
        ' · ENV keys: ' + (envKeys.length ? escapeHtml(envKeys.join(', ')) : 'none') + '</div>' +
        emailNote +
        '<div class="result-actions">' +
        '<a class="btn primary" target="_blank" rel="noopener" href="' + escapeHtml(primaryUrl) + '">Open site</a>' +
        directAction +
        '<button class="btn ghost" id="copyResultBtn" type="button">Copy URL</button>' +
        '</div></div>';
      $('copyResultBtn').addEventListener('click', function () { copyText(primaryUrl); });

      staged = [];
      renderStaged();
      $('slugInput').value = '';
      toast('Deployed ' + data.slug);
      refreshSites();
    } catch (e) {
      setStatus($('deployStatus'), 'Deploy failed: ' + (e && e.message ? e.message : String(e)), 'err');
    } finally {
      btn.disabled = false;
    }
  }

  /* ---------- Sites list ---------- */

  function renderSites(sites) {
    var container = $('sitesList');
    currentSites = sites || [];
    if (!currentSites.length) {
      container.innerHTML = '<div class="empty">No sites deployed yet.</div>';
      return;
    }
    container.innerHTML = currentSites.map(function (site) {
      var envKeys = site.envKeys || [];
      var envHtml = envKeys.length
        ? envKeys.map(function (k) { return '<span class="chip">' + escapeHtml(k) + '</span>'; }).join('')
        : '<span>none</span>';
      var primaryUrl = authState.publicSitesEnabled ? publicSiteUrl(site.slug) : site.publicUrl;
      var urlHtml = authState.publicSitesEnabled
        ? '<div class="site-url"><span>' + escapeHtml(primaryUrl) + '</span>' +
          '<div class="site-url-secondary">Direct R2/S3: ' + escapeHtml(site.publicUrl) + '</div></div>'
        : '<div class="site-url">' + escapeHtml(site.publicUrl) + '</div>';
      var directBtn = authState.publicSitesEnabled
        ? '<a class="btn small ghost" href="' + escapeHtml(site.publicUrl) + '" target="_blank" rel="noopener">Direct R2/S3</a>'
        : '';
      return '<div class="site-card" data-slug="' + escapeHtml(site.slug) + '">' +
        '<div class="site-head">' +
        '<div class="site-identity">' +
        '<div class="site-slug-row">' +
        '<div class="site-slug">' + escapeHtml(site.slug) + '</div>' +
        '<button class="btn small ghost rename-site" type="button" data-slug="' + escapeHtml(site.slug) +
        '" aria-label="Rename site ' + escapeHtml(site.slug) + '">Rename</button>' +
        '</div>' +
        '<div class="site-meta">' + escapeHtml(formatDate(site.createdAt)) + ' · ' +
        escapeHtml(site.fileCount) + ' files · ' + escapeHtml(formatBytes(site.totalBytes)) + '</div>' +
        '</div>' +
        '<div class="site-actions">' +
        '<a class="btn small primary" href="' + escapeHtml(primaryUrl) + '" target="_blank" rel="noopener">Open</a>' +
        directBtn +
        '<button class="btn small danger delete-site" type="button" data-slug="' + escapeHtml(site.slug) + '">Delete</button>' +
        '</div>' +
        '</div>' +
        urlHtml +
        '<div class="site-env"><span>ENV:</span> ' + envHtml + '</div>' +
        '</div>';
    }).join('');
  }

  function focusRenameButton(slug) {
    var cards = document.querySelectorAll('.site-card');
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute('data-slug') === slug) {
        var btn = cards[i].querySelector('.rename-site');
        if (btn) { btn.focus(); return; }
      }
    }
  }

  function openRenameEditor(slug) {
    var cards = document.querySelectorAll('.site-card');
    var card = null;
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute('data-slug') === slug) { card = cards[i]; break; }
    }
    if (!card) return;
    var identity = card.querySelector('.site-identity');
    if (!identity) return;
    var inputId = 'rename-input-' + slug;
    var errorId = 'rename-error-' + slug;
    var form = document.createElement('form');
    form.className = 'rename-form';
    form.noValidate = true;
    form.setAttribute('aria-label', 'Rename site ' + slug);
    form.innerHTML = '<label class="visually-hidden" for="' + escapeHtml(inputId) + '">New slug</label>' +
      '<input class="rename-input" type="text" id="' + escapeHtml(inputId) +
      '" name="newSlug" value="' + escapeHtml(slug) +
      '" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done" aria-describedby="' +
      escapeHtml(errorId) + '" required maxlength="63" />' +
      '<button class="btn small primary" type="submit">Save</button>' +
      '<button class="btn small ghost rename-cancel" type="button">Cancel</button>' +
      '<div class="rename-error" id="' + escapeHtml(errorId) + '" role="alert" aria-live="assertive" hidden></div>';
    identity.innerHTML = '';
    identity.appendChild(form);
    var input = form.querySelector('input');
    var errorEl = form.querySelector('.rename-error');
    var saveBtn = form.querySelector('button[type="submit"]');
    var cancelBtn = form.querySelector('.rename-cancel');

    function setRenameError(message) {
      if (!message) {
        errorEl.hidden = true;
        errorEl.textContent = '';
        input.removeAttribute('aria-invalid');
        return;
      }
      errorEl.textContent = message;
      errorEl.hidden = false;
      input.setAttribute('aria-invalid', 'true');
    }

    function cancelRename() {
      renderSites(currentSites);
      focusRenameButton(slug);
    }

    input.addEventListener('input', function () {
      if (!errorEl.hidden) setRenameError('');
    });
    input.addEventListener('keydown', function (event) {
      if (event.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        submitRename();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        cancelRename();
      }
    });
    cancelBtn.addEventListener('click', cancelRename);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      submitRename();
    });

    async function submitRename() {
      var raw = input.value;
      var next = sanitizeSlugClient(raw);
      if (!raw || !next || next !== raw) {
        setRenameError('Use lowercase letters, numbers, and hyphens only.');
        input.focus();
        return;
      }
      if (next === slug) {
        setRenameError('New slug must be different from the current slug.');
        input.focus();
        return;
      }
      saveBtn.disabled = true;
      cancelBtn.disabled = true;
      input.disabled = true;
      setRenameError('');
      try {
        var res = await fetch('/api/sites/' + encodeURIComponent(slug), {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ config: getConfig(), newSlug: next })
        });
        var data = await res.json().catch(function () { return { ok: false, error: 'Invalid server response' }; });
        if (!res.ok || !data.ok) {
          var message = (data && data.error) || ('Rename failed (HTTP ' + res.status + ')');
          if ((data && data.code === 'MALFORMED_ALLOWED_EMAILS') || res.status === 401 || res.status === 403) {
            surfaceApiFailure(res, data, 'Rename failed');
          }
          saveBtn.disabled = false;
          cancelBtn.disabled = false;
          input.disabled = false;
          setRenameError(message);
          input.focus();
          return;
        }
        toast('Renamed ' + slug + ' to ' + data.slug);
        if (data.emailNotification && data.emailNotification.sent === false && data.emailNotification.warning) {
          showApiBanner('warn', 'Site renamed, but the notification email was not sent.', [data.emailNotification.warning]);
        } else if (data.emailNotification && data.emailNotification.sent) {
          clearApiBanner();
        }
        refreshSites();
      } catch (e) {
        saveBtn.disabled = false;
        cancelBtn.disabled = false;
        input.disabled = false;
        setRenameError('Rename failed: ' + (e && e.message ? e.message : String(e)));
        input.focus();
      }
    }

    input.focus();
    input.select();
  }

  async function refreshSites() {
    var p = getFormProfile();
    var missing = missingConfigFields(p);
    if (missing.length) {
      $('sitesList').innerHTML = '<div class="empty">Fill in the storage profile to load deployed sites.</div>';
      return;
    }
    var btn = $('refreshSitesBtn');
    btn.disabled = true;
    $('sitesList').innerHTML = '<div class="empty">Loading sites…</div>';
    try {
      var res = await fetch('/api/sites', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: getConfig() })
      });
      var data = await res.json().catch(function () { return { ok: false, error: 'Invalid server response' }; });
      if (!res.ok || !data.ok) {
        var sitesErr = surfaceApiFailure(res, data, 'Could not load sites');
        $('sitesList').innerHTML = '<div class="empty">Could not load sites: ' + escapeHtml(sitesErr) + '</div>';
        return;
      }
      renderSites(data.sites || []);
    } catch (e) {
      $('sitesList').innerHTML = '<div class="empty">Could not load sites: ' + escapeHtml(e && e.message ? e.message : String(e)) + '</div>';
    } finally {
      btn.disabled = false;
    }
  }

  async function deleteSite(slug) {
    if (!confirm('Delete site "' + slug + '" and all its files?')) return;
    var p = getFormProfile();
    var missing = missingConfigFields(p);
    if (missing.length) {
      toast('Missing storage config');
      return;
    }
    try {
      var res = await fetch('/api/sites/' + encodeURIComponent(slug) + '/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: getConfig() })
      });
      var data = await res.json().catch(function () { return { ok: false, error: 'Invalid server response' }; });
      if (!res.ok || !data.ok) {
        var delErr = surfaceApiFailure(res, data, 'Delete failed');
        toast('Delete failed: ' + delErr);
        return;
      }
      toast('Deleted ' + slug + ' (' + data.deletedCount + ' objects)');
      if (data.emailNotification && data.emailNotification.sent === false && data.emailNotification.warning) {
        showApiBanner('warn', 'Site deleted, but the notification email was not sent.', [data.emailNotification.warning]);
      } else if (data.emailNotification && data.emailNotification.sent) {
        clearApiBanner();
      }
      refreshSites();
    } catch (e) {
      toast('Delete failed: ' + (e && e.message ? e.message : String(e)));
    }
  }

  /* ---------- Wiring ---------- */

  $('saveProfileBtn').addEventListener('click', saveProfile);
  $('deleteProfileBtn').addEventListener('click', deleteProfile);
  $('presetBtn').addEventListener('click', function () {
    fillPreset();
    setStatus($('profileStatus'), 'Local MinIO preset filled. Click "Save Profile" to keep it.', 'info');
  });
  $('r2PresetBtn').addEventListener('click', function () {
    fillR2Preset();
    setStatus($('profileStatus'), 'Cloudflare R2 preset filled. Replace <ACCOUNT_ID>, add your R2 API token keys, then click "Save Profile".', 'info');
  });
  $('testConnectionBtn').addEventListener('click', testConnection);
  $('exportBtn').addEventListener('click', exportProfiles);
  $('importBtn').addEventListener('click', function () { $('importInput').click(); });
  $('importInput').addEventListener('change', async function (event) {
    var file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      var text = await file.text();
      await importProfilesFromText(text);
    } catch (e) {
      setStatus($('profileStatus'), 'Import failed: ' + (e && e.message ? e.message : String(e)), 'err');
    } finally {
      event.target.value = '';
    }
  });

  $('newProfileBtn').addEventListener('click', function () {
    currentProfileId = null;
    renderProfileSelect();
    clearForm();
    setStatus($('profileStatus'), 'New profile (not saved).', 'info');
  });

  $('profileSelect').addEventListener('change', function (event) {
    var value = event.target.value;
    if (!value) {
      currentProfileId = null;
      clearForm();
      return;
    }
    var id = Number(value);
    var active = profiles.find(function (p) { return p.id === id; });
    currentProfileId = id;
    if (active) fillForm(active);
    try { localStorage.setItem(SELECTED_KEY, String(id)); } catch (e) {}
    setStatus($('profileStatus'), '', '');
    refreshSites();
  });

  $('dropZone').addEventListener('click', function (event) {
    if (event.target && event.target.closest && event.target.closest('button')) return;
    $('fileInput').click();
  });
  $('dropZone').addEventListener('dragover', function (event) {
    event.preventDefault();
    $('dropZone').classList.add('dragover');
  });
  $('dropZone').addEventListener('dragleave', function () {
    $('dropZone').classList.remove('dragover');
  });
  $('dropZone').addEventListener('drop', handleDrop);

  $('selectFilesBtn').addEventListener('click', function (event) {
    event.stopPropagation();
    $('fileInput').click();
  });
  $('selectFolderBtn').addEventListener('click', function (event) {
    event.stopPropagation();
    $('folderInput').click();
  });
  $('fileInput').addEventListener('change', function (event) {
    var files = event.target.files || [];
    for (var i = 0; i < files.length; i++) addStaged(files[i], files[i].name);
    renderStaged();
    event.target.value = '';
  });
  $('folderInput').addEventListener('change', function (event) {
    var files = event.target.files || [];
    for (var i = 0; i < files.length; i++) {
      addStaged(files[i], files[i].webkitRelativePath || files[i].name);
    }
    renderStaged();
    event.target.value = '';
  });
  $('clearStagedBtn').addEventListener('click', function () {
    staged = [];
    renderStaged();
  });

  $('addEnvBtn').addEventListener('click', function () { addEnvRow('', ''); });
  $('importEnvBtn').addEventListener('click', importEnvText);
  $('deployBtn').addEventListener('click', deploy);
  $('refreshSitesBtn').addEventListener('click', refreshSites);
  $('sitesList').addEventListener('click', function (event) {
    var target = event.target;
    if (target && target.closest) {
      var renameBtn = target.closest('.rename-site');
      if (renameBtn) {
        event.preventDefault();
        openRenameEditor(renameBtn.getAttribute('data-slug'));
        return;
      }
      var btn = target.closest('.delete-site');
      if (btn) deleteSite(btn.getAttribute('data-slug'));
    }
  });

  $('emailForm').addEventListener('submit', async function (event) {
    event.preventDefault();
    var email = $('authEmail').value.trim();
    if (!email) {
      setAuthError('Enter your email address.', []);
      return;
    }
    var btn = $('sendCodeBtn');
    btn.disabled = true;
    setAuthNotice('');
    try {
      await requestOtp(email);
    } catch (e) {
      setAuthError('Could not send code: ' + (e && e.message ? e.message : String(e)), []);
    } finally {
      btn.disabled = false;
    }
  });

  $('otpForm').addEventListener('submit', async function (event) {
    event.preventDefault();
    var otp = $('authOtp').value.trim();
    if (!/^[0-9]{6}$/.test(otp)) {
      setAuthError('Enter the 6-digit code from your email.', []);
      return;
    }
    var btn = $('verifyCodeBtn');
    btn.disabled = true;
    try {
      var res = await fetch('/api/auth/sign-in/email-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ email: pendingEmail, otp: otp })
      });
      var data = await res.json().catch(function () { return { ok: false, error: 'Invalid server response' }; });
      if (!res.ok || !data.ok) {
        if (data && data.code === 'MALFORMED_ALLOWED_EMAILS') {
          hideGate();
          $('workspace').hidden = true;
          showConfigError(data);
          return;
        }
        setAuthError((data && data.error) || ('Sign in failed (HTTP ' + res.status + ')'), malformedDetails(data));
        return;
      }
      authState.authenticated = true;
      authState.user = data.user || { email: pendingEmail };
      clearApiBanner();
      hideGate();
      $('authUserArea').hidden = false;
      $('authUserEmail').textContent = (authState.user && authState.user.email) || pendingEmail;
      $('workspace').hidden = false;
      toast('Signed in');
      await initWorkspaceData();
    } catch (e) {
      setAuthError('Sign in failed: ' + (e && e.message ? e.message : String(e)), []);
    } finally {
      btn.disabled = false;
    }
  });

  $('changeEmailBtn').addEventListener('click', function () {
    pendingEmail = '';
    showGateStep1('');
  });

  $('resendCodeBtn').addEventListener('click', async function () {
    if (!pendingEmail) {
      showGateStep1('Enter your email address first.');
      return;
    }
    var btn = $('resendCodeBtn');
    btn.disabled = true;
    try {
      await requestOtp(pendingEmail);
    } catch (e) {
      setAuthError('Could not resend code: ' + (e && e.message ? e.message : String(e)), []);
    } finally {
      btn.disabled = false;
    }
  });

  $('signOutBtn').addEventListener('click', async function () {
    var btn = $('signOutBtn');
    btn.disabled = true;
    try {
      await fetch('/api/auth/sign-out', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}'
      });
      authState.authenticated = false;
      authState.user = null;
      pendingEmail = '';
      $('authUserArea').hidden = true;
      $('workspace').hidden = true;
      clearApiBanner();
      showGateStep1('');
      toast('Signed out');
    } catch (e) {
      showApiBanner('err', 'Sign out failed: ' + (e && e.message ? e.message : String(e)), []);
    } finally {
      btn.disabled = false;
    }
  });

  addEnvRow('', '');
  loadAuthStatus();
})();
</script>
</body>
</html>`;
