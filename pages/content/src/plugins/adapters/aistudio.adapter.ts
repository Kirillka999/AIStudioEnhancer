import { BaseAdapterPlugin } from './base.adapter';
import type { AdapterCapability, PluginContext, ChipAnchors } from '../plugin-types';
// import {
//   findChatInputElement,
//   insertTextToChatInput,
//   attachFileToChatInput,
//   submitChatInput
// } from '../../components/websites/aistudio/chatInputHandler';
import { createLogger } from '@extension/shared/lib/logger';
import { composerBridge } from '../../services/composer-bridge';

/**
 * AI Studio Adapter for Google AI Studio (aistudio.google.com)
 *
 * This adapter provides specialized functionality for interacting with Google AI Studio's
 * chat interface, including text insertion, form submission, and file attachment capabilities.
 *
 * Migrated from the legacy adapter system to the new plugin architecture.
 * Maintains compatibility with existing functionality while integrating with Zustand stores.
 */

const logger = createLogger('AIStudioAdapter');

export class AIStudioAdapter extends BaseAdapterPlugin {
  readonly name = 'AIStudioAdapter';
  readonly version = '2.0.0'; // Incremented for new architecture
  readonly hostnames = ['aistudio.google.com'];
  readonly capabilities: AdapterCapability[] = [
    'text-insertion',
    'form-submission',
    'file-attachment',
    'dom-manipulation'
  ];

  // URL patterns for navigation tracking
  private lastUrl: string = '';
  private urlCheckInterval: NodeJS.Timeout | null = null;

  // Setup state tracking
  private storeEventListenersSetup: boolean = false;

  // Instance tracking for debugging
  private static instanceCount = 0;
  private instanceId: number;

  constructor() {
    super();
    AIStudioAdapter.instanceCount++;
    this.instanceId = AIStudioAdapter.instanceCount;
    logger.debug(`Instance #${this.instanceId} created. Total instances: ${AIStudioAdapter.instanceCount}`);
  }

  async initialize(context: PluginContext): Promise<void> {
    // Guard against multiple initialization
    if (this.currentStatus === 'initializing' || this.currentStatus === 'active') {
      this.context?.logger.warn(`AI Studio adapter instance #${this.instanceId} already initialized or active, skipping re-initialization`);
      return;
    }

    await super.initialize(context);
    this.context.logger.debug(`Initializing AI Studio adapter instance #${this.instanceId}...`);

    // Initialize URL tracking
    this.lastUrl = window.location.href;
    this.setupUrlTracking();

    // Set up event listeners for the new architecture
    this.setupStoreEventListeners();
  }

  async activate(): Promise<void> {
    // Guard against multiple activation
    if (this.currentStatus === 'active') {
      this.context?.logger.warn(`AI Studio adapter instance #${this.instanceId} already active, skipping re-activation`);
      return;
    }

    await super.activate();
    this.context.logger.debug(`Activating AI Studio adapter instance #${this.instanceId}...`);

    // Emit activation event for store synchronization
    this.context.eventBus.emit('adapter:activated', {
      pluginName: this.name,
      timestamp: Date.now()
    });
  }

  async deactivate(): Promise<void> {
    // Guard against double deactivation
    if (this.currentStatus === 'inactive' || this.currentStatus === 'disabled') {
      this.context?.logger.warn('AI Studio adapter already inactive, skipping deactivation');
      return;
    }

    await super.deactivate();
    this.context.logger.debug('Deactivating AI Studio adapter...');

    // Reset setup flags
    this.storeEventListenersSetup = false;

    // Emit deactivation event
    this.context.eventBus.emit('adapter:deactivated', {
      pluginName: this.name,
      timestamp: Date.now()
    });
  }

  async cleanup(): Promise<void> {
    await super.cleanup();
    this.context.logger.debug('Cleaning up AI Studio adapter...');

    // Clear URL tracking interval
    if (this.urlCheckInterval) {
      clearInterval(this.urlCheckInterval);
      this.urlCheckInterval = null;
    }

    // Reset all setup flags
    this.storeEventListenersSetup = false;
  }

