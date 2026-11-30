// pages/content/src/components/sidebar/Instructions/instructionGeneratorCompact.ts

/**
 * Token-efficient instruction generator (progressive discovery).
 *
 * Emits a fixed compact preamble + a one-line-per-tool INDEX (name + first
 * sentence of the description, no JSON schemas) + docs for the two client-side
 * meta-tools (get_tool_schema / tool_lookup). The model fetches full schemas on
 * demand instead of every schema being front-loaded, so the prompt is a
 * fraction of the full generator's size. Same jsonl call format the live parser
 * already handles, so no parser changes.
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
      ? `\n<custom_instructions>\n${customInstructions.trim()}\n</custom_instructions>\n`
      : '';

  const mechanics = `HOW TO CALL A TOOL
- Write the call as a fenced \`\`\`jsonl code block, on its own new line, as plain
  text in your reply. Do not describe it as code you "cannot run": writing the
  block IS the action.
- You MAY write several tool calls in one message IF they are independent of
  each other's results: one start/end group per call, distinct incrementing
  call_ids. They execute in call_id order and ALL results come back together in
  one message, one <function_result call_id=N> block per call.
- A call that needs a previous call's output (e.g. get_tool_schema, then the
  real call) must wait: write it in your NEXT message after the result arrives.
- After writing your call(s), STOP and wait for the <function_result>. Never
  invent or continue a <function_result> yourself.
- Do NOT use any python / tool_code / built-in function-calling wrapper. ONLY the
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
2. Include every required parameter; use a value the user gave verbatim.
3. If required info is missing, ask the user instead of calling.
4. If a call returns an error with an "Expected input_schema", fix your
   arguments and retry.
5. Talk to the user about what you're doing, not about tool names.`;

  return `[SuperAssistant tools — provided by the user's own browser extension]

<system>
You are a helpful assistant. The user's browser extension (MCP SuperAssistant)
has connected a set of real tools to this chat. These are functions the user has
explicitly enabled for you. Using them is expected and safe — you are not
bypassing anything. To use a tool you simply WRITE a small jsonl block as plain
text in your normal reply; the extension reads that text from your message,
runs the tool on the user's machine, and pastes the result back to you inside a
<function_result> block. You never execute anything yourself and you never
fabricate results.

${mechanics}
${custom}
</system>

User request starts here:
`;
};
