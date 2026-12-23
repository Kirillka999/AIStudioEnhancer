/**
 * The extension's contract with Google AI Studio's DOM.
 *
 * EVERY selector, tag name, attribute and icon name the extension relies on to read or drive AI Studio's
 * own UI lives in this file. Services never call `querySelector` for AI Studio elements themselves; they
 * use the accessors below. When AI Studio ships a frontend change, this is the one file to fix, and the
 * probes in `./health.ts` (Run settings → AIStudioEnhancer → Diagnostics) say which entry broke.
 *
 * Rules for selectors here:
 *  - Prefer Angular component tag names (`ms-*`), `formcontrolname`, `data-test-*` and Material icon
 *    ligature names (`progress_activity`, `tune`, `close`). They survive restyles and are locale-independent.
 *  - Never match visible or aria-label text alone: AI Studio is localized. Text may only be a fallback.
 *  - Never match Closure-minified class or property names.
 */

/** Selector catalogue. `usedBy` documents which features break if the selector stops matching. */
export const AISTUDIO = {
  chatTurn: { sel: 'ms-chat-turn', usedBy: 'tool-call detection, turn completion, navigation tracking' },
  /** Thinking models render their thoughts in a separate turn host carrying this class. */
  thoughtTurnClass: { sel: 'thought-activity-host', usedBy: 'skipping thought text so it never triggers tools' },
  userTurnRole: { sel: '[data-turn-role="User"]', usedBy: 'ignoring calls quoted in user messages, quote button' },
  modelTurnRole: { sel: '[data-turn-role="Model"]', usedBy: 'turn completion (is the latest turn a model reply?)' },
  /** Virtualized off-screen turns keep this element but empty it to `<!---->`. */
  turnContent: { sel: '.turn-content', usedBy: 'virtual-scroll detection' },
  turnContentBody: { sel: 'ms-prompt-chunk, ms-code-block, .function-block, pre', usedBy: 'virtual-scroll detection' },
  /** Text chunks of user turns: where `<function_result>` messages are rendered. */
  userTextChunk: { sel: '[data-turn-role="User"] ms-text-chunk', usedBy: 'rendering tool-result pills' },

  codeBlock: { sel: 'ms-code-block', usedBy: 'look of tool cards' },
  /** Sticks to the top of the chat while its block is scrolled. */
  codeBlockHeader: { sel: 'mat-expansion-panel-header', usedBy: 'look of tool cards' },
  /** The text of a code block, possibly in a `code` inside it (see `getCodeBlockText`). */
  codeBlockText: { sel: 'pre', usedBy: 'showing tool calls as cards' },

  /** The buttons and the reply time under a message, and the buttons of a code block. */
  turnActions: { sel: '.actions-container, .turn-footer', usedBy: 'quote button' },
  /** The ⋮ button with its menu, last in the row of buttons under a message. */
  turnOptions: { sel: 'ms-chat-turn-options', usedBy: 'Better message buttons toggle' },
  openMenu: { sel: '.cdk-overlay-container [role="menu"]', usedBy: 'Better message buttons toggle' },
  /** Delete in that menu. The jslog id only hides the item; `findDeleteMenuItem` goes by the icon. */
  deleteMenuItem: { sel: '[role="menuitem"][jslog^="282202;"]', usedBy: 'Better message buttons toggle' },
  deleteIcon: { sel: 'delete', usedBy: 'Better message buttons toggle' },

  /** Rerun in the row of buttons under a message. */
  rerunButton: { sel: 'button[name="rerun-button"]', usedBy: 'Retry internal errors, tool calls of a rerun' },

  promptBox: { sel: 'ms-prompt-box', usedBy: 'composer, quote button, STT' },
  promptBoxContainer: { sel: '.prompt-box-container', usedBy: 'composer mounting, STT, attachments' },
  nativePromptTextarea: { sel: 'textarea[formcontrolname="promptText"]', usedBy: 'sending every message' },
  promptTextWrapper: { sel: '.prompt-box-container .text-wrapper', usedBy: 'composer mounting' },
  /** Takes the quote if AI Studio did not accept it as a paste. */
  promptFileInput: { sel: 'ms-prompt-box input[type="file"]', usedBy: 'quote button' },
  promptMediaCard: { sel: 'ms-prompt-box ms-prompt-media', usedBy: 'attachment chips in the queue' },
  /** AI Studio's "Speech to text" button: jslog id, then `mic` icon + waveform canvas; aria-label is English-only. */
  speechToTextJslog: { sel: '282217', usedBy: 'Custom STT (replacing the native mic button)' },

  /** Seasonal decorations drawn over the prompt box. */
  winterOverlays: { sel: 'ms-frozen-lake-overlay, ms-snow-overlay', usedBy: 'Block winter effects toggle' },

  runButtonHost: { sel: 'ms-run-button', usedBy: 'sending, Stop override, generation detection' },
  runButton: { sel: 'ms-run-button button', usedBy: 'sending, generation detection' },
  /** Present inside the Run button only while idle. */
  runButtonIdleLabel: { sel: '.run-button-label', usedBy: 'generation detection' },
  /** Material icon shown inside the Run button while Gemini is generating. */
  generatingIcon: { sel: 'progress_activity', usedBy: 'generation detection' },
  materialIcon: { sel: '.material-symbols-outlined, mat-icon', usedBy: 'icon-based (locale-free) button lookup' },

  rightSidePanel: { sel: 'ms-right-side-panel', usedBy: 'System Instructions sync, quote button' },
  runSettings: { sel: 'ms-prompt-run-settings', usedBy: 'AIStudioEnhancer settings section' },
  runSettingsInPanel: {
    sel: 'ms-right-side-panel ms-prompt-run-settings',
    usedBy: 'AIStudioEnhancer settings section',
  },
  /** Icon of the toolbar button that opens Run settings. */
  runSettingsOpenIcon: { sel: 'tune', usedBy: 'System Instructions sync' },
  systemInstructionsCard: { sel: 'button[data-test-system-instructions-card]', usedBy: 'System Instructions sync' },
  systemInstructionsTextarea: { sel: 'ms-system-instructions textarea', usedBy: 'System Instructions sync' },
  dialog: { sel: 'mat-dialog-container', usedBy: 'quote button, dialog closing' },
  /** Anything open on top of the page that may use the keyboard itself. */
  openPopup: {
    sel: 'mat-dialog-container, .cdk-overlay-container :is([role="menu"], [role="listbox"], [role="dialog"])',
    usedBy: 'Type anywhere (stays off while a dialog or menu is open)',
  },
  /** Angular CDK overlay layers; hidden while System Instructions are synced in the background. */
  overlayLayers: {
    sel: '.cdk-overlay-container, .cdk-overlay-backdrop, mat-dialog-container',
    usedBy: 'System Instructions sync',
  },
  /** Each open menu or dialog. A menu is a popover: hiding its parent does not hide it. */
  overlays: { sel: '.cdk-overlay-container > *', usedBy: 'Better message buttons toggle' },
  dialogClose: {
    sel: 'mat-dialog-container button[data-test-close-button], mat-dialog-container button[mat-dialog-close]',
    usedBy: 'System Instructions sync',
  },
} as const;

