import React from 'react';
import { useUserPreferences } from '@src/hooks';
import { ToggleWithoutLabel } from '../ui';
import { logMessage } from '@src/utils/helpers';

const sectionLabelClass = 'text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500';

const Settings: React.FC = () => {
  const { preferences, updatePreferences } = useUserPreferences();

  const isPushMode = preferences.isPushMode ?? false;

  const handlePushModeToggle = (checked: boolean) => {
    updatePreferences({ isPushMode: checked });
    logMessage(`[Settings] Push mode ${checked ? 'enabled' : 'disabled'}`);
  };

  return (
    <div className="py-3 space-y-5">
      {/* Layout */}
      <div className="space-y-2">
        <div className={sectionLabelClass}>Layout</div>
        <div className="flex items-center justify-between py-1">
          <label className="text-sm text-slate-700 dark:text-slate-300">Push Content Mode</label>
          <ToggleWithoutLabel label="Push Content Mode" checked={isPushMode} onChange={handlePushModeToggle} />
        </div>
      </div>

      {/* Execution Info */}
      <div className="space-y-1.5">
        <div className={sectionLabelClass}>Execution</div>
        <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
          MCP tool instructions sync automatically to AI Studio&apos;s System Instructions. Tool calls run automatically
          in parallel once Gemini finishes responding, and results are sent back in a single message without touching
          your draft input.
        </p>
      </div>
    </div>
  );
};

export default Settings;
