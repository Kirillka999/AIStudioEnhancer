import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createLogger } from '@extension/shared/lib/logger';
import { injectRunSettingsStyles, removeRunSettingsStyles } from './styles';
import { RunSettingsSection } from './RunSettingsSection';
import { McpSettingsModal } from './McpSettingsModal';
import { CustomSttModal } from './CustomSttModal';
import { SettingsModal } from './SettingsModal';
import { customSttService } from '../../services/custom-stt.service';
import { getRunSettingsHost } from '../../aistudio/dom';

const logger = createLogger('RunSettingsUI');

const SECTION_ID = 'aistudio-enhancer-run-settings';
const MODAL_ROOT_ID = 'aistudio-enhancer-modal-root';

type ActiveModal = 'mcp' | 'stt' | 'settings' | null;

class RunSettingsUiService {
  private static instance: RunSettingsUiService | null = null;

  private isInitialized = false;
  private observer: MutationObserver | null = null;
  private ensureTimer: ReturnType<typeof setInterval> | null = null;
  private checkTimer: ReturnType<typeof setTimeout> | null = null;

  private sectionHost: HTMLDivElement | null = null;
  private sectionRoot: Root | null = null;
  private mountedTarget: Element | null = null;

  private modalHost: HTMLDivElement | null = null;
  private modalRoot: Root | null = null;
  private activeModal: ActiveModal = null;

  static getInstance(): RunSettingsUiService {
    if (!RunSettingsUiService.instance) {
      RunSettingsUiService.instance = new RunSettingsUiService();
    }
    return RunSettingsUiService.instance;
  }

  public initialize(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;

    injectRunSettingsStyles();
    this.removeLegacyUiArtifacts();
    this.ensureModalMounted();
    this.ensureSectionMounted();
    this.startObservers();

    customSttService.setConfigModalRequester(() => this.openSttModal());

    logger.debug('RunSettingsUiService initialized');
  }

  public cleanup(): void {
    if (!this.isInitialized) return;
    this.isInitialized = false;

    customSttService.setConfigModalRequester(null);

    this.observer?.disconnect();
    this.observer = null;

    if (this.checkTimer) {
      clearTimeout(this.checkTimer);
      this.checkTimer = null;
    }

    if (this.ensureTimer) {
      clearInterval(this.ensureTimer);
      this.ensureTimer = null;
    }

    this.unmountSection();
    this.unmountModal();
    removeRunSettingsStyles();

    logger.debug('RunSettingsUiService cleaned up');
  }

  public openModal(): void {
    this.activeModal = 'mcp';
    this.ensureModalMounted();
    this.renderModal();
  }

  public openSttModal(): void {
    this.activeModal = 'stt';
    this.ensureModalMounted();
    this.renderModal();
  }

  public openSettingsModal(): void {
    this.activeModal = 'settings';
    this.ensureModalMounted();
    this.renderModal();
  }

  public closeModal(): void {
    this.activeModal = null;
    this.renderModal();
  }

  private removeLegacyUiArtifacts(): void {
    const legacySelectors = [
      '#mcp-sidebar-host',
      '#mcp-button-wrapper',
      '#mcp-popover-container',
      '#mcp-aistudio-button-styles',
      '#mcp-popover-styles',
    ];
    for (const sel of legacySelectors) {
      document.querySelectorAll(sel).forEach(el => el.remove());
    }
    document.documentElement.classList.remove('push-mode-enabled');
  }

  private findRunSettingsTarget(): Element | null {
    return getRunSettingsHost();
  }

  private ensureSectionMounted(): void {
    if (!this.isInitialized) return;

    const target = this.findRunSettingsTarget();
    if (!target) {
      if (this.sectionHost && !document.contains(this.sectionHost)) {
        this.unmountSection();
      }
      return;
    }

    // Already mounted inside the current ms-prompt-run-settings
    if (this.sectionHost && this.mountedTarget === target && target.contains(this.sectionHost)) {
      // Keep our section at the very bottom (after Advanced settings)
      if (target.lastElementChild !== this.sectionHost) {
        target.appendChild(this.sectionHost);
      }
      return;
    }

    // Re-mount into the new ms-prompt-run-settings element
    this.unmountSection();

    // Remove any stale duplicate container
    target.querySelectorAll(`#${SECTION_ID}`).forEach(el => el.remove());

    const host = document.createElement('div');
    host.id = SECTION_ID;
    host.className = 'ase-field-group';
    target.appendChild(host);

    const root = createRoot(host);
    root.render(
      React.createElement(RunSettingsSection, {
        onOpenMcpModal: () => this.openModal(),
        onOpenSttModal: () => this.openSttModal(),
        onOpenSettingsModal: () => this.openSettingsModal(),
      }),
    );

    this.sectionHost = host;
    this.sectionRoot = root;
    this.mountedTarget = target;
    logger.debug('Mounted AIStudioEnhancer section inside ms-prompt-run-settings');
  }

  private unmountSection(): void {
    if (this.sectionRoot) {
      try {
        this.sectionRoot.unmount();
      } catch {
        // ignore unmount errors on detached nodes
      }
      this.sectionRoot = null;
    }
    if (this.sectionHost) {
      this.sectionHost.remove();
      this.sectionHost = null;
    }
    this.mountedTarget = null;
  }

  private ensureModalMounted(): void {
    if (!document.body) return;
    if (this.modalHost && document.body.contains(this.modalHost) && this.modalRoot) {
      return;
    }

    document.getElementById(MODAL_ROOT_ID)?.remove();

    const host = document.createElement('div');
    host.id = MODAL_ROOT_ID;
    document.body.appendChild(host);

    this.modalHost = host;
    this.modalRoot = createRoot(host);
    this.renderModal();
  }

  private renderModal(): void {
    if (!this.modalRoot) return;
    this.modalRoot.render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(McpSettingsModal, {
          open: this.activeModal === 'mcp',
          onClose: () => this.closeModal(),
        }),
        React.createElement(CustomSttModal, {
          open: this.activeModal === 'stt',
          onClose: () => this.closeModal(),
        }),
        React.createElement(SettingsModal, {
          open: this.activeModal === 'settings',
          onClose: () => this.closeModal(),
        }),
      ),
    );
  }

  private unmountModal(): void {
    if (this.modalRoot) {
      try {
        this.modalRoot.unmount();
      } catch {
        // ignore
      }
      this.modalRoot = null;
    }
    if (this.modalHost) {
      this.modalHost.remove();
      this.modalHost = null;
    }
    this.activeModal = null;
  }

  private scheduleCheck(): void {
    if (this.checkTimer) return;
    this.checkTimer = setTimeout(() => {
      this.checkTimer = null;
      this.ensureSectionMounted();
    }, 120);
  }

  private startObservers(): void {
    if (!document.body) return;

    this.observer = new MutationObserver(() => {
      this.scheduleCheck();
    });

    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    // Fallback check for late Angular hydration or SPA transitions
    this.ensureTimer = setInterval(() => {
      this.ensureSectionMounted();
    }, 1500);
  }
}

export const runSettingsUiService = RunSettingsUiService.getInstance();
