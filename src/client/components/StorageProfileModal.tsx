import { useEffect, useRef, useState } from 'react';
import { db, profileToConfig, type StorageProfile } from '../db';

interface StorageProfileModalProps {
  open: boolean;
  profiles: StorageProfile[];
  activeId: number | null;
  onClose: () => void;
  onSelect: (id: number) => void;
  onChanged: () => Promise<void> | void;
  toast: (message: string) => void;
}

interface ProfileForm {
  id?: number;
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  publicBaseUrl: string;
}

const EMPTY_FORM: ProfileForm = {
  name: '',
  endpoint: '',
  region: 'us-east-1',
  bucket: '',
  accessKeyId: '',
  secretAccessKey: '',
  forcePathStyle: false,
  publicBaseUrl: '',
};

function profileToForm(profile: StorageProfile): ProfileForm {
  return {
    id: profile.id,
    name: profile.name || '',
    endpoint: profile.endpoint || '',
    region: profile.region || 'us-east-1',
    bucket: profile.bucket || '',
    accessKeyId: profile.accessKeyId || '',
    secretAccessKey: profile.secretAccessKey || '',
    forcePathStyle: Boolean(profile.forcePathStyle),
    publicBaseUrl: profile.publicBaseUrl || '',
  };
}

function missingFields(form: ProfileForm): string[] {
  const missing: string[] = [];
  if (!form.name.trim()) missing.push('Profile Name');
  if (!form.region.trim()) missing.push('Region');
  if (!form.bucket.trim()) missing.push('Bucket Name');
  if (!form.accessKeyId.trim()) missing.push('Access Key ID');
  if (!form.secretAccessKey) missing.push('Secret Access Key');
  return missing;
}

