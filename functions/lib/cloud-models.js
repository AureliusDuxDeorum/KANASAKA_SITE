// The models a cloud task can be started with from the site (an issue, a pull request, a failed check, an @KS_C comment): KS_C's own
// catalog's entries for providers on the internet (KS_C1 src/lib/models.ts, providerRegistry.ts). KS_C itself sends whichever model the
// person picked there; the site offers these, for providers the person saved a model key for.
const ANTHROPIC = { id: "anthropic", kind: "anthropic", baseUrl: "https://api.anthropic.com" };
const OLLAMA_CLOUD = { id: "ollama-cloud", kind: "ollama", baseUrl: "https://ollama.com" };

export const CLOUD_MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", provider: ANTHROPIC },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", provider: ANTHROPIC },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", provider: ANTHROPIC },
  { id: "glm-5.3:cloud", label: "GLM 5.3 (cloud)", provider: OLLAMA_CLOUD },
  { id: "deepseek-v4.1-flash:cloud", label: "DeepSeek V4.1 Flash (cloud)", provider: OLLAMA_CLOUD },
];

export const cloudModel = (id) => CLOUD_MODELS.find((m) => m.id === id) || null;
