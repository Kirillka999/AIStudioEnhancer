import type React from 'react';
import { useEffect, useState } from 'react';
import { health } from '../../aistudio/health';

const REFRESH_MS = 3000;

function countProblems(): { fail: number; warn: number } {
  const results = health.runAll();
  return {
    fail: results.filter(r => r.status === 'fail').length,
    warn: results.filter(r => r.status === 'warn').length,
  };
}

interface DiagnosticsRowProps {
  /** Render nothing while every probe passes (used in the main settings section to stay out of the way). */
  onlyWhenFailing?: boolean;
}

/**
 * Shows whether every AI Studio assumption still holds, and copies a Markdown report (failing probes,
 * where to fix them, DOM evidence) meant to be pasted into an AI assistant.
 */
export const DiagnosticsRow: React.FC<DiagnosticsRowProps> = ({ onlyWhenFailing = false }) => {
  const [counts, setCounts] = useState(countProblems);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const refresh = () => setCounts(countProblems());
    const timer = setInterval(refresh, REFRESH_MS);
    const unsubscribe = health.subscribe(refresh);
    return () => {
      clearInterval(timer);
      unsubscribe();
    };
  }, []);

  const copyReport = async () => {
    const report = health.buildReport();
    try {
      await navigator.clipboard.writeText(report);
    } catch {
      // Clipboard can be unavailable without a user-activation context; fall back to a hidden textarea.
      const ta = document.createElement('textarea');
      ta.value = report;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
    setCounts(countProblems());
  };

  if (onlyWhenFailing && counts.fail === 0) return null;

  const problems = counts.fail + counts.warn;
  const statusText =
    problems === 0
      ? 'All checks passed'
      : [counts.fail && `${counts.fail} failing`, counts.warn && `${counts.warn} warning`].filter(Boolean).join(', ');

  return (
    <div className="ase-setting-row">
      <div className="ase-setting-label-wrap">
        <p className="ase-setting-label">Diagnostics</p>
        <p className={`ase-diag-status${counts.fail > 0 ? ' ase-diag-status--problem' : ''}`}>{statusText}</p>
      </div>
      <div className="ase-setting-actions">
        <button
          type="button"
          className="ase-edit-btn"
          aria-label="Copy diagnostics report"
          onClick={() => void copyReport()}>
          {copied ? 'Copied' : 'Copy report'}
        </button>
      </div>
    </div>
  );
};
