section: Fixed
inv: INV-2837

- When several tool calls used the same connected account at the moment its access had to be renewed, each one asked the provider for a renewal. A provider that replaces the renewal token on every use refused all but the first, so the other calls failed with no access. They now share one renewal and all continue with the new access. A renewal that fails is tried again on the next call.
