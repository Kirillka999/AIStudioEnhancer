import { renderFunctionCall, renderedFunctionBlocks } from '../renderer/index';

/** Collects the bursts of small DOM changes AI Studio makes while typing a reply out. */
const RENDER_DEBOUNCE_MS = 50;

interface MonitoredBlock {
  node: HTMLElement;
  observer: MutationObserver;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Block id -> the source <pre> whose card is kept up to date. */
const monitoredBlocks = new Map<string, MonitoredBlock>();

/** Re-render the card of a source block whenever the block's text changes. */
export const monitorNode = (node: HTMLElement, blockId: string): void => {
  if (monitoredBlocks.has(blockId)) return;
  // Tells the document-wide observer to leave this subtree to us.
  node.setAttribute('data-monitored-node', blockId);

  const block: MonitoredBlock = {
    node,
    timer: null,
    observer: new MutationObserver(() => {
      if (block.timer) return;
      block.timer = setTimeout(() => {
        block.timer = null;
        if (node.isConnected) renderFunctionCall(node as HTMLPreElement);
      }, RENDER_DEBOUNCE_MS);
    }),
  };
  block.observer.observe(node, { childList: true, characterData: true, subtree: true });
  monitoredBlocks.set(blockId, block);
};

/** Forget blocks AI Studio has removed from the page (it unmounts off-screen turns). */
export const releaseRemovedBlocks = (): void => {
  monitoredBlocks.forEach((block, blockId) => {
    if (block.node.isConnected) return;
    block.observer.disconnect();
    if (block.timer) clearTimeout(block.timer);
    monitoredBlocks.delete(blockId);
    // A block with several calls has the cards blockId, blockId-s1, blockId-s2, ...
    Array.from(renderedFunctionBlocks.keys())
      .filter(cardId => cardId === blockId || cardId.startsWith(`${blockId}-s`))
      .forEach(cardId => renderedFunctionBlocks.delete(cardId));
  });
};
