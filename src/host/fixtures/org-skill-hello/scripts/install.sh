#!/bin/sh
# Installs hello into the box's tools directory on the work volume, which survives an image update.
set -e
bin="${LUMENBOX_TOOLS:?LUMENBOX_TOOLS is not set}/bin"
mkdir -p "$bin"
cp "$(dirname "$0")/../vendor/hello" "$bin/hello"
chmod u+wx "$bin/hello"
