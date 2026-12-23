import type React from 'react';
import { useState } from 'react';
import type { RelayServer } from '../../types/stores';
import { SlideSwitch } from './SlideSwitch';

const isHttpUrl = (value: string): boolean => {
  try {
    return /^https?:$/.test(new URL(value).protocol);
  } catch {
    return false;
  }
};

interface ServerFormProps {
  server: RelayServer | null; // null adds a new one
  takenNames: string[];
  onSave: (server: RelayServer) => void;
  onCancel: () => void;
}

const ServerForm: React.FC<ServerFormProps> = ({ server, takenNames, onSave, onCancel }) => {
  const [name, setName] = useState(server?.name ?? '');
  const [url, setUrl] = useState(server?.url ?? '');
  const [type, setType] = useState<RelayServer['type']>(server?.type ?? 'http');
  const [headers, setHeaders] = useState(Object.entries(server?.headers ?? {}).map(([key, value]) => ({ key, value })));
  const [error, setError] = useState<string | null>(null);

  const updateHeader = (index: number, change: Partial<{ key: string; value: string }>) =>
    setHeaders(prev => prev.map((h, i) => (i === index ? { ...h, ...change } : h)));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // The name is part of every tool name (`<server>.<tool>`), so it is limited to safe characters.
    const safeName = name
      .trim()
      .replace(/[^\w-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!safeName) return setError('Enter a name with Latin letters or digits.');
    if (takenNames.includes(safeName)) return setError(`There is already a server called "${safeName}".`);
    if (!isHttpUrl(url.trim())) return setError('Enter a URL that starts with http:// or https://.');
    const filled = headers.map(h => ({ key: h.key.trim(), value: h.value.trim() })).filter(h => h.key || h.value);
    if (filled.some(h => !/^[\w!#$%&'*+.^`|~-]+$/.test(h.key))) {
      return setError('Every header needs a name without spaces, for example Authorization.');
    }
    onSave({
      name: safeName,
      url: url.trim(),
      type,
      headers: Object.fromEntries(filled.map(h => [h.key, h.value])),
      enabled: server?.enabled ?? true,
    });
  };

  return (
    <form className="ase-relay-form" onSubmit={handleSubmit}>
      <div className="ase-relay-form-row">
        <input
          type="text"
          className="ase-input ase-relay-name-input"
          value={name}
          onChange={e => setName(e.target.value)}
          placeholder="Name"
          aria-label="Server name"
          autoFocus
        />
        <input
          type="text"
          className="ase-input ase-input--mono ase-relay-grow"
          value={url}
          onChange={e => setUrl(e.target.value)}
          placeholder="https://example.com/mcp"
          aria-label="Server URL"
        />
        <select
          className="ase-select"
          value={type}
          onChange={e => setType(e.target.value as RelayServer['type'])}
          aria-label="Server type">
          <option value="http">HTTP</option>
          <option value="sse">SSE</option>
        </select>
      </div>

      {headers.map((header, index) => (
        <div key={index} className="ase-relay-form-row">
          <input
            type="text"
            className="ase-input ase-relay-name-input"
            value={header.key}
            onChange={e => updateHeader(index, { key: e.target.value })}
            placeholder="Header"
            aria-label="Header name"
          />
          <input
            type="text"
            className="ase-input ase-input--mono ase-relay-grow"
            value={header.value}
            onChange={e => updateHeader(index, { value: e.target.value })}
            placeholder="Value"
            aria-label="Header value"
            autoComplete="off"
          />
          <button
            type="button"
            className="ase-icon-btn"
            aria-label="Remove header"
            onClick={() => setHeaders(prev => prev.filter((_, i) => i !== index))}>
            <span className="material-symbols-outlined notranslate" aria-hidden="true">
              close
            </span>
          </button>
        </div>
      ))}

      {error && <div className="ase-relay-error">{error}</div>}

      <div className="ase-relay-form-footer">
        <button
          type="button"
          className="ase-text-btn"
          onClick={() => setHeaders(prev => [...prev, { key: '', value: '' }])}>
          <span className="material-symbols-outlined notranslate" aria-hidden="true">
            add
          </span>
          Add header
        </button>
        <div className="ase-footer-actions">
          <button type="button" className="ase-text-btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="ase-primary-btn">
            {server ? 'Save' : 'Add'}
          </button>
        </div>
      </div>
    </form>
  );
};

interface RelayServersProps {
  servers: RelayServer[];
  errors: Record<string, string>;
  onChange: (servers: RelayServer[]) => void;
}

/** The user's own MCP servers that are reached through the relay: add, edit, switch on/off, delete. */
export const RelayServers: React.FC<RelayServersProps> = ({ servers, errors, onChange }) => {
  /** Name of the server being edited, '' for a new one, null for none. */
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const save = (original: string | null, next: RelayServer) => {
    onChange(original === null ? [...servers, next] : servers.map(s => (s.name === original ? next : s)));
    setEditing(null);
  };

  const form = (server: RelayServer | null) => (
    <ServerForm
      key={server?.name ?? ''}
      server={server}
      takenNames={servers.filter(s => s !== server).map(s => s.name)}
      onSave={next => save(server?.name ?? null, next)}
      onCancel={() => setEditing(null)}
    />
  );

  return (
    <div className="ase-relay-servers">
      <div className="ase-summary-row">
        <span>{servers.length === 0 ? 'Add your MCP servers to use their tools' : 'Your servers'}</span>
        <button type="button" className="ase-text-btn" onClick={() => setEditing('')} disabled={editing === ''}>
          <span className="material-symbols-outlined notranslate" aria-hidden="true">
            add
          </span>
          Add server
        </button>
      </div>

      {servers.map(server =>
        editing === server.name ? (
          form(server)
        ) : (
          <div key={server.name} className="ase-relay-server">
            <div className="ase-relay-server-info">
              <div className="ase-relay-server-title">
                <span className="ase-server-name">{server.name}</span>
                <span className="ase-transport-chip">{server.type}</span>
              </div>
              <div className="ase-relay-server-url" title={server.url}>
                {server.url}
              </div>
              {server.enabled && errors[server.name] && <div className="ase-relay-error">{errors[server.name]}</div>}
            </div>
            <button
              type="button"
              className="ase-icon-btn"
              aria-label={`Edit server ${server.name}`}
              onClick={() => setEditing(server.name)}>
              <span className="material-symbols-outlined notranslate" aria-hidden="true">
                edit
              </span>
            </button>
            {confirmDelete === server.name ? (
              <button
                type="button"
                className="ase-text-btn ase-relay-delete"
                autoFocus
                onBlur={() => setConfirmDelete(null)}
                onClick={() => {
                  setConfirmDelete(null);
                  onChange(servers.filter(s => s !== server));
                }}>
                Delete?
              </button>
            ) : (
              <button
                type="button"
                className="ase-icon-btn"
                aria-label={`Delete server ${server.name}`}
                onClick={() => setConfirmDelete(server.name)}>
                <span className="material-symbols-outlined notranslate" aria-hidden="true">
                  delete
                </span>
              </button>
            )}
            <SlideSwitch
              size="sm"
              checked={server.enabled}
              ariaLabel={`Toggle server ${server.name}`}
              onChange={enabled => onChange(servers.map(s => (s === server ? { ...s, enabled } : s)))}
            />
          </div>
        ),
      )}

      {editing === '' && form(null)}
    </div>
  );
};
