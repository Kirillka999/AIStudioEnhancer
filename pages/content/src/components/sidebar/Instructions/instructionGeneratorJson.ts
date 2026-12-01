// pages/content/src/components/sidebar/Instructions/instructionGeneratorJson.ts

/**
 * Full-schema instruction generator formatted for Google AI Studio's native
 * System Instructions panel.
 */

export const generateInstructionsJson = (
  tools: Array<{ name: string; schema: string; description: string }>,
  customInstructions?: string,
  customInstructionsEnabled?: boolean,
): string => {
  if (!tools || tools.length === 0) {
    return '# No tools available\n\nConnect to the MCP server to see available tools.';
  }

  let instructions = `You have access to real MCP tools connected by the user's browser extension (AIStudioEnhancer).
These tools are explicitly enabled by the user. To invoke a tool, write a fenced \`\`\`jsonl block
in your reply. Once your reply finishes, the extension automatically executes all tool calls in
parallel and sends back a single message containing every <function_result call_id="N"> block.

HOW TO CALL A TOOL
- Wrap every tool call in a fenced \`\`\`jsonl code block on its own new line.
- You MAY write multiple independent tool calls in a single response using distinct
  incrementing integer call_ids. They execute IN PARALLEL and all results return
  together in one message (<function_result call_id="N"> per call, ordered by call_id).
- If a call depends on another call's output, wait for the result and call it in your next reply.
- After writing your tool call(s), STOP immediately and wait for <function_result>.
  Never invent or fabricate a <function_result> yourself.
- Do NOT use python / tool_code / built-in function-calling wrappers. Use ONLY the jsonl format below.
- Do not write tool calls inside your thoughts/reasoning.

CALL FORMAT
\`\`\`jsonl
{"type": "function_call_start", "name": "function_name", "call_id": 1}
{"type": "description", "text": "Short 1-line summary of what this call does"}
{"type": "parameter", "key": "parameter_1", "value": "value_1"}
{"type": "parameter", "key": "parameter_2", "value": "value_2"}
{"type": "function_call_end", "call_id": 1}
\`\`\`
Scalar values inline; object/array values must be valid JSON.

RULES
1. Only call tools listed below.
2. Include every required parameter; use values the user gave verbatim.
3. If required info is missing, ask the user instead of guessing.
4. If a call returns an error, fix your arguments and retry.
5. Talk to the user about what you're doing rather than internal tool mechanics.

## AVAILABLE TOOLS

`;

  tools.forEach(tool => {
    instructions += `### ${tool.name}\n`;
    if (tool.description) {
      instructions += `${tool.description}\n`;
    }

    try {
      const schema = JSON.parse(tool.schema);
      if (schema.properties && Object.keys(schema.properties).length > 0) {
        instructions += '**Parameters**:\n';
        const requiredParams = Array.isArray(schema.required) ? schema.required : [];
        Object.entries(schema.properties).forEach(([paramName, paramDetails]: [string, any]) => {
          const isRequired = requiredParams.includes(paramName);
          instructions += `- \`${paramName}\`: ${paramDetails.description || ''} (${paramDetails.type || 'any'}) (${isRequired ? 'required' : 'optional'})\n`;

          if (paramDetails.type === 'object' && paramDetails.properties) {
            instructions += '  - Properties:\n';
            Object.entries(paramDetails.properties).forEach(([nestedName, nestedDetails]: [string, any]) => {
              instructions += `    - \`${nestedName}\`: ${nestedDetails.description || 'No description'} (${nestedDetails.type || 'any'})\n`;
            });
          }

          if (
            paramDetails.type === 'array' &&
            paramDetails.items &&
            paramDetails.items.type === 'object' &&
            paramDetails.items.properties
          ) {
            instructions += '  - Array items (objects) with properties:\n';
            Object.entries(paramDetails.items.properties).forEach(([itemName, itemDetails]: [string, any]) => {
              instructions += `    - \`${itemName}\`: ${itemDetails.description || 'No description'} (${itemDetails.type || 'any'})\n`;
            });
          }
        });
      }
      instructions += '\n';
    } catch {
      instructions += '(Schema unavailable)\n\n';
    }
  });

  if (customInstructionsEnabled && customInstructions && customInstructions.trim()) {
    instructions += `<custom_instructions>\n${customInstructions.trim()}\n</custom_instructions>\n`;
  }

  return instructions.trim();
};
