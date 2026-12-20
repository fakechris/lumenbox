section: Security
inv: INV-3318
A file from a sandbox opened in the app (from Files, a preview's Open, or a link in a card) is now shown sandboxed. An HTML or SVG file an agent wrote used to run its scripts as the app itself, with your sign-in, and could act through the app's API; it now shows its content with nothing in it able to run. PDFs open as before.
