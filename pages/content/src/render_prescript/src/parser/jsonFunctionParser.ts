import { CONFIG } from '../core/config';
import { createLogger } from '@extension/shared/lib/logger';

/**
 * JSON function call line types
 */

const logger = createLogger('parseJSONLine');

interface JSONFunctionLine {
  type: 'function_call_start' | 'description' | 'parameter' | 'function_call_end';
  name?: string;
  call_id?: number | string;
  text?: string;
  key?: string;
  value?: any;
}

/**
 * Parse a single line of JSON function call
 */
const parseJSONLine = (line: string): JSONFunctionLine | null => {
  try {
    const trimmed = line.trim();
    if (!trimmed) return null;

    // First try: strip language tags (fast path for clean content)
    let cleaned = stripLanguageTags(trimmed);

    // If cleaned content doesn't start with { or [, extract JSON directly
    // This handles localized UI labels like "json复制代码{...}"
    if (cleaned && !cleaned.startsWith('{') && !cleaned.startsWith('[')) {
      // Find first { or [ and try to extract from there
      const jsonStart = cleaned.search(/[\[{]/);
      if (jsonStart > 0) {
        cleaned = cleaned.substring(jsonStart);
      }
    }

    if (!cleaned) return null;

    const parsed = JSON.parse(cleaned);

    // Validate it's a function call line
    if (!parsed.type || typeof parsed.type !== 'string') {
      return null;
    }

    return parsed as JSONFunctionLine;
  } catch (e) {
    return null;
  }
};

/**
 * Strip Language tags and prefixes from a line
 * Handles various formats:
 * - Language identifiers: json, jsonl, javascript, typescript, python, etc.
 * - Copy code buttons: "Copy code", "copy", etc.
 * - Combined formats: "jsonCopy code", "javascriptcopy", etc.
 * - Markdown code fence indicators: ```json, ```javascript, etc.
 * - Multiple spaces and case variations
 */
export const stripLanguageTags = (line: string): string => {
  const trimmed = line.trim();

  // First, strip markdown code fence markers (```)
  let cleaned = trimmed.replace(
    /^```\s*(javascript|typescript|markdown|csharp|kotlin|python|jsonl|bash|rust|java|scala|swift|shell|json|text|perl|yaml|toml|html|ruby|cpp|php|lua|css|sql|yml|ini|xml|ts|js|py|sh|md|cs|go|rb|c|r)?\s*/i,
    '',
  );

  // Then strip language tags with optional "copy" or "copy code" suffix
  // Supports: json, jsonCopy, json Copy, json copy code, jsonCopycode, jsonlCopy code, etc.
  // IMPORTANT: Order matters! Longer language names must come first (e.g., jsonl before json)
  cleaned = cleaned.replace(
    /^(javascript|typescript|markdown|csharp|kotlin|python|jsonl|bash|rust|java|scala|swift|shell|json|text|perl|yaml|toml|html|ruby|cpp|php|lua|css|sql|yml|ini|xml|ts|js|py|sh|md|cs|go|rb|c|r)(\s*copy(\s*code)?)?\s*/i,
    '',
  );

  // Strip standalone "copy" or "copy code" buttons that might remain
  cleaned = cleaned.replace(/^[cC]opy(\s+code)?\s*/i, '');

  return cleaned;
};

/**
 * Reconstruct complete JSON objects from pretty-printed multi-line format
 * Converts multi-line formatted JSON into compact single-line JSON objects
 *
 * Example input:
 *   {
 *     "type": "function_call_start",
 *     "name": "foo"
 *   }
 *
 * Example output:
 *   {"type": "function_call_start", "name": "foo"}
 */
function reconstructJSONObjects(lines: string[]): string[] {
  const reconstructed: string[] = [];
  let currentObject = '';
  let braceDepth = 0;
  let inObject = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue; // Skip empty lines

    // Count braces to track object boundaries
    for (const char of trimmed) {
      if (char === '{') {
        braceDepth++;
        inObject = true;
      } else if (char === '}') {
        braceDepth--;
      }
    }

    // Accumulate lines for current object (join with space)
    currentObject += (currentObject ? ' ' : '') + trimmed;

    // When braces balance back to 0, we have a complete object
    if (inObject && braceDepth === 0) {
      reconstructed.push(currentObject);
      currentObject = '';
      inObject = false;
    }
  }

  // If there's leftover content (incomplete object), add it
  if (currentObject.trim()) {
    reconstructed.push(currentObject);
  }

  return reconstructed;
}

/**
 * Normalize raw JSONL content into one-object-per-line strings.
 * Handles the three wire formats the model/UI produce: newline-delimited,
 * multiple objects on a single line, and pretty-printed multi-line objects.
 */
export const normalizeJSONLines = (content: string): string[] => {
  let lines = content.split(/\r?\n|\u2028|\u2029/);

  const isSingleLineFormat = lines.length === 1 && (content.match(/\{/g) || []).length > 1;
  const isPrettyPrinted =
    lines.length > 1 &&
    (content.includes('{\n') || content.includes('{ \n') || lines.some(line => line.trim() === '{'));

  if (isSingleLineFormat) {
    const splitContent = content.split(/\}\s*\{/);
    lines = splitContent.map((part, index, array) => {
      if (index === 0) return part + '}';
      if (index === array.length - 1) return '{' + part;
      return '{' + part + '}';
    });
  } else if (isPrettyPrinted) {
    lines = reconstructJSONObjects(lines);
  }

  return lines;
};

/**
 * Split a block that may contain MULTIPLE function-call groups into one string
 * per group. A segment opens at a `function_call_start` line and closes at the
 * next `function_call_end` (inclusive). A trailing still-open group (streaming)
 * is returned as the last, incomplete segment. Lines before the first start are
 * dropped. Single-group blocks yield a single segment (back-compat).
 */
export const splitJSONFunctionSegments = (content: string): string[] => {
  const lines = normalizeJSONLines(content);
  const segments: string[] = [];
  let current: string[] | null = null;

  for (const line of lines) {
    const parsed = parseJSONLine(line);
    const type = parsed?.type;

    if (type === 'function_call_start') {
      // Defensive: a new start without a preceding end closes the prior open group.
      if (current) segments.push(current.join('\n'));
      current = [line];
    } else if (current) {
      // Include every line (even unparseable streaming fragments) in the open group.
      current.push(line);
      if (type === 'function_call_end') {
        segments.push(current.join('\n'));
        current = null;
      }
    }
    // Lines before the first start (current === null) are dropped.
  }

  if (current) segments.push(current.join('\n'));

  return segments;
};

/**
 * Analyze a single function-call segment (built on parseJSONLine — no forked regexes).
 */
export const analyzeJSONSegment = (
  segment: string,
): { functionName: string | null; callId: string | null; description: string | null; isComplete: boolean } => {
  const info = extractJSONFunctionInfo(segment);
  let isComplete = false;
  for (const line of segment.split('\n')) {
    if (parseJSONLine(line)?.type === 'function_call_end') {
      isComplete = true;
      break;
    }
  }
  return { functionName: info.functionName, callId: info.callId, description: info.description, isComplete };
};

/** A call whose first line is still being typed out. Enough of it to tell it from other JSON with a "type". */
const PARTIAL_START_RE = /^\s*\{\s*"type"\s*:\s*"function_call_s/;

/** Whether the text of a code block holds tool calls, and whether all of them are complete. */
export const detectFunctionCalls = (text: string): { hasFunctionCalls: boolean; isComplete: boolean } => {
  const types = normalizeJSONLines(text).map(line => parseJSONLine(line)?.type);
  const started = types.filter(type => type === 'function_call_start').length;
  const ended = types.filter(type => type === 'function_call_end').length;
  return {
    hasFunctionCalls: started > 0 || PARTIAL_START_RE.test(text),
    isComplete: started > 0 && ended >= started,
  };
};

/**
 * Extract function name and call_id from JSON function calls (handles partial/streaming content)
 */
export const extractJSONFunctionInfo = (
  content: string,
): {
  functionName: string | null;
  callId: string | null;
  description: string | null;
} => {
  const lines = content.split('\n');
  let functionName: string | null = null;
  let callId: string | null = null;
  let description: string | null = null;

  for (const line of lines) {
    const parsed = parseJSONLine(line);
    if (!parsed) {
      // Try to extract from partial JSON line
      let trimmed = line.trim();
      // Strip language tags and copy-code prefixes before checking
      // IMPORTANT: Order matters! Longer language names must come first (e.g., jsonl before json)
      trimmed = trimmed.replace(
        /^(javascript|typescript|markdown|csharp|kotlin|python|jsonl|bash|rust|java|scala|swift|shell|json|text|perl|yaml|toml|html|ruby|cpp|php|lua|css|sql|yml|ini|xml|ts|js|py|sh|md|cs|go|rb|c|r)(\s*copy(\s*code)?)?\s*/i,
        '',
      );

      if (trimmed.startsWith('{') && trimmed.includes('"type"') && trimmed.includes('function_call_start')) {
        // Try to extract name from partial JSON
        const nameMatch = trimmed.match(/"name"\s*:\s*"([^"]+)"/);
        if (nameMatch) {
          functionName = nameMatch[1];
        }
        const callIdMatch = trimmed.match(/"call_id"\s*:\s*(\d+|"[^"]+")/);
        if (callIdMatch) {
          callId = callIdMatch[1].replace(/"/g, '');
        }
      }
      continue;
    }

    if (parsed.type === 'function_call_start') {
      functionName = parsed.name || null;
      callId = parsed.call_id?.toString() || null;
    } else if (parsed.type === 'description') {
      description = parsed.text || null;
    }

    // Early exit once we have all info
    if (functionName && callId && description) {
      break;
    }
  }

  return { functionName, callId, description };
};

/**
 * Extract parameters from JSON function calls
 */
export const extractJSONParameters = (content: string): Record<string, any> => {
  const parameters: Record<string, any> = {};

  if (!content || typeof content !== 'string') {
    if (CONFIG.debug) {
      logger.debug('[JSON Parser] extractJSONParameters: Invalid content');
    }
    return parameters;
  }

  const lines = content.split('\n');

  // First pass: Extract from complete, parseable JSON lines
  for (const line of lines) {
    const parsed = parseJSONLine(line);
    if (!parsed) continue;

    if (parsed.type === 'parameter' && parsed.key) {
      parameters[parsed.key] = parsed.value ?? ''; // Ensure value is never undefined
    }
  }

  // Second pass: values that are still being typed out, or that JSON.parse rejects for an invalid escape (`\d`).
  // The value must reach the end of its line: one cut short by an unescaped quote is not the real value.
  const parameterPattern =
    /"type"\s*:\s*"parameter"[^}]*"key"\s*:\s*"([^"]+)"[^}]*"value"\s*:\s*"((?:[^"\\]|\\.)*)"?\s*\}?\s*$/gm;

  let match;
  while ((match = parameterPattern.exec(content)) !== null) {
    const key = match[1];
    const value = match[2];

    // Only use regex-extracted value if we don't already have this parameter
    // (prefer complete values from successfully parsed JSON lines)
    if (!parameters.hasOwnProperty(key)) {
      // Unescape the value (handle \n, \t, \", etc.)
      const unescapedValue = value
        .replace(/\\n/g, '\n')
        .replace(/\\t/g, '\t')
        .replace(/\\r/g, '\r')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\');

      parameters[key] = unescapedValue;

      if (CONFIG.debug) {
        logger.debug(`Extracted partial parameter via regex: ${key} (${unescapedValue.length} chars)`);
      }
    }
  }

  if (CONFIG.debug && Object.keys(parameters).length > 0) {
    logger.debug('[JSON Parser] extractJSONParameters result:', Object.keys(parameters));
  }

  return parameters;
};

/**
 * The first parameter of a finished call whose value cannot be read, if any. Such a call must not run: without
 * that parameter it could do something else than Gemini asked for.
 */
export const findUnreadableParameter = (content: string): string | null => {
  const parameters = extractJSONParameters(content);
  const keys = Array.from(content.matchAll(/"type"\s*:\s*"parameter"\s*,\s*"key"\s*:\s*"([^"]+)"/g), m => m[1]);
  return keys.find(key => !(key in parameters)) ?? null;
};
