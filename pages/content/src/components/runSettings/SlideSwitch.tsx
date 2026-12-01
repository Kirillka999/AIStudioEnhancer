import type React from 'react';

interface SlideSwitchProps {
  checked: boolean;
  indeterminate?: boolean;
  size?: 'md' | 'sm';
  ariaLabel: string;
  onChange: (checked: boolean) => void;
}

/**
 * Material 3 slide toggle styled to match Google AI Studio's Run Settings toggles.
 */
export const SlideSwitch: React.FC<SlideSwitchProps> = ({
  checked,
  indeterminate = false,
  size = 'md',
  ariaLabel,
  onChange,
}) => {
  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onChange(!checked);
  };

  return (
    <button
      type="button"
      role="switch"
      aria-label={ariaLabel}
      aria-checked={indeterminate ? 'mixed' : checked}
      onClick={handleClick}
      className={[
        'ase-switch',
        size === 'sm' ? 'ase-switch--sm' : '',
        indeterminate ? 'ase-switch--indeterminate' : '',
      ]
        .filter(Boolean)
        .join(' ')}>
      <span className="ase-switch__handle" aria-hidden="true" />
    </button>
  );
};
