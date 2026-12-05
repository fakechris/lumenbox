section: The work panel
inv: INV-2742

- A piece of work's **Process** is folded into one line — "12 steps · 4 min" — until you open it. Opened, it says what was done in words ("running a command (git)", "writing notes.md", or what the agent said it was about to do), and the same thing done several times in a row is one line with a count ("3 times"). It used to be an open list of up to twelve raw calls such as `bash cd /home/box/work && git status`; the commands and their arguments are now only under **Diagnostics**. A command that starts by changing directory is named by what it runs, in the conversation too: "running a command (git)", not "(cd)".