  /**
   * Insert text into the AI Studio chat input field
   * Enhanced with better selector handling and event integration
   */
  async insertText(text: string, options?: { targetElement?: HTMLElement; source?: 'instructions' | 'tool-result' | 'capture' | 'tab-content' | 'unknown'; label?: string }): Promise<boolean> {
    this.context.logger.debug(`Attempting to insert text into isolated AI Studio user composer: ${text.substring(0, 50)}${text.length > 50 ? '...' : ''}`);

    try {
      const success = composerBridge.insertIntoUserDraft(text) || insertTextToChatInput(text);

      if (success) {
        this.emitExecutionCompleted('insertText', { text }, {
          success: true,
          method: 'composerBridge',
          textLength: text.length
        });
        return true;
      } else {
        this.context.logger.error('Failed to insert text into AI Studio composer');
        this.emitExecutionFailed('insertText', 'composerBridge failed to insert text');
        return false;
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.context.logger.error(`Error inserting text into AI Studio chat input: ${errorMessage}`);
      this.emitExecutionFailed('insertText', errorMessage);
      return false;
    }
  }

  getChipAnchors(): ChipAnchors | null {
    // Reuse the resilient input finder (many placeholder/aria fallbacks).
    const input = findChatInputElement();
    if (!input) return null;
    // .prompt-box-container wraps both the textarea row and the buttons-row
    // (overflow: visible), so prepending the chip bar sits it above the input.
    const container = (input.closest('.prompt-box-container')
      ?? input.closest('ms-prompt-box')
      ?? input.closest('footer')
      ?? input.parentElement) as HTMLElement | null;
    if (!container) return null;
    return { input, container, submitButtonSelector: 'ms-run-button button, button[type="submit"]' };
  }

  /**
   * Submit the current text in the AI Studio chat input
   * Enhanced with multiple selector fallbacks and better error handling
   */
  async submitForm(options?: { formElement?: HTMLFormElement }): Promise<boolean> {
    this.context.logger.debug('Attempting to submit AI Studio chat input');

    try {
      // Use the proven chatInputHandler method
      const success = await submitChatInput();

      if (success) {
        // Emit success event to the new event system
        this.emitExecutionCompleted('submitForm', {
          formElement: options?.formElement?.tagName || 'unknown'
        }, {
          success: true,
          method: 'chatInputHandler'
        });

        this.context.logger.debug('AI Studio chat input submitted successfully via chatInputHandler');
        return true;
      } else {
        this.context.logger.error('Failed to submit using chatInputHandler');
        this.emitExecutionFailed('submitForm', 'chatInputHandler failed to submit');
        return false;
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.context.logger.error(`Error submitting AI Studio chat input: ${errorMessage}`);
      this.emitExecutionFailed('submitForm', errorMessage);
      return false;
    }
  }

  /**
   * Fallback method to submit using Enter key
   */
  private async submitWithEnterKey(): Promise<boolean> {
    try {
      const chatInput = findChatInputElement();
      if (!chatInput) {
        this.emitExecutionFailed('submitForm', 'Chat input element not found for Enter key fallback');
        return false;
      }

      // Focus the textarea
      chatInput.focus();

      // Simulate Enter key press
      const enterEvents = ['keydown', 'keypress', 'keyup'];
      for (const eventType of enterEvents) {
        chatInput.dispatchEvent(new KeyboardEvent(eventType, {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true
        }));
      }

      // Try form submission as additional fallback
      const form = chatInput.closest('form') as HTMLFormElement;
      if (form) {
        this.context.logger.debug('Submitting form as additional fallback');
        form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
      }

      this.emitExecutionCompleted('submitForm', {}, {
        success: true,
        method: 'enterKey+formSubmit'
      });

      this.context.logger.debug('AI Studio chat input submitted successfully via Enter key');
      return true;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.context.logger.error(`Error submitting with Enter key: ${errorMessage}`);
      this.emitExecutionFailed('submitForm', errorMessage);
      return false;
    }
  }

  /**
   * Attach a file to the AI Studio chat input
   * Enhanced with better error handling and integration with new architecture
   */
  async attachFile(file: File, options?: { inputElement?: HTMLInputElement }): Promise<boolean> {
    this.context.logger.debug(`Attempting to attach file: ${file.name} (${file.size} bytes, ${file.type})`);

    try {
      // Validate file before attempting attachment
      if (!file || file.size === 0) {
        this.emitExecutionFailed('attachFile', 'Invalid file: file is empty or null');
        return false;
      }

      // Check if file upload is supported on current page
      if (!this.supportsFileUpload()) {
        this.emitExecutionFailed('attachFile', 'File upload not supported on current page');
        return false;
      }

      // Use the proven chatInputHandler method
      const success = await attachFileToChatInput(file);

      if (success) {
        this.emitExecutionCompleted('attachFile', {
          fileName: file.name,
          fileType: file.type,
          fileSize: file.size
        }, {
          success: true,
          method: 'chatInputHandler'
        });
        this.context.logger.debug(`File attached successfully via chatInputHandler: ${file.name}`);
        return true;
      } else {
        this.context.logger.warn(`File attachment failed via chatInputHandler for: ${file.name}`);
        this.emitExecutionFailed('attachFile', 'chatInputHandler failed to attach file');
        return false;
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.context.logger.error(`Error attaching file to AI Studio: ${errorMessage}`);
      this.emitExecutionFailed('attachFile', errorMessage);
      return false;
    }
  }

  /**
   * Method 1: Attach file via drag and drop simulation
   */
  private async attachFileViaDragDrop(file: File): Promise<boolean> {
    try {
      const chatInput = findChatInputElement();
      if (!chatInput) {
        this.context.logger.debug('No chat input found for drag-drop');
        return false;
      }

      // Create a DataTransfer object
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);

      // Create custom events
      const dragOverEvent = new DragEvent('dragover', {
        bubbles: true,
        cancelable: true,
        dataTransfer: dataTransfer,
      });

      const dropEvent = new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        dataTransfer: dataTransfer,
      });

      // Prevent default on dragover to enable drop
      chatInput.addEventListener('dragover', e => e.preventDefault(), { once: true });
      chatInput.dispatchEvent(dragOverEvent);

      // Simulate the drop event
      chatInput.dispatchEvent(dropEvent);

      return true;
    } catch (error) {
      this.context.logger.debug(`Drag-drop method failed: ${error}`);
      return false;
    }
  }

