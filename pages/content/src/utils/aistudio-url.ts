/**
 * Helpers for distinguishing real Google AI Studio chat navigations from in-place
 * URL updates — most notably Google Drive autosave transitioning `/prompts/new_chat`
 * to `/prompts/<id>` via `history.replaceState` while the same chat turns stay mounted.
 */

function getNormalizedPathname(url: string): string {
  try {
    return new URL(url, window.location.origin).pathname.replace(/\/+$/, '');
  } catch {
    return url.split(/[?#]/)[0].replace(/\/+$/, '');
  }
}

export function isSamePathname(prevUrl: string, nextUrl: string): boolean {
  return getNormalizedPathname(prevUrl) === getNormalizedPathname(nextUrl);
}

export function isNewChatPathname(url: string): boolean {
  return /(?:^|\/)prompts\/new_chat$/i.test(getNormalizedPathname(url));
}

export function isSavedPromptPathname(url: string): boolean {
  return /(?:^|\/)prompts\/(?!new_chat$)[^/]+$/i.test(getNormalizedPathname(url));
}

export function isNewChatToSavedPromptTransition(prevUrl: string, nextUrl: string): boolean {
  return isNewChatPathname(prevUrl) && isSavedPromptPathname(nextUrl);
}
