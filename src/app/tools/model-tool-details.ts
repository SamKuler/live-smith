import { Validator, type Schema } from "@cfworker/json-schema";
import type { ModelFunctionTool } from "../../model/provider.js";
import type { Toolset } from "../../plugins/registry.js";

const summaries = new Map([
  ["save_interactive_tool", "Save a reusable interactive MIDI generator or transformer. Before writing HTML or code, call load_tool_details with save_interactive_tool for the SDK and execution contract."],
  ["inspect_score_artifact", "Read a saved score by artifactRef. Start with summary, then page sections for IDs, positions and documentRevision. Load inspect_score_artifact for detailed section and filter rules."],
  ["save_score_artifact", "Save a score with label and create, MusicXML xml or movement. To revise, supply revisionOf, expectedRevision and edits. Call load_tool_details with the needed edit types for their fields and editing guide."],
]);

interface OperationSchema {
  properties: { type: { const?: string; enum?: string[] } };
}

function operationName(schema: OperationSchema) {
  return schema.properties.type.const ?? schema.properties.type.enum![0]!;
}

// Project the model's view only. The host validates each call against the complete
// native schema, independently of which details were requested in this send.
export function createModelToolDetails(native: readonly ModelFunctionTool[]) {
  const loaded = new Set<string>();
  const choices = new Set<string>();
  const projections = new Map<string, () => ModelFunctionTool>();
  for (const tool of native) {
    const fn = tool.function;
    const summary = summaries.get(fn.name);
    if (summary) choices.add(fn.name);
    const field = fn.name === "apply_live_actions" ? "actions" : fn.name === "save_score_artifact" ? "edits" : undefined;
    if (!field) {
      if (summary) projections.set(fn.name, () => loaded.has(fn.name) ? tool : { ...tool, function: { ...fn, description: summary } });
      continue;
    }
    const properties = fn.parameters!.properties as Record<string, { items: { oneOf?: OperationSchema[]; anyOf?: OperationSchema[] } }>;
    const array = properties[field]!;
    const branches = array.items.oneOf ?? array.items.anyOf!;
    const names = [...new Set(branches.map(operationName))];
    for (const name of names) choices.add(name);
    projections.set(fn.name, () => {
      const selected = branches.filter(branch => loaded.has(operationName(branch)));
      const description = selected.length || loaded.has(fn.name) ? fn.description : summary ??
        fn.description + " Call load_tool_details with the required action types to see their exact parameters.";
      const items = selected.length ? { [array.items.oneOf ? "oneOf" : "anyOf"]: selected } : {
        type: "object", required: ["type"], properties: { type: { type: "string", enum: names } },
      };
      return { type: "function", function: { ...fn, description, parameters: {
        ...fn.parameters, properties: { ...properties, [field]: { ...array, items } },
      } } };
    });
  }
  const parameters = {
    type: "object", additionalProperties: false, required: ["names"],
    properties: { names: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", enum: [...choices] } } },
  } satisfies Schema;
  const validator = new Validator(parameters);
  const loader: ModelFunctionTool = { type: "function", function: {
    name: "load_tool_details", parameters,
    description: "Load exact parameter schemas for the next tool call. Pass all needed Live action types, score edit types or guide names together. The relevant function definitions expand on the next turn of this request. No project changes.",
  } };
  const toolset: Toolset = {
    id: "live-smith.tool-details",
    tools: () => [loader],
    async callTool(call) {
      let input;
      try { input = JSON.parse(call.arguments); } catch { input = null; }
      if (!validator.validate(input).valid) {
        return { failed: true, invalidArguments: true, content: "Supply names as an array of distinct choices from load_tool_details." };
      }
      for (const name of input.names) loaded.add(name);
      return { content: JSON.stringify({ loaded: input.names }) };
    },
  };
  return {
    toolset,
    project(tools: ModelFunctionTool[]) {
      return [...tools.map(tool => projections.get(tool.function.name)?.() ?? tool), loader];
    },
  };
}
