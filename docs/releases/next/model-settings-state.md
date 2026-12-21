section: Fixed
inv: INV-3358

- Model settings now keep an explicit editing draft across background redraws so switching providers or custom endpoints no longer reverts the "All models" list or overwrites one endpoint with another's fields; built-in providers remember sparse per-provider overrides (`providerSettings`) with shared global defaults (`modelDefaults`), and GLM, Kimi and SiliconFlow global presets now use separate API key environment variables (`ZHIPU_GLOBAL_API_KEY`, `MOONSHOT_GLOBAL_API_KEY`, `SILICONFLOW_GLOBAL_API_KEY`) with one-time migration from existing keys.
