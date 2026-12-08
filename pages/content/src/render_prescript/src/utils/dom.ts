
import { createLogger } from '@extension/shared/lib/logger';

/**
 * Create a Trusted Type policy if available in the browser
 */

const logger = createLogger('DOMUtils');

let scriptSanitizerPolicy: any | null = null;
if (typeof window !== 'undefined' && (window as any).trustedTypes && (window as any).trustedTypes.createPolicy) {
  try {
    scriptSanitizerPolicy = (window as any).trustedTypes.createPolicy('scriptSanitizerPolicy', {
      createHTML: (input: string) => input,
    });
  } catch (e) {
    // Policy might already exist or creation failed
    if ((window as any).trustedTypes && (window as any).trustedTypes.policies) {
      scriptSanitizerPolicy = (window as any).trustedTypes.policies.get('scriptSanitizerPolicy') || null;
    }
    if (!scriptSanitizerPolicy && console) {
      logger.warn('Could not create or retrieve Trusted Types policy "scriptSanitizerPolicy".', e);
    }
  }
}
