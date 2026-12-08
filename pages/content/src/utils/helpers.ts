/**
 * Helper Utilities
 *
 * This file contains helper functions for the content script.
 * You can add your utility functions here as needed.
 */

/**
 * Example utility function
 * @param message The message to log
 */
import { createLogger } from '@extension/shared/lib/logger';

const logger = createLogger('logMessage');

export const logMessage = (message: string): void => {
  logger.debug(`: ${message}`);
};
