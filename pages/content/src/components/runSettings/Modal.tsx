import type React from 'react';
import { useEffect } from 'react';

interface ModalProps {
  /** Id of the title element. */
  id: string;
  title: string;
  closeLabel: string;
  /** Shown as a pill next to the title. */
  status: React.ReactNode;
  compact?: boolean;
  onClose: () => void;
  children: React.ReactNode;
}

/** Backdrop, surface and header of a settings window. Closed by Escape, a click outside and the close button. */
export const Modal: React.FC<ModalProps> = ({ id, title, closeLabel, status, compact, onClose, children }) => {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  return (
    <div
      className="ase-modal-backdrop"
      role="presentation"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={e => e.stopPropagation()}>
      <div
        className={`ase-modal-surface${compact ? ' ase-modal-surface--compact' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        onMouseDown={e => e.stopPropagation()}>
        <div className="ase-modal-header">
          <div className="ase-modal-title-group">
            <h2 id={id} className="ase-modal-title">
              {title}
            </h2>
            <span className="ase-status-pill">{status}</span>
          </div>
          <button type="button" className="ase-icon-btn" aria-label={closeLabel} onClick={onClose}>
            <span className="material-symbols-outlined notranslate" aria-hidden="true">
              close
            </span>
          </button>
        </div>
        {children}
      </div>
    </div>
  );
};