  /**
   * Method 1: Attach file via hidden file input (Firefox-compatible)
   */
  private async attachFileViaInput(file: File): Promise<boolean> {
    try {
      // Find file input element (AI Studio should have one for manual uploads)
      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
      if (!fileInput) {
        logger.debug('No file input element found');
        return false;
      }

      // Create DataTransfer object and add the file
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);

      // Set the files property on the input element
      fileInput.files = dataTransfer.files;

      // Trigger the change event to notify the application
      const changeEvent = new Event('change', { bubbles: true });
      fileInput.dispatchEvent(changeEvent);

      logger.debug(`File attached via input element: ${file.name}`);
      return true;
    } catch (error) {
      logger.debug(`File input method failed: ${error}`);
      return false;
    }
  }

  /**
   * Method 2: Copy file to clipboard as fallback
   */
  private async attachFileViaClipboard(file: File): Promise<boolean> {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          [file.type]: file,
        }),
      ]);

      // Focus the textarea to make it easier to paste
      const chatInput = findChatInputElement();
      if (chatInput) {
        chatInput.focus();
      }

      return true;
    } catch (error) {
      this.context.logger.debug(`Clipboard method failed: ${error}`);
      return false;
    }
  }

  /**
   * Check if the current page/URL is supported by this adapter
   * Enhanced with better pattern matching and logging
   */
  isSupported(): boolean | Promise<boolean> {
    const currentHost = window.location.hostname;
    const currentUrl = window.location.href;

    this.context.logger.debug(`Checking if AI Studio adapter supports: ${currentUrl}`);

    // Check hostname first
    const isAIStudioHost = this.hostnames.some(hostname => {
      if (typeof hostname === 'string') {
        return currentHost.includes(hostname);
      }
      // hostname is RegExp if it's not a string
      return (hostname as RegExp).test(currentHost);
    });

    if (!isAIStudioHost) {
      this.context.logger.debug(`Host ${currentHost} not supported by AI Studio adapter`);
      return false;
    }

    // Check if we're on a supported AI Studio page (including /u/<n>/ multi-account routes)
    const supportedPatterns = [
      /^https:\/\/aistudio\.google\.com\/(u\/\d+\/)?app\/.*/,
      /^https:\/\/aistudio\.google\.com\/(u\/\d+\/)?$/,
      /^https:\/\/aistudio\.google\.com\/(u\/\d+\/)?prompts\/.*/,
    ];

    const isSupported = supportedPatterns.some(pattern => pattern.test(currentUrl));

    if (isSupported) {
      this.context.logger.debug(`AI Studio adapter supports current page: ${currentUrl}`);
    } else {
      this.context.logger.debug(`URL pattern not supported: ${currentUrl}`);
    }

    return isSupported;
  }

  /**
   * Check if file upload is supported on the current page
   * Enhanced with multiple selector checking and better detection
   */
  supportsFileUpload(): boolean {
    this.context.logger.debug('Checking file upload support for AI Studio');

    // Check if we can find the chat input element using the chatInputHandler
    const chatInput = findChatInputElement();
    if (chatInput) {
      this.context.logger.debug('Found chat input element, file upload should be supported');
      return true; // AI Studio generally supports file upload via drag and drop
    }

    this.context.logger.debug('Could not find chat input element');
    return false;
  }

  // Private helper methods

  private setupUrlTracking(): void {
    if (!this.urlCheckInterval) {
      this.urlCheckInterval = setInterval(() => {
        const currentUrl = window.location.href;
        if (currentUrl !== this.lastUrl) {
          this.context.logger.debug(`URL changed from ${this.lastUrl} to ${currentUrl}`);

          // Emit page changed event
          if (this.onPageChanged) {
            this.onPageChanged(currentUrl, this.lastUrl);
          }

          this.lastUrl = currentUrl;
        }
      }, 1000); // Check every second
    }
  }

  // New architecture integration methods

  private setupStoreEventListeners(): void {
    if (this.storeEventListenersSetup) {
      this.context.logger.warn(`Store event listeners already set up for instance #${this.instanceId}, skipping`);
      return;
    }

    this.context.logger.debug(`Setting up store event listeners for AI Studio adapter instance #${this.instanceId}`);

    // Listen for tool execution events from the store
    this.context.eventBus.on('tool:execution-completed', (data) => {
      this.context.logger.debug('Tool execution completed:', data);
      this.handleToolExecutionCompleted(data);
    });

    this.storeEventListenersSetup = true;
  }

  private handleToolExecutionCompleted(data: any): void {
    this.context.logger.debug('Handling tool execution completion in AI Studio adapter:', data);

    if (!this.shouldHandleEvents()) {
      this.context.logger.debug('AI Studio adapter should not handle events, ignoring tool execution event');
      return;
    }

    const uiState = this.context.stores.ui;
    if (uiState && data.execution) {
      this.context.logger.debug('Tool execution handled with new architecture integration');
    }
  }

  private emitExecutionCompleted(toolName: string, parameters: any, result: any): void {
    this.context.eventBus.emit('tool:execution-completed', {
      execution: {
        id: this.generateCallId(),
        toolName,
        parameters,
        result,
        timestamp: Date.now(),
        status: 'success'
      }
    });
  }

  private emitExecutionFailed(toolName: string, error: string): void {
    this.context.eventBus.emit('tool:execution-failed', {
      toolName,
      error,
      callId: this.generateCallId()
    });
  }

  private generateCallId(): string {
    return `aistudio-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
  }

  // Event handlers
  onPageChanged?(url: string, oldUrl?: string): void {
    this.context.logger.debug(`AI Studio page changed: from ${oldUrl || 'N/A'} to ${url}`);
    this.lastUrl = url;

    // Emit page change event to stores
    this.context.eventBus.emit('app:site-changed', {
      site: url,
      hostname: window.location.hostname
    });
  }

  onHostChanged?(newHost: string, oldHost?: string): void {
    this.context.logger.debug(`AI Studio host changed: from ${oldHost || 'N/A'} to ${newHost}`);

    const stillSupported = this.isSupported();
    if (!stillSupported) {
      this.context.logger.warn('AI Studio adapter no longer supported on this host/page');
      this.context.eventBus.emit('adapter:deactivated', {
        pluginName: this.name,
        timestamp: Date.now()
      });
    }
  }

  onToolDetected?(tools: any[]): void {
    this.context.logger.debug(`Tools detected in AI Studio adapter:`, tools);

    // Forward to tool store
    tools.forEach(tool => {
      this.context.stores.tool?.addDetectedTool?.(tool);
    });
  }
}



export const findChatInputElement = (): HTMLTextAreaElement | null => {
  // Jan 2026 structure: Primary selector - "Start typing a prompt…" placeholder with "Enter a prompt" aria-label
  // (placeholder text now has a trailing suffix, so match by prefix)
  let chatInput = document.querySelector('textarea.textarea[placeholder^="Start typing a prompt"]');

  if (chatInput) {
    logger.debug('Found AiStudio main input with "Start typing a prompt" placeholder');
    return chatInput as HTMLTextAreaElement;
  }

  // Jan 2026: Try by aria-label "Enter a prompt"
  chatInput = document.querySelector('textarea.textarea[aria-label="Enter a prompt"]');

  if (chatInput) {
    logger.debug('Found AiStudio input with "Enter a prompt" aria-label');
    return chatInput as HTMLTextAreaElement;
  }

  // Jan 2026: Look inside .prompt-box-container
  chatInput = document.querySelector('.prompt-box-container textarea.textarea');

  if (chatInput) {
    logger.debug('Found AiStudio input inside .prompt-box-container');
    return chatInput as HTMLTextAreaElement;
  }

  // Legacy: Try to find the main "Type something" input
  chatInput = document.querySelector('textarea.textarea[placeholder="Type something"]');

  if (chatInput) {
    logger.debug('Found AiStudio main input with "Type something" placeholder');
    return chatInput as HTMLTextAreaElement;
  }

  // Legacy: Try to find the main "Ask anything..." input
  chatInput = document.querySelector('textarea.textarea[aria-label="Type something or pick one from prompt gallery"]');

  if (chatInput) {
    logger.debug('Found AiStudio main input with "Type something or pick one from prompt gallery" aria-label');
    return chatInput as HTMLTextAreaElement;
  }

  // Fall back to the follow-up input if main input not found
  chatInput = document.querySelector('textarea[placeholder="Ask follow-up"]');

  if (chatInput) {
    logger.debug('Found AiStudio follow-up input with "Ask follow-up" placeholder');
    return chatInput as HTMLTextAreaElement;
  }

  // Try to find the input with "Type something or tab to choose an example prompt" aria-label
  chatInput = document.querySelector(
    "textarea.textarea[aria-label='Type something or tab to choose an example prompt']",
  );

  if (chatInput) {
    logger.debug('Found AiStudio input with "Type something or tab to choose an example prompt" aria-label');
    return chatInput as HTMLTextAreaElement;
  }

  // Legacy: Try to find the input with "Start typing a prompt" aria-label (older format)
  chatInput = document.querySelector("textarea.textarea[aria-label='Start typing a prompt']");

  if (chatInput) {
    logger.debug('Found AiStudio input with "Start typing a prompt" aria-label');
    return chatInput as HTMLTextAreaElement;
  }

  // If neither specific placeholder is found, try a more general approach
  chatInput = document.querySelector('textarea[placeholder*="Ask"]');

  if (chatInput) {
    logger.debug(
      `Found AiStudio input with generic "Ask" in placeholder: ${(chatInput as HTMLTextAreaElement).placeholder}`,
    );
    return chatInput as HTMLTextAreaElement;
  }

  // Final fallback: any textarea with .textarea class
  chatInput = document.querySelector('textarea.textarea');

  if (chatInput) {
    logger.debug('Found AiStudio input with generic textarea.textarea selector');
    return chatInput as HTMLTextAreaElement;
  }

  logger.debug('Could not find any AiStudio chat input textarea');
  return null;
};

/**
 * Wrap content in tool_output tags
 * @param content The content to wrap
 * @returns The wrapped content
 */
export const wrapInToolOutput = (content: string): string => {
  return `<tool_output>\n${content}\n</tool_output>`;
};

/**
 * Format an object as a JSON string
 * @param data The data to format
 * @returns Formatted JSON string
 */
export const formatAsJson = (data: any): string => {
  return JSON.stringify(data, null, 2);
};

/**
 * Insert text into the AiStudio chat input
 * @param text The text to insert
 * @returns True if successful, false otherwise
 */
export const insertTextToChatInput = (text: string): boolean => {
  try {
    const chatInput = findChatInputElement();

    if (chatInput) {
      // Append the text to the existing text in the textarea
      const currentText = chatInput.value;
      // Add new line before and after the current text if there's existing content
      const formattedText = currentText ? `${currentText}\n\n${text}` : text;
      chatInput.value = formattedText;

      // Trigger input event to make AiStudio recognize the change
      const inputEvent = new Event('input', { bubbles: true });
      chatInput.dispatchEvent(inputEvent);

      // Focus the textarea
      chatInput.focus();

      logger.debug('Appended text to AiStudio chat input');
      return true;
    } else {
      logger.debug('Could not find AiStudio chat input');
      logger.error('Could not find AiStudio chat input textarea');
      return false;
    }
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.debug(`Error inserting text into chat input: ${errorMessage}`);
    logger.error('Error inserting text into chat input:', error);
    return false;
  }
};

/**
 * Insert tool result into the AiStudio chat input
 * @param result The tool result to insert
 * @returns True if successful, false otherwise
 */
export const insertToolResultToChatInput = (result: any): boolean => {
  try {
    // Format the tool result as JSON string
    // const formattedResult = formatAsJson(result);
    // const wrappedResult = wrapInToolOutput(formattedResult);
    if (typeof result !== 'string') {
      result = JSON.stringify(result, null, 2);
      logger.debug('Converted tool result to string format');
    }

    return insertTextToChatInput(result);
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.debug(`Error formatting tool result: ${errorMessage}`);
    logger.error('Error formatting tool result:', error);
    return false;
  }
};

/**
 * Attach a file to the AiStudio input
 * @param file The file to attach
 * @returns Promise that resolves to true if successful
 */
export const attachFileToChatInput = async (file: File): Promise<boolean> => {
  try {
    // Detect browser
    const isFirefox = navigator.userAgent.toLowerCase().includes('firefox');

    if (isFirefox) {
      // Firefox: Use file input method (drag-drop simulation doesn't work)
      logger.debug('Firefox detected: Using file input method');

      let fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;

      // If no file input exists, try to trigger it by clicking the "Add" button
      if (!fileInput) {
        logger.debug('No file input found, attempting to click Add button to create it');
        const addButton = document.querySelector('button[aria-label*="Insert assets"], button[iconname="add_circle"]') as HTMLButtonElement;
        if (addButton) {
          addButton.click();
          logger.debug('Clicked Add button, waiting for file input to appear');

          // Wait for file input to appear (with timeout)
          await new Promise(resolve => setTimeout(resolve, 300));
          fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
        }
      }

      if (fileInput) {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(file);
        fileInput.files = dataTransfer.files;
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        logger.debug(`File attached via input element (Firefox): ${file.name}`);
        return true;
      }

      logger.debug('Firefox file input method failed: No file input element found');
      return false;
    } else {
      // Chrome/Other browsers: Use drag-and-drop method (works well)
      logger.debug('Chrome/Other browser detected: Using drag-and-drop method');

      const chatInput = findChatInputElement();

      if (!chatInput) {
        logger.debug('Could not find AiStudio input element for file attachment');
        return false;
      }

      // Create a DataTransfer object
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);

      // Create custom events
      const dragOverEvent = new DragEvent('dragover', {
        bubbles: true,
        cancelable: true,
        dataTransfer: dataTransfer,
      });

      const dropEvent = new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        dataTransfer: dataTransfer,
      });

      // Prevent default on dragover to enable drop
      chatInput.addEventListener('dragover', e => e.preventDefault(), { once: true });
      chatInput.dispatchEvent(dragOverEvent);

      // Simulate the drop event
      chatInput.dispatchEvent(dropEvent);

      // Try clipboard as additional fallback
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            [file.type]: file,
          }),
        ]);

        // Focus the textarea to make it easier to paste
        chatInput.focus();
        logger.debug('File copied to clipboard, user can now paste manually if needed');
      } catch (clipboardError) {
        logger.debug(`Could not copy to clipboard: ${clipboardError}`);
      }

      logger.debug(`Attached file ${file.name} to AiStudio input (Chrome)`);
      return true;
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.debug(`Error attaching file to AiStudio input: ${errorMessage}`);
    logger.error('Error attaching file to AiStudio input:', error);
    return false;
  }
};

/**
 * Submit the current chat input (equivalent to pressing Enter)
 * @returns True if submission was successful, false otherwise
 */
export const submitChatInput = (maxWaitTime = 5000): Promise<boolean> => {
  return new Promise(resolve => {
    try {
      const chatInput = findChatInputElement();

      if (!chatInput) {
        logger.debug('Could not find chat input to submit');
        resolve(false);
        return;
      }

      // Define a function to find the submit button
      const findSubmitButton = (): HTMLButtonElement | null => {
        const submitButton =
          document.querySelector('ms-run-button button') || // Nov 2026: "Run" button, no aria-label
          document.querySelector('button[aria-label="Submit"]') ||
          document.querySelector('button[aria-label="Send"]') ||
          document.querySelector('button[type="submit"]') ||
          // Look for a button next to the textarea
          chatInput.parentElement?.querySelector('button') ||
          // Common pattern: button with paper plane icon
          document.querySelector('button svg[stroke="currentColor"]')?.closest('button');

        return submitButton as HTMLButtonElement | null;
      };

      // Try to find and check the submit button
      const submitButton = findSubmitButton();

      if (submitButton) {
        logger.debug(`Found submit button (${submitButton.getAttribute('aria-label') || 'unknown'})`);

        // Function to check if button is enabled and click it
        const tryClickingButton = () => {
          const button = findSubmitButton();
          if (!button) {
            logger.debug('Submit button no longer found');
            resolve(false);
            return;
          }

          // Check if the button is disabled
          const isDisabled =
            button.disabled ||
            button.getAttribute('disabled') !== null ||
            button.getAttribute('aria-disabled') === 'true' ||
            button.classList.contains('disabled');

          if (!isDisabled) {
            logger.debug('Submit button is enabled, clicking it');
            button.click();
            resolve(true);
          } else {
            logger.debug('Submit button is disabled, waiting...');
          }
        };

        // Set up a timer to periodically check if the button becomes enabled
        let elapsedTime = 0;
        const checkInterval = 200; // Check every 200ms

        const intervalId = setInterval(() => {
          elapsedTime += checkInterval;

          tryClickingButton();

          // If we've waited too long, try alternative methods
          if (elapsedTime >= maxWaitTime) {
            clearInterval(intervalId);
            logger.debug(`Button remained disabled for ${maxWaitTime}ms, trying alternative methods`);

            // Method 2: Simulate Enter key press
            logger.debug('Simulating Enter key press as fallback');

            // Focus the textarea first
            chatInput.focus();

            // Create and dispatch keydown event (Enter key)
            const keydownEvent = new KeyboardEvent('keydown', {
              key: 'Enter',
              code: 'Enter',
              keyCode: 13,
              which: 13,
              bubbles: true,
              cancelable: true,
            });

            // Create and dispatch keypress event
            const keypressEvent = new KeyboardEvent('keypress', {
              key: 'Enter',
              code: 'Enter',
              keyCode: 13,
              which: 13,
              bubbles: true,
              cancelable: true,
            });

            // Create and dispatch keyup event
            const keyupEvent = new KeyboardEvent('keyup', {
              key: 'Enter',
              code: 'Enter',
              keyCode: 13,
              which: 13,
              bubbles: true,
              cancelable: true,
            });

            // Dispatch all events in sequence
            chatInput.dispatchEvent(keydownEvent);
            chatInput.dispatchEvent(keypressEvent);
            chatInput.dispatchEvent(keyupEvent);

            // Try to find and submit a form as a last resort
            const form = chatInput.closest('form');
            if (form) {
              logger.debug('Found form element, submitting it');
              form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
            }

            logger.debug('Attempted all fallback methods to submit chat input');
            resolve(true);
          }
        }, checkInterval);

        // Initial check - maybe it's already enabled
        tryClickingButton();

        // If the button is already enabled and clicked, clear the interval
        if (submitButton && !submitButton.disabled) {
          clearInterval(intervalId);
        }
      } else {
        // If no button found, proceed with alternative methods immediately
        logger.debug('No submit button found, trying alternative methods');

        // Method 2: Simulate Enter key press
        logger.debug('Simulating Enter key press as fallback');

        // Focus the textarea first
        chatInput.focus();

        // Create and dispatch keydown event (Enter key)
        const keydownEvent = new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        });

        // Create and dispatch keypress event
        const keypressEvent = new KeyboardEvent('keypress', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        });

        // Create and dispatch keyup event
        const keyupEvent = new KeyboardEvent('keyup', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        });

        // Dispatch all events in sequence
        chatInput.dispatchEvent(keydownEvent);
        chatInput.dispatchEvent(keypressEvent);
        chatInput.dispatchEvent(keyupEvent);

        // Try to find and submit a form as a last resort
        const form = chatInput.closest('form');
        if (form) {
          logger.debug('Found form element, submitting it');
          form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
        }

        logger.debug('Attempted all methods to submit chat input');
        resolve(true);
      }
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.debug(`Error submitting chat input: ${errorMessage}`);
      logger.error('Error submitting chat input:', error);
      resolve(false);
    }
  });
};
