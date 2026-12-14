section: Security
inv: INV-3087, INV-3097

- Each release checks the Debian packages the sandbox installs, including Chromium, for updates. You can inspect their versions and checksums in `/etc/lumenbox/apt-lock/`. Packages inherited unchanged from Debian receive fixes when a base image update is merged and released. We check for base image updates daily.
