section: Security
inv: INV-3087

- The sandbox picks up Debian security fixes, Chromium's included, with the first release after they are published. It no longer waits for the weekly refresh. A release where Debian changed nothing the sandbox uses no longer makes you download the sandbox again. Each sandbox records the exact package versions and checksums it was built from in `/etc/lumenbox/apt-lock/`.
