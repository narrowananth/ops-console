#!/bin/sh
# A release job's own home folder on the self-hosted Mac, which keeps its files from one job to the next:
#   sh scripts/job-home.sh make     an empty home folder in the runner's temp folder, set as HOME for the later steps
#   sh scripts/job-home.sh remove   removes it
# The installed console and its data, the package caches and the keychains all go where HOME says. electron-builder
# keeps the signing certificate and its keychain in APP_BUILDER_TMP_DIR.
set -eu
home=$RUNNER_TEMP/home
keychain=$home/Library/Keychains/ci-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT.keychain-db

case ${1:-} in
  make)
    rm -rf "$home"
    mkdir -p "$home/Library/Keychains" "$home/Library/Preferences" "$home/tmp"
    {
      echo "HOME=$home"
      echo "JOB_KEYCHAIN=$keychain"
      echo "APP_BUILDER_TMP_DIR=$home/tmp"
    } >>"$GITHUB_ENV"
    ;;
  remove)
    # Locks it and takes it off the user's keychain list; the desktop job never made it.
    security delete-keychain "$keychain" 2>/dev/null || true
    rm -rf "$home"
    ;;
  *)
    echo "usage: job-home.sh make|remove" >&2
    exit 1
    ;;
esac
