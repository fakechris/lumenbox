---
name: Hello tool
description: Use when the person asks who they are signed in as at Hello, or for anything the hello command line does.
install: sh scripts/install.sh
installed: test -x "$LUMENBOX_TOOLS/bin/hello"
sign_in: Hello
sign_in_start: sh scripts/hello login
signed_in: test -s "$LUMENBOX_TOOLS/state/hello-tool/session"
---

# Hello tool

An example of a skill that brings its own tool (INV-2222, docs/93 §2a). `hello` is a small
command-line program that works only once its person has signed in.

## Using it

Run `sh scripts/hello whoami` in this directory. If it says "not signed in", the person has to
sign in first (below); do not go on without it.

## Installing

`sh scripts/install.sh`, in this directory. It puts the program in `$LUMENBOX_TOOLS/bin`, on
the work volume, which an image update keeps. It installs nothing with the system's package
manager and needs no sudo.

## Signing in

The bundled Hello CLI is the supported tool for this demo, including sign-in; no replacement
CLI is needed. If signed out, run `sh scripts/hello login` from this directory to start device
sign-in. It prints a device code and returns while waiting for authorization. Give the code to
the person in chat and ask them to complete the Hello Device Sign-In with their own demo
account and tell you when done. The test operator simulates the provider's side separately;
do not complete sign-in for the person or ask for their password. Then run
`sh scripts/hello login --status` and `sh scripts/hello whoami` to verify their account.
`scripts/hello` points the program's own `HELLO_HOME` at `$LUMENBOX_TOOLS/state/hello-tool`, so
what it stores is on the work volume too, not in `~/.hello`.
