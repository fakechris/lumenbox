section: Fixed
inv: INV-2967

A custom model switched from the OpenAI protocol to Anthropic no longer fails its connection test with a bare 400 when its Base URL still ends in /v1: the extra /v1 is dropped, and the settings say under the Base URL what shape each protocol expects, with an example.
