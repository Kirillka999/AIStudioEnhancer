import { useCallback, useEffect, useRef, useState } from 'react';
import { Card, Field, inputClass, primaryButtonClass, SavedTag } from '@src/ui';
import { getConnectionStatus, getServerConfig, updateServerConfig, type ConnectionType } from '@src/mcp';

const caution = 'text-xs leading-relaxed text-amber-600 dark:text-amber-500';

const useSavedFlash = () => {
  const [saved, setSaved] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flash = useCallback(() => {
    setSaved(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setSaved(false), 1500);
  }, []);
  return { saved, flash };
};

const StatusDot = ({ state }: { state: boolean | null }) => (
  <span
    className={
      'inline-block h-2 w-2 shrink-0 rounded-full ' +
      (state === null ? 'bg-neutral-400' : state ? 'bg-green-500' : 'bg-amber-500')
    }
  />
);

const Options = () => {
  const version = chrome.runtime.getManifest().version;

  const [uri, setUri] = useState('');
  const [ctype, setCtype] = useState<ConnectionType>('sse');
  const [isRelay, setIsRelay] = useState(false);
  const [connected, setConnected] = useState<boolean | null>(null);
  const [mcpErr, setMcpErr] = useState('');
  const { saved: mcpSaved, flash: mcpFlash } = useSavedFlash();

  useEffect(() => {
    getServerConfig()
      .then(cfg => {
        setUri(cfg.uri);
        setCtype(cfg.connectionType);
        setIsRelay(cfg.mode === 'relay');
      })
      .catch(e => setMcpErr(String(e)));
  }, []);

  useEffect(() => {
    let active = true;
    const poll = () =>
      getConnectionStatus()
        .then(s => active && setConnected(s.isConnected))
        .catch(() => active && setConnected(null));
    poll();
    const iv = setInterval(poll, 5000);
    return () => {
      active = false;
      clearInterval(iv);
    };
  }, []);

  const saveServer = async () => {
    setMcpErr('');
    try {
      await updateServerConfig({ uri: uri.trim(), connectionType: ctype });
      mcpFlash();
    } catch (e) {
      setMcpErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      <div className="mx-auto flex max-w-[680px] flex-col gap-6 px-5 py-10">
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <img src="/icon-128.png" alt="AIStudioEnhancer Logo" className="h-8 w-8" />
            <div>
              <h1 className="text-lg font-semibold">AIStudioEnhancer</h1>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">Settings · v{version}</p>
            </div>
          </div>
        </header>

        <Card title="MCP server" description="Where AIStudioEnhancer finds your tools, usually the local proxy.">
          <Field label="Server URL">
            <div className="flex items-center gap-3">
              <input
                className={inputClass}
                placeholder="http://localhost:3006/sse"
                value={uri}
                onChange={e => setUri(e.target.value)}
              />
              <span className="flex items-center gap-1.5 whitespace-nowrap text-xs text-neutral-500 dark:text-neutral-400">
                <StatusDot state={connected} />
                {connected === null ? 'Unknown' : connected ? 'Connected' : 'Disconnected'}
              </span>
            </div>
          </Field>
          <Field label="Transport">
            <select className={inputClass} value={ctype} onChange={e => setCtype(e.target.value as ConnectionType)}>
              <option value="sse">SSE</option>
              <option value="websocket">WebSocket</option>
              <option value="streamable-http">Streamable HTTP</option>
            </select>
          </Field>
          {isRelay ? (
            <p className={caution}>
              AIStudioEnhancer uses the MCP relay now, and the status above is the relay's. This server is used after
              you switch to Local server in AI Studio: Run settings, MCP, Edit.
            </p>
          ) : null}
          <div className="flex items-center gap-3">
            <button type="button" className={primaryButtonClass} onClick={saveServer}>
              Save
            </button>
            <SavedTag show={mcpSaved} />
            {mcpErr ? <span className={caution}>{mcpErr}</span> : null}
          </div>
        </Card>
      </div>
    </div>
  );
};

export default Options;
