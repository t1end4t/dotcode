import { useEffect, useState } from 'react';
import { Github } from 'lucide-react';
import { readApiJson } from '../useCatalog';

const endpoint = '/api/settings/github-token';
type TokenStatus = { configured: boolean; unreadable?: boolean };

export function GitHubSettings() {
  const [status, setStatus] = useState<TokenStatus>();
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const load = async () => {
    setError('');
    try { setStatus(await readApiJson(await fetch(endpoint, { cache: 'no-store' }))); }
    catch { setError('Could not load GitHub settings. Try again.'); }
  };
  useEffect(() => { void load(); }, []);

  const change = async (method: 'PUT' | 'DELETE', token?: string) => {
    if (pending) return;
    setPending(true); setError(''); setNotice('');
    try {
      const response = await fetch(endpoint, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
      setStatus(await readApiJson(response));
      setEditing(false);
      setNotice(method === 'PUT' ? 'GitHub token saved.' : 'GitHub token removed.');
    } catch (error) { setError(error instanceof Error && !(error instanceof TypeError) ? error.message : 'Could not reach DotCode. Try again.'); }
    finally { setPending(false); }
  };

  return <section className="settings-section" aria-labelledby="github-settings">
    <h3 id="github-settings"><Github size={16} aria-hidden="true" />GitHub token</h3>
    <div className="settings-row">
      <div><strong>{!status ? 'Connection status' : status.unreadable ? 'Saved token unavailable' : status.configured ? 'Token saved' : 'Anonymous access'}</strong>
        <p>{!status ? error || 'Loading GitHub settings…' : status.unreadable ? 'Replace or remove the saved token.'
          : status.configured ? 'Used for GitHub API requests. The saved value is never shown.' : 'Optional. Add a personal access token for higher API limits.'}</p></div>
      {!status && error && <button className="button" onClick={() => void load()}>Retry</button>}
      {status && !editing && <div className="row-actions">
        <button type="button" className="button" disabled={pending} onClick={() => { setEditing(true); setNotice(''); }}>{status.configured ? 'Replace token' : 'Add token'}</button>
        {status.configured && <button type="button" className="button" disabled={pending} onClick={() => void change('DELETE')}>Remove token</button>}
      </div>}
    </div>
    {editing && <form className="workspace-form" onSubmit={event => {
      event.preventDefault();
      const token = new FormData(event.currentTarget).get('token');
      if (typeof token === 'string') void change('PUT', token);
    }}>
      <label>Personal access token<input name="token" type="password" autoFocus autoComplete="off" spellCheck={false} maxLength={255} required readOnly={pending} aria-describedby="github-token-help" /></label>
      <p id="github-token-help">Use a token with only the permissions you need. DotCode does not import credentials from <code>gh</code> or the environment.</p>
      <footer><button type="button" className="button" disabled={pending} onClick={() => { setEditing(false); setError(''); }}>Cancel</button>
        <button className="button primary" disabled={pending}>{pending ? 'Saving…' : 'Save token'}</button></footer>
    </form>}
    {error && status && <p className="library-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
