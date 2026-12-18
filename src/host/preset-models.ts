/**
 * Model suggestions per preset, for the settings dialog's picker.
 *
 * Suggestions, not a gate: the field stays free text because vendors ship models
 * faster than this list updates, and refusing a model name this file has not heard of
 * would make the product wrong the day a vendor ships.
 */
export const PRESET_MODELS: Record<string, readonly string[]> = {
  anthropic: ["claude-opus-5", "claude-sonnet-5", "claude-opus-4-6", "claude-haiku-4-5"],
  minimax: ["MiniMax-M3.1-Flash-Preview", "MiniMax-M3", "MiniMax-M2"],
  "minimax-global": ["MiniMax-M3.1-Flash-Preview", "MiniMax-M3", "MiniMax-M2"],
  deepseek: ["deepseek-chat", "deepseek-reasoner"],
  kimi: ["kimi-k2-turbo-preview", "kimi-k2-0905-preview"],
  "kimi-global": ["kimi-k2-turbo-preview", "kimi-k2-0905-preview"],
  glm: ["glm-4.6", "glm-4.5-air"],
  "glm-global": ["glm-4.6", "glm-4.5-air"],
  openai: ["gpt-5.1", "gpt-5.1-mini", "gpt-4.1", "gpt-4o"],
  openrouter: [
    "openai/gpt-5.1",
    "anthropic/claude-sonnet-4.5",
    "deepseek/deepseek-chat",
    "qwen/qwen3-coder",
    "xiaomi/mimo-7b",
  ],
  siliconflow: [
    "deepseek-ai/DeepSeek-V3.2-Exp",
    "Qwen/Qwen3-Coder-480B-A35B-Instruct",
    "zai-org/GLM-4.6",
    "moonshotai/Kimi-K2-Instruct",
    "XiaomiMiMo/MiMo-7B-RL",
  ],
  "siliconflow-global": [
    "deepseek-ai/DeepSeek-V3.2-Exp",
    "Qwen/Qwen3-Coder-480B-A35B-Instruct",
    "zai-org/GLM-4.6",
  ],
  // Featured paid models from GET /inference/go/v1/models (2026-11-29). Go translates between wire
  // formats on its server, so models whose native API is OpenAI chat-completions also work through
  // the Anthropic Messages endpoint this profile uses. Free models (*-free) are left out: they
  // answer OpenCode alone and reject third-party user agents.
  "opencode-go": [
    "deepseek-v4.1-flash",
    "glm-5.3",
    "glm-5.3-flash",
    "gpt-6-luna",
    "claude-haiku-5-5",
    "gemini-4-argon",
    "muse-spark-1.3-contributor",
    "kimi-k3.1-pro",
    "mimo-v2.6-flash",
    "qwen3.8-flash",
  ],
  custom: [],
};