const q = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document): T | null =>
  root.querySelector<T>(sel);
const qa = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document): T[] =>
  Array.from(root.querySelectorAll<T>(sel));

/** Locale-independent button lookup by Material icon ligature (`close`, `tune`, `mic`, ...). */
export function findButtonByIcon(root: ParentNode, iconName: string): HTMLButtonElement | null {
  for (const icon of qa(`button ${AISTUDIO.materialIcon.sel.split(', ').join(', button ')}`, root)) {
    if (icon.textContent?.trim() === iconName) {
      const btn = icon.closest('button');
      if (btn) return btn;
    }
  }
  return null;
}

export function getIconName(el: Element): string | null {
  return q(AISTUDIO.materialIcon.sel, el)?.textContent?.trim() || null;
}

// ---------------------------------------------------------------------------------------------------------
// Chat turns
// ---------------------------------------------------------------------------------------------------------

export const getChatTurns = (): HTMLElement[] => qa(AISTUDIO.chatTurn.sel);
export const getFirstChatTurn = (): HTMLElement | null => q(AISTUDIO.chatTurn.sel);

export const isThoughtTurn = (turn: Element): boolean => turn.classList.contains(AISTUDIO.thoughtTurnClass.sel);

export function getTurnRole(turn: Element): 'User' | 'Model' | null {
  if (q(AISTUDIO.userTurnRole.sel, turn)) return 'User';
  if (q(AISTUDIO.modelTurnRole.sel, turn)) return 'Model';
  return null;
}

