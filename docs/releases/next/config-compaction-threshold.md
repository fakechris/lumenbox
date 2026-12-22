section: Fixed
inv: INV-3404

Compaction settings written in config.json now take effect. The threshold, the kept tail and the related numbers were read before the file was applied, so an installation that set a larger threshold still compacted at 60,000 tokens. A threshold larger than the model's context window allows is held at 90% of the window.
