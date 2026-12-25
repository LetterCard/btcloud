#!/bin/sh
set -e
sh scripts/build.sh
PAGES_SOURCE=skills edgeone makers deploy .edgeone-dist -n btcloud --json
