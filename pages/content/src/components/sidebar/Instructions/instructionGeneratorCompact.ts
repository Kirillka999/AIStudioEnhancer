// pages/content/src/components/sidebar/Instructions/instructionGeneratorCompact.ts

/**
 * Token-efficient instruction generator (progressive discovery) formatted for
 * Google AI Studio's native System Instructions panel.
 *
 * Emits a compact preamble + one-line-per-tool INDEX + docs for the client-side
 * discovery meta-tools (get_tool_schema / tool_lookup).
 */

// First sentence of a description, truncated to 120 chars.
const oneLiner = (d?: string): string => (d || '').split(/(?<=[.!?])\s/)[0].slice(0, 120);

// Shared jsonl call-format spec
const CALL_FORMAT = `CALL FORMAT
\`\`\`jsonl
{"type": "function_call_start", "name": "TOOL_NAME", "call_id": 1}
{"type": "description", "text": "one line on why"}
{"type": "parameter", "key": "PARAM", "value": "VALUE"}
{"type": "function_call_end", "call_id": 1}
\`\`\`
Scalar values inline; object/array values must be valid JSON.`;

export const generateInstructionsCompact = (
  tools: Array<{ name: string; schema: string; description: string }>,
  customInstructions?: string,
  customInstructionsEnabled?: boolean,
): string => {
  if (!tools || tools.length === 0) {
    return '# No tools available\n\nConnect to the MCP server to see available tools.';
  }

  const index = tools.map(tool => `- ${tool.name} — ${oneLiner(tool.description)}`).join('\n');

  const custom =
    customInstructionsEnabled && customInstructions && customInstructions.trim()
      ? `\n<custom_instructions>\n${customInstructions.trim()}\n</custom_instructions>`
      : '';

  const mechanics = `HOW TO CALL A TOOL
- Write the call as a fenced \`\`\`jsonl code block, on its own new line, as plain
  text in your reply. Do not describe it as code you "cannot run": writing the
  block IS the action — the extension executes it automatically once your reply finishes.
- You MAY write several independent tool calls in one message: one start/end group
  per call with distinct incrementing integer call_ids. They execute IN PARALLEL
  and ALL results come back together in a single message with one
  <function_result call_id="N"> block per call, ordered by call_id.
- A call that depends on a previous call's output (e.g. get_tool_schema, then the
  real call) must wait: write it in your NEXT message after the result arrives.
- After writing your call(s), STOP immediately and wait for the <function_result>.
  Never invent or fabricate a <function_result> yourself.
- Do NOT use python / tool_code / built-in function-calling wrappers. ONLY the
  jsonl format below is read by the extension.
- call_id is an integer starting at 1, incremented by 1 per call.

${CALL_FORMAT}

TOOL INDEX (names + one-line purpose only — schemas are fetched on demand)
${index}

DISCOVERY (progressive — do this instead of guessing arguments)
- get_tool_schema: fetch the exact input schema for one or more tools BEFORE
  calling them if you are unsure of parameter names/types.
- tool_lookup: search the index by keyword when you don't know a tool's name.
These two run instantly and locally; use them freely.

Example — look up a schema, then call the tool:
\`\`\`jsonl
{"type": "function_call_start", "name": "get_tool_schema", "call_id": 1}
{"type": "parameter", "key": "names", "value": ["read_file"]}
{"type": "function_call_end", "call_id": 1}
\`\`\`
(wait for the <function_result> giving the schema, then:)
\`\`\`jsonl
{"type": "function_call_start", "name": "read_file", "call_id": 2}
{"type": "description", "text": "read the target file"}
{"type": "parameter", "key": "path", "value": "/path/to/file.txt"}
{"type": "function_call_end", "call_id": 2}
\`\`\`

Example — search when you don't know the name:
\`\`\`jsonl
{"type": "function_call_start", "name": "tool_lookup", "call_id": 1}
{"type": "parameter", "key": "query", "value": "create issue"}
{"type": "function_call_end", "call_id": 1}
\`\`\`

RULES
1. Only call tools listed in the index (plus get_tool_schema / tool_lookup).
2. Include every required parameter; use values the user gave verbatim.
3. If required info is missing, ask the user instead of calling.
4. If a call returns an error with an "Expected input_schema", fix your
   arguments and retry.
5. Talk to the user about what you're doing, not about internal tool mechanics.`;

  return `You have access to real MCP tools connected by the user's browser extension (AIStudioEnhancer).
These tools are explicitly enabled by the user. To invoke a tool, write a fenced \`\`\`jsonl block
in your reply. Once your reply finishes, the extension automatically executes all tool calls in
parallel and sends back a single message containing every <function_result call_id="N"> block.

${mechanics}${custom}`;
};