export function StorageProfileModal({
  open,
  profiles,
  activeId,
  onClose,
  onSelect,
  onChanged,
  toast,
}: StorageProfileModalProps) {
  const [form, setForm] = useState<ProfileForm>(EMPTY_FORM);
  const [status, setStatus] = useState('');
  const [statusKind, setStatusKind] = useState<'ok' | 'err' | 'info' | ''>('');
  const [busy, setBusy] = useState(false);
  const importRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const active = profiles.find((p) => p.id === activeId);
    setForm(active ? profileToForm(active) : EMPTY_FORM);
    setStatus('');
  }, [open, activeId, profiles]);

  if (!open) return null;

  const setField = <K extends keyof ProfileForm>(key: K, value: ProfileForm[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  function applyMinioPreset() {
    setForm({
      ...EMPTY_FORM,
      name: 'Local MinIO',
      endpoint: 'http://localhost:9000',
      region: 'us-east-1',
      bucket: 'shipdrop',
      accessKeyId: 'minioadmin',
      secretAccessKey: 'minioadmin',
      forcePathStyle: true,
      publicBaseUrl: 'http://localhost:9000/shipdrop',
    });
    setStatus('Local MinIO preset filled in.');
    setStatusKind('info');
  }

  function applyAwsPreset() {
    setForm({
      ...EMPTY_FORM,
      name: 'AWS S3',
      endpoint: '',
      region: 'us-east-1',
      forcePathStyle: false,
    });
    setStatus('AWS S3 preset filled in. Add your bucket, keys and optional CloudFront URL.');
    setStatusKind('info');
  }

  function applyR2Preset() {
    setForm({
      ...EMPTY_FORM,
      name: 'Cloudflare R2',
      endpoint: 'https://<ACCOUNT_ID>.r2.cloudflarestorage.com',
      region: 'auto',
      forcePathStyle: false,
    });
    setStatus('R2 preset filled in. Replace <ACCOUNT_ID> and add your R2 API token.');
    setStatusKind('info');
  }

  async function saveProfile() {
    const missing = missingFields(form);
    if (missing.length) {
      setStatus(`Missing: ${missing.join(', ')}`);
      setStatusKind('err');
      return;
    }
    setBusy(true);
    try {
      const row: StorageProfile = {
        name: form.name.trim(),
        endpoint: form.endpoint.trim(),
        region: form.region.trim(),
        bucket: form.bucket.trim(),
        accessKeyId: form.accessKeyId.trim(),
        secretAccessKey: form.secretAccessKey,
        forcePathStyle: form.forcePathStyle,
        publicBaseUrl: form.publicBaseUrl.trim(),
        updatedAt: new Date().toISOString(),
      };
      let id: number;
      if (form.id) {
        row.id = form.id;
        await db.profiles.put(row);
        id = form.id;
      } else {
        id = await db.profiles.add(row);
      }
      await onChanged();
      onSelect(id);
      toast('Profile saved');
      setForm((prev) => ({ ...prev, id }));
      setStatus('Profile saved in this browser (Dexie).');
      setStatusKind('ok');
    } catch (err) {
      setStatus(`Could not save profile: ${err instanceof Error ? err.message : String(err)}`);
      setStatusKind('err');
    } finally {
      setBusy(false);
    }
  }

  async function testConnection() {
    const missing = missingFields(form);
    if (missing.length) {
      setStatus(`Missing: ${missing.join(', ')}`);
      setStatusKind('err');
      return;
    }
    setBusy(true);
    setStatus('Testing connection…');
    setStatusKind('info');
    try {
      const config = profileToConfig({
        ...form,
        updatedAt: new Date().toISOString(),
      });
      const res = await fetch('/api/test-connection', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        bucket?: string;
        endpoint?: string;
      };
      if (res.ok && data.ok) {
        setStatus(`Connection OK · bucket "${data.bucket}" at ${data.endpoint}`);
        setStatusKind('ok');
      } else {
        setStatus(`Connection failed: ${data.error || `HTTP ${res.status}`}`);
        setStatusKind('err');
      }
    } catch (err) {
      setStatus(`Connection failed: ${err instanceof Error ? err.message : String(err)}`);
      setStatusKind('err');
    } finally {
      setBusy(false);
    }
  }

  async function deleteProfile() {
    if (!form.id) {
      setStatus('Select a saved profile first.');
      setStatusKind('err');
      return;
    }
    if (!window.confirm(`Delete profile "${form.name || form.id}" from this browser?`)) return;
    await db.profiles.delete(form.id);
    await onChanged();
    toast('Profile deleted');
    setForm(EMPTY_FORM);
    setStatus('Profile deleted.');
    setStatusKind('ok');
  }

  function exportProfiles() {
    const payload = profiles.map((p) => ({
      name: p.name || '',
      endpoint: p.endpoint || '',
      region: p.region || '',
      bucket: p.bucket || '',
      accessKeyId: p.accessKeyId || '',
      secretAccessKey: p.secretAccessKey || '',
      forcePathStyle: Boolean(p.forcePathStyle),
      publicBaseUrl: p.publicBaseUrl || '',
    }));
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'shipdrop-profiles.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`Exported ${payload.length} profile(s)`);
  }

  async function importProfiles(file: File) {
    try {
      const parsed: unknown = JSON.parse(await file.text());
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { profiles?: unknown }).profiles)
          ? (parsed as { profiles: unknown[] }).profiles
          : null;
      if (!list) throw new Error('JSON must be an array of profiles or { "profiles": [...] }');
      const now = new Date().toISOString();
      let count = 0;
      for (let i = 0; i < list.length; i++) {
        const item = list[i] as Record<string, unknown>;
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        await db.profiles.add({
          name: String(item.name || `Imported Profile ${i + 1}`),
          endpoint: typeof item.endpoint === 'string' ? item.endpoint : '',
          region: typeof item.region === 'string' && item.region ? item.region : 'us-east-1',
          bucket: typeof item.bucket === 'string' ? item.bucket : '',
          accessKeyId: typeof item.accessKeyId === 'string' ? item.accessKeyId : '',
          secretAccessKey: typeof item.secretAccessKey === 'string' ? item.secretAccessKey : '',
          forcePathStyle: Boolean(item.forcePathStyle),
          publicBaseUrl: typeof item.publicBaseUrl === 'string' ? item.publicBaseUrl : '',
          updatedAt: now,
        });
        count += 1;
      }
      await onChanged();
      toast(`Imported ${count} profile(s)`);
      setStatus(`Imported ${count} profile(s).`);
      setStatusKind('ok');
    } catch (err) {
      setStatus(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
      setStatusKind('err');
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Storage profiles">
      <div className="modal narrow">
        <div className="modal-head">
          <div>
            <h2>Storage Profiles</h2>
            <p className="hint">
              Profiles live only in your browser (Dexie IndexedDB). Credentials are sent per request and never stored on the server.
            </p>
          </div>
          <button className="btn small ghost" type="button" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="field">
          <label htmlFor="profileSelectModal">Saved Profile</label>
          <select
            id="profileSelectModal"
            value={form.id ? String(form.id) : ''}
            onChange={(e) => {
              const id = Number(e.target.value);
              if (!id) {
                setForm(EMPTY_FORM);
                return;
              }
              const found = profiles.find((p) => p.id === id);
              if (found) {
                setForm(profileToForm(found));
                onSelect(id);
              }
            }}
          >
            <option value="">— New profile —</option>
            {profiles.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.name || `Profile ${p.id}`}
              </option>
            ))}
          </select>
        </div>

        <div className="grid-2 mt">
          <div className="field">
            <label htmlFor="pfName">Profile Name</label>
            <input
              id="pfName"
              type="text"
              placeholder="Local MinIO"
              value={form.name}
              onChange={(e) => setField('name', e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="pfRegion">Region</label>
            <input
              id="pfRegion"
              type="text"
              placeholder="us-east-1"
              value={form.region}
              onChange={(e) => setField('region', e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="pfEndpoint">Endpoint URL (optional for AWS)</label>
            <input
              id="pfEndpoint"
              type="url"
              placeholder="http://localhost:9000"
              value={form.endpoint}
              onChange={(e) => setField('endpoint', e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="pfBucket">Bucket Name</label>
            <input
              id="pfBucket"
              type="text"
              placeholder="shipdrop"
              value={form.bucket}
              onChange={(e) => setField('bucket', e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="pfAccessKey">Access Key ID</label>
            <input
              id="pfAccessKey"
              type="text"
              placeholder="minioadmin"
              value={form.accessKeyId}
              onChange={(e) => setField('accessKeyId', e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="pfSecretKey">Secret Access Key</label>
            <input
              id="pfSecretKey"
              type="password"
              placeholder="minioadmin"
              value={form.secretAccessKey}
              onChange={(e) => setField('secretAccessKey', e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="pfPublicBase">Public Base URL / CloudFront URL (optional)</label>
            <input
              id="pfPublicBase"
              type="url"
              placeholder="https://dxxxx.cloudfront.net"
              value={form.publicBaseUrl}
              onChange={(e) => setField('publicBaseUrl', e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="pfForcePath">Path Style</label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, textTransform: 'none', letterSpacing: 0 }}>
              <input
                id="pfForcePath"
                type="checkbox"
                checked={form.forcePathStyle}
                onChange={(e) => setField('forcePathStyle', e.target.checked)}
                style={{ width: 16, height: 16 }}
              />
              Force Path Style
            </label>
          </div>
        </div>

        <div className="row mt">
          <button className="btn primary" type="button" disabled={busy} onClick={saveProfile}>
            Save Profile
          </button>
          <button className="btn" type="button" onClick={applyMinioPreset}>
            ⚡ Local MinIO Preset
          </button>
          <button className="btn" type="button" onClick={applyAwsPreset}>
            ☁ AWS S3 Preset
          </button>
          <button className="btn" type="button" onClick={applyR2Preset}>
            ☁ Cloudflare R2 Preset
          </button>
        </div>
        <div className="row mt-sm">
          <button className="btn" type="button" disabled={busy} onClick={testConnection}>
            Test Connection
          </button>
          <button className="btn ghost" type="button" onClick={exportProfiles}>
            Export Settings (JSON)
          </button>
          <button className="btn ghost" type="button" onClick={() => importRef.current?.click()}>
            Import Settings (JSON)
          </button>
          <input
            ref={importRef}
            className="hidden-input"
            type="file"
            accept=".json,application/json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void importProfiles(file);
              e.target.value = '';
            }}
          />
          <button className="btn danger" type="button" onClick={deleteProfile}>
            Delete Profile
          </button>
        </div>
        {status && <div className={`status ${statusKind}`}>{status}</div>}
      </div>
    </div>
  );
}