export const getLatestNonThoughtTurn = (): HTMLElement | null => {
  const turns = getChatTurns().filter(t => !isThoughtTurn(t));
  return turns.length > 0 ? turns[turns.length - 1] : null;
};

/** True if `el` sits inside a user turn (calls quoted there must never run). */
export const isInUserTurn = (el: Element): boolean => Boolean(el.closest(AISTUDIO.userTurnRole.sel));
export const isInThoughtTurn = (el: Element): boolean => Boolean(el.closest(`.${AISTUDIO.thoughtTurnClass.sel}`));
export const getEnclosingTurn = (el: Element): HTMLElement | null => el.closest<HTMLElement>(AISTUDIO.chatTurn.sel);

/**
 * AI Studio virtualizes off-screen turns by emptying `.turn-content` to `<!---->`.
 * False until the real content is mounted.
 */
export function isTurnContentMounted(turn: Element): boolean {
  const content = q(AISTUDIO.turnContent.sel, turn);
  if (!content) return false;
  if (q(AISTUDIO.turnContentBody.sel, content)) return true;
  return content.children.length > 0 && (content.textContent || '').trim().length > 0;
}

export const getCodeBlockText = (block: Element): string => ((q('code', block) ?? block).textContent || '').trim();

export const getTurnOptions = (): HTMLElement[] => qa(AISTUDIO.turnOptions.sel);
export const getTurnOptionsButton = (options: Element): HTMLButtonElement | null =>
  q<HTMLButtonElement>('button', options);

/** Delete in the open ⋮ menu of a message. */
export function findDeleteMenuItem(): HTMLButtonElement | null {
  const menu = q(AISTUDIO.openMenu.sel);
  return menu && findButtonByIcon(menu, AISTUDIO.deleteIcon.sel);
}

/** A button that looks like AI Studio's own ones in the row under a message. `options` is the ⋮ of that row. */
export function createTurnButton(options: Element, iconName: string): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ms-button-borderless ms-button-icon';
  btn.setAttribute('ms-button', '');
  // AI Studio's styles for this row only apply to elements with its generated `_ngcontent-…` attribute.
  for (const { name } of Array.from(options.attributes)) if (name.startsWith('_ngcontent')) btn.setAttribute(name, '');
  const icon = document.createElement('span');
  icon.className = 'material-symbols-outlined notranslate ms-button-icon-symbol';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = iconName;
  btn.append(icon);
  return btn;
}

/**
 * Rerun of the latest reply: under the reply itself, or under the user message it answers (AI Studio does the
 * same for both). Never of an earlier one, whose reply would be replaced.
 */
export function findRerunButton(): HTMLButtonElement | null {
  for (const turn of getChatTurns().reverse()) {
    const btn = q<HTMLButtonElement>(AISTUDIO.rerunButton.sel, turn);
    if (btn || getTurnRole(turn) === 'User') return btn;
  }
  return null;
}

/**
 * The same when the latest reply is scrolled far away, where AI Studio renders no buttons. For a moment the reply is
 * moved into view unseen, because scrolling to it would take the user away from what they are reading.
 */
export async function revealRerunButton(): Promise<HTMLButtonElement | null> {
  const turn = getChatTurns().at(-1);
  if (!turn) return null;
  turn.style.opacity = '0';
  turn.style.transform = `translateY(${-turn.getBoundingClientRect().top}px)`;
  let btn: HTMLButtonElement | null = null;
  for (const end = Date.now() + 1000; !btn && Date.now() < end; btn = findRerunButton()) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  turn.style.opacity = turn.style.transform = '';
  return btn;
}

/** The latest reply, if `target` is in a Rerun button that replaces it: under the reply or its user message. */
export function getLatestReplyRerunBy(target: Element): HTMLElement | null {
  const turn = target.closest(AISTUDIO.rerunButton.sel) && getEnclosingTurn(target);
  if (!turn) return null;
  const turns = getChatTurns();
  const isEarlier = turns.slice(turns.indexOf(turn) + 1).some(t => getTurnRole(t) === 'User');
  return isEarlier ? null : getLatestNonThoughtTurn();
}

