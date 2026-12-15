import { inferEndpointProfile } from "@pi-desktop/shared";
import type { ModelsDevModel } from "./models-dev-catalog.ts";

// From the Anthropic entries in upstream's v0.24.0-beta.8 catalog.
const sonnet45: Omit<ModelsDevModel, "modelId"> = {
  providerKey: "anthropic",
  providerName: "Anthropic",
  displayName: "Claude Sonnet 4.5",
  family: "claude-sonnet",
  attachment: true,
  reasoning: true,
  reasoningPublished: true,
  reasoningOptions: [{ type: "toggle" }, { type: "budget_tokens", min: 1_024 }],
  thinkingLevels: ["off", "medium"],
  modalities: { input: ["text", "image", "pdf"], output: ["text"] },
  modalitiesPublished: true,
  inputPublished: true,
  outputPublished: true,
  toolCall: true,
  structuredOutput: true,
  temperature: true,
  limit: { context: 200_000, output: 64_000 },
  status: "deprecated",
};

/** Capabilities for exact retired IDs that custom relays may still serve. */
export function retiredRelayModel(
  input: { baseUrl?: string; vendorKey?: string },
  modelId: string,
): ModelsDevModel | undefined {
  if (modelId !== "claude-sonnet-4-5" && modelId !== "claude-sonnet-4-5-20250929") return undefined;
  const vendor = input.vendorKey?.trim().toLowerCase();
  if (!input.baseUrl || (vendor && vendor !== "custom")) return undefined;
  const endpoint = inferEndpointProfile({ baseUrl: input.baseUrl });
  if (!endpoint || endpoint.providerKey) return undefined;
  return { ...sonnet45, modelId };
}
