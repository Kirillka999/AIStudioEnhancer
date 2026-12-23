const noop = (): void => {};

/** Errors always reach the console, everything else only in development builds. */
export const createLogger = (name: string) => {
  const isDev = import.meta.env?.MODE === 'development';
  const prefix = `[${name}]`;
  return {
    debug: isDev ? console.debug.bind(console, prefix) : noop,
    warn: isDev ? console.warn.bind(console, prefix) : noop,
    error: console.error.bind(console, prefix),
  };
};