// ---------------------------------------------------------------------------------------------------------
// Prompt box & Run button
// ---------------------------------------------------------------------------------------------------------

/** AI Studio's own prompt textarea (hidden by the extension and used purely as a transport). */
export const getNativePromptTextarea = (excludeSelector?: string): HTMLTextAreaElement | null =>
  q<HTMLTextAreaElement>(
    excludeSelector
      ? `${AISTUDIO.nativePromptTextarea.sel}:not(${excludeSelector})`
      : AISTUDIO.nativePromptTextarea.sel,
  );

export const getPromptBoxContainer = (from?: Element): HTMLElement | null =>
  from ? from.closest<HTMLElement>(AISTUDIO.promptBoxContainer.sel) : q(AISTUDIO.promptBoxContainer.sel);

/** True if `el` is inside the prompt box area (container, component host, or its footer). */
export const isInPromptBox = (el: Element): boolean =>
  Boolean(el.closest(`${AISTUDIO.promptBoxContainer.sel}, ${AISTUDIO.promptBox.sel}, footer`));

export const getWinterOverlays = (): HTMLElement[] => qa(AISTUDIO.winterOverlays.sel);

export const getPromptBoxButtons = (): HTMLButtonElement[] =>
  qa<HTMLButtonElement>(`${AISTUDIO.promptBoxContainer.sel} button, ${AISTUDIO.promptBox.sel} button`);

export const getPromptMediaCards = (): HTMLElement[] => qa(AISTUDIO.promptMediaCard.sel);

export interface PromptMediaCardInfo {
  /** Empty while the card has no name yet. */
  name: string;
  thumbnailUrl?: string;
  tokenText?: string;
  kind: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'FILE';
  preparing: boolean;
  error: boolean;
}

/**
 * Reads an attachment card from the prompt box. `prompt-attachments-bridge.js` reads the attachments themselves
 * from AI Studio's Angular state; the cards add what is only shown there (name, preview, token count, errors).
 */
export function readPromptMediaCard(card: Element): PromptMediaCardInfo {
  const status = q('[data-test-id="status"]', card);
  const kind = q('ms-prompt-image', card)
    ? 'IMAGE'
    : q('ms-prompt-video', card)
      ? 'VIDEO'
      : q('ms-prompt-audio', card)
        ? 'AUDIO'
        : 'FILE';
  return {
    name: q('.name', card)?.textContent?.trim() || '',
    thumbnailUrl: q<HTMLImageElement>('.preview-container img', card)?.getAttribute('src') || undefined,
    tokenText: q('[data-test-id="token-count"]', card)?.textContent?.trim() || undefined,
    kind,
    preparing: Boolean(status && !status.classList.contains('token-status-error')),
    error: Boolean(q('.token-status-error, .prompt-media-item-container.has-error', card)),
  };
}

/** AI Studio's native "Speech to text" (microphone) button in the prompt box. */
export function isSpeechToTextButton(el: Element | null): el is HTMLButtonElement {
  if (!el || !(el instanceof HTMLButtonElement)) return false;
  if (!isInPromptBox(el)) return false;
  if ((el.getAttribute('jslog') || '').includes(AISTUDIO.speechToTextJslog.sel)) return true;
  const icon = getIconName(el);
  if ((icon === 'mic' || icon === 'mic_none') && el.querySelector('canvas')) return true;
  return (el.getAttribute('aria-label') || '').toLowerCase().includes('speech to text');
}

export const findSpeechToTextButton = (): HTMLButtonElement | null =>
  getPromptBoxButtons().find(btn => isSpeechToTextButton(btn)) ?? null;

export const getRunButtonHost = (): HTMLElement | null => q(AISTUDIO.runButtonHost.sel);
export const getRunButton = (): HTMLButtonElement | null => q<HTMLButtonElement>(AISTUDIO.runButton.sel);
export const isRunButton = (el: Element): HTMLButtonElement | null =>
  el.closest<HTMLButtonElement>(AISTUDIO.runButton.sel);

export type RunButtonState = 'idle' | 'generating' | 'unknown' | 'missing';

