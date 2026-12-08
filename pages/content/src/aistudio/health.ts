/**
 * Self-diagnostics: every assumption the extension makes about AI Studio is a named probe.
 *
 * - Structural probes (registered in `./probes.ts`) inspect the live page on demand.
 * - Runtime probes are fed by the services themselves via `health.report(id, ...)` when something they
 *   rely on fails (or works) in practice, e.g. "System Instructions sync could not find the textarea".
 *
 * `buildReport()` renders a Markdown report meant to be pasted into an AI assistant: each failing probe
 * comes with what it checks, which features depend on it, where in the code to fix it, and a DOM
 * snippet of the area it looked at.
 */
import { createLogger } from '@extension/shared/lib/logger';

const logger = createLogger('Health');

export type ProbeStatus = 'ok' | 'warn' | 'fail' | 'n/a';

export interface ProbeOutcome {
  status: ProbeStatus;
  detail?: string;
  /** Relevant DOM / payload excerpt, included in the report for failing probes. */
  evidence?: string;
}

export interface ProbeDefinition {
  id: string;
  title: string;
  /** What the extension assumes about AI Studio. */
  assumption: string;
  /** Features that break when this probe fails. */
  usedBy: string;
  /** Where to fix it (file path, function). */
  fixIn: string;
  /** Structural check; omitted for runtime-only probes, which show their last `report()`. */
  check?: () => ProbeOutcome;
}

export interface ProbeResult extends ProbeOutcome {
  id: string;
  title: string;
  checkedAt: number;
}

const MAX_EVIDENCE_CHARS = 4000;

export const truncate = (text: string, max = MAX_EVIDENCE_CHARS): string =>
  text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more chars)` : text;

/** outerHTML of an element with long attribute values and text trimmed, for report evidence. */
export function htmlSnippet(el: Element | null | undefined, max = MAX_EVIDENCE_CHARS): string {
  if (!el) return '(element not found)';
  return truncate(el.outerHTML.replace(/\s(src|href|style)="[^"]{120,}"/g, ' $1="…"'), max);
}

class HealthRegistry {
  private probes = new Map<string, ProbeDefinition>();
  private reports = new Map<string, ProbeResult>();
  private listeners = new Set<() => void>();

  register(def: ProbeDefinition): void {
    this.probes.set(def.id, def);
  }

  /** Record a runtime outcome for a probe. Logged as a warning when it is a failure. */
  report(id: string, status: ProbeStatus, detail?: string, evidence?: string): void {
    const def = this.probes.get(id);
    const prev = this.reports.get(id);
    const result: ProbeResult = { id, title: def?.title ?? id, status, detail, evidence, checkedAt: Date.now() };
    this.reports.set(id, result);
    if (status === 'fail' && (prev?.status !== 'fail' || prev.detail !== detail)) {
      logger.warn(`[${id}] ${detail ?? 'failed'}`);
    }
    if (prev?.status !== status || prev?.detail !== detail) this.notify();
  }

  run(id: string): ProbeResult | null {
    const def = this.probes.get(id);
    if (!def) return null;
    if (!def.check) {
      return this.reports.get(id) ?? { id, title: def.title, status: 'n/a', detail: 'Not exercised yet', checkedAt: 0 };
    }
    let outcome: ProbeOutcome;
    try {
      outcome = def.check();
    } catch (err) {
      outcome = { status: 'fail', detail: `Probe threw: ${err instanceof Error ? err.message : String(err)}` };
    }
    // A runtime failure reported for a structural probe wins until the structure looks healthy again.
    const reported = this.reports.get(id);
    if (reported && reported.status === 'fail' && outcome.status !== 'fail') {
      return reported;
    }
    return { id, title: def.title, ...outcome, checkedAt: Date.now() };
  }

  runAll(): ProbeResult[] {
    return Array.from(this.probes.keys())
      .map(id => this.run(id))
      .filter((r): r is ProbeResult => r !== null);
  }

  getDefinition(id: string): ProbeDefinition | undefined {
    return this.probes.get(id);
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    for (const fn of Array.from(this.listeners)) {
      try {
        fn();
      } catch {
        /* ignore listener errors */
      }
    }
  }

  /** Markdown diagnostics report for pasting into an AI assistant. */
  buildReport(): string {
    const results = this.runAll();
    const problems = results.filter(r => r.status === 'fail' || r.status === 'warn');
    const version = (() => {
      try {
        return chrome.runtime.getManifest().version;
      } catch {
        return 'unknown';
      }
    })();

    const lines: string[] = [
      '# AIStudioEnhancer diagnostics report',
      '',
      `- Extension version: ${version}`,
      `- Page: ${window.location.pathname}`,
      `- Browser: ${navigator.userAgent}`,
      `- UI language: ${document.documentElement.lang || navigator.language}`,
      `- Generated: ${new Date().toISOString()}`,
      '',
      'Every assumption the extension makes about Google AI Studio is a probe. All AI Studio selectors live in',
      '`pages/content/src/aistudio/dom.ts`; probes live in `pages/content/src/aistudio/probes.ts`.',
      '',
      '## Summary',
      '',
      '| Probe | Status | Detail |',
      '| --- | --- | --- |',
      ...results.map(r => `| ${r.id} | ${r.status} | ${(r.detail ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`),
      '',
    ];

    if (problems.length === 0) {
      lines.push('No problems detected.');
      return lines.join('\n');
    }

    lines.push('## Problems', '');
    for (const r of problems) {
      const def = this.probes.get(r.id);
      lines.push(`### ${r.id}: ${r.title} (${r.status})`, '');
      if (r.detail) lines.push(`- Observed: ${r.detail}`);
      if (def) {
        lines.push(`- Assumption: ${def.assumption}`);
        lines.push(`- Breaks: ${def.usedBy}`);
        lines.push(`- Fix in: ${def.fixIn}`);
      }
      if (r.checkedAt) lines.push(`- Seen at: ${new Date(r.checkedAt).toISOString()}`);
      if (r.evidence) lines.push('', '```html', r.evidence, '```');
      lines.push('');
    }
    return lines.join('\n');
  }
}

export const health = new HealthRegistry();
