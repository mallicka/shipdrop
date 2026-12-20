import { useState, type FormEvent } from 'react';

interface AuthGateProps {
  onAuthenticated: () => void;
}

export function AuthGate({ onAuthenticated }: AuthGateProps) {
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [step, setStep] = useState<'email' | 'otp'>('email');
  const [pendingEmail, setPendingEmail] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  async function sendCode(targetEmail: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/auth/email-otp/send-verification-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ email: targetEmail, type: 'sign-in' }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        details?: string[];
      };
      if (!res.ok || !data.ok) {
        setError(data.error || `Could not send code (HTTP ${res.status})`);
        return;
      }
      setPendingEmail(targetEmail);
      setStep('otp');
      setOtp('');
      setNotice('Verification code sent. Check your inbox.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleEmailSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) {
      setError('Enter your email address.');
      return;
    }
    await sendCode(trimmed);
  }

  async function handleOtpSubmit(e: FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(otp.trim())) {
      setError('Enter the 6-digit code from your email.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/auth/sign-in/email-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ email: pendingEmail, otp: otp.trim() }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || `Sign in failed (HTTP ${res.status})`);
        return;
      }
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="auth-gate" aria-labelledby="authGateTitle">
      <div className="auth-shell">
        <h2 id="authGateTitle">Sign in to ShipDrop</h2>
        <p className="hint">We will email you a 6-digit code. No password needed.</p>
        {notice && <div className="alert ok mt">{notice}</div>}
        {error && (
          <div className="alert err mt" role="alert">
            {error}
          </div>
        )}
        {step === 'email' ? (
          <form className="auth-form" onSubmit={handleEmailSubmit} noValidate>
            <div className="field">
              <label htmlFor="authEmail">Email address</label>
              <input
                id="authEmail"
                type="email"
                name="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <button className="btn primary" type="submit" disabled={busy}>
              {busy ? 'Sending…' : 'Send 6-digit code'}
            </button>
          </form>
        ) : (
          <form className="auth-form" onSubmit={handleOtpSubmit} noValidate>
            <div className="muted">
              Code sent to <strong style={{ color: '#cfe2ff' }}>{pendingEmail}</strong>
            </div>
            <div className="field">
              <label htmlFor="authOtp">Verification code</label>
              <input
                id="authOtp"
                className="otp-input"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                required
              />
            </div>
            <button className="btn primary" type="submit" disabled={busy}>
              {busy ? 'Verifying…' : 'Verify & Sign In'}
            </button>
            <div className="row-between">
              <button
                className="btn ghost small"
                type="button"
                onClick={() => {
                  setStep('email');
                  setError('');
                  setNotice('');
                }}
              >
                Change email
              </button>
              <button
                className="btn ghost small"
                type="button"
                disabled={busy}
                onClick={() => sendCode(pendingEmail)}
              >
                Resend code
              </button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