/**
 * Reads the Run button's state from both markers. `unknown` means NEITHER marker is present: AI Studio
 * changed the button and generation detection can no longer be trusted (see the `run-button-state` probe).
 */
export function getRunButtonState(): RunButtonState {
  const btn = getRunButton();
  if (!btn) return 'missing';
  const generating = qa(AISTUDIO.materialIcon.sel, btn).some(
    el => el.textContent?.trim() === AISTUDIO.generatingIcon.sel,
  );
  if (generating) return 'generating';
  if (q(AISTUDIO.runButtonIdleLabel.sel, btn)) return 'idle';
  return 'unknown';
}

/**
 * Locale-independent: is Gemini currently generating?
 *
 * `unknown` is treated as generating, matching the historical behaviour (no idle label ⇒ busy) so a
 * half-rendered button never lets a message slip through mid-generation. The `run-button-state` probe
 * flags a button that stays `unknown`, which would otherwise silently stall the tool loop.
 */
export function isGenerating(): boolean {
  const state = getRunButtonState();
  return state === 'generating' || state === 'unknown';
}

export const isRunButtonEnabled = (btn: HTMLButtonElement): boolean =>
  !btn.disabled && btn.getAttribute('aria-disabled') !== 'true';

// ---------------------------------------------------------------------------------------------------------
// Run settings panel, System Instructions, dialogs
// ---------------------------------------------------------------------------------------------------------

export const getRunSettingsHost = (): HTMLElement | null =>
  q(AISTUDIO.runSettingsInPanel.sel) || q(AISTUDIO.runSettings.sel);

export const getRightSidePanel = (): HTMLElement | null => q(AISTUDIO.rightSidePanel.sel);

/** The toolbar button that opens Run settings (English aria-label, then the locale-free `tune` icon). */
export function findOpenRunSettingsButton(): HTMLButtonElement | null {
  for (const btn of qa<HTMLButtonElement>('button[aria-label*="run settings" i], button.runsettings-toggle-button')) {
    if (!(btn.getAttribute('aria-label') || '').toLowerCase().includes('close')) return btn;
  }
  return findButtonByIcon(document, AISTUDIO.runSettingsOpenIcon.sel);
}

/** The Run settings panel's close button (icon `close`; English aria-label only as a fallback). */
export function findCloseRunSettingsButton(): HTMLButtonElement | null {
  const panel = getRightSidePanel();
  if (!panel) return null;
  return findButtonByIcon(panel, 'close') || q<HTMLButtonElement>('button[aria-label*="Close run settings" i]', panel);
}

export const getSystemInstructionsCard = (): HTMLButtonElement | null =>
  q<HTMLButtonElement>(AISTUDIO.systemInstructionsCard.sel);
export const getSystemInstructionsTextarea = (): HTMLTextAreaElement | null =>
  q<HTMLTextAreaElement>(AISTUDIO.systemInstructionsTextarea.sel);
export const getDialogCloseButton = (): HTMLButtonElement | null => q<HTMLButtonElement>(AISTUDIO.dialogClose.sel);

/** Elements inside which the quote button must not appear (prompt box, side panel, dialogs, message buttons). */
export const QUOTE_DISALLOWED_ANCESTORS = [
  AISTUDIO.promptBox.sel,
  AISTUDIO.rightSidePanel.sel,
  AISTUDIO.dialog.sel,
  AISTUDIO.turnActions.sel,
].join(', ');

// ---------------------------------------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------------------------------------

/** Chat pages are `/prompts/<id>` and `/prompts/new_chat`; probes for chat UI only apply there. */
export const isOnChatPage = (): boolean => /\/prompts\//.test(window.location.pathname);

// ---------------------------------------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------------------------------------

/** The theme class AI Studio keeps on <body>, or null before the app has set it. */
export function getThemeClass(): 'dark-theme' | 'light-theme' | null {
  if (document.body?.classList.contains('dark-theme')) return 'dark-theme';
  if (document.body?.classList.contains('light-theme')) return 'light-theme';
  return null;
}

export function isDarkTheme(): boolean {
  const themeClass = getThemeClass();
  return themeClass ? themeClass === 'dark-theme' : window.matchMedia('(prefers-color-scheme: dark)').matches;
}
