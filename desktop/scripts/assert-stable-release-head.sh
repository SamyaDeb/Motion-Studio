#!/usr/bin/env bash
set -euo pipefail

if [[ "${CHANNEL:?}" != stable ]]; then
  exit 0
fi
main_sha=$(git ls-remote --exit-code origin refs/heads/main | cut -f1)
if [[ "${GITHUB_REF:?}" != refs/heads/main || "${GITHUB_SHA:?}" != "$main_sha" || "$(git rev-parse HEAD)" != "$main_sha" ]]; then
  echo "::error::Stable release source differs from current main. Start a fresh release run."
  exit 1
fi
echo "Verified stable source $main_sha in run ${GITHUB_RUN_ID:?}" >> "${GITHUB_STEP_SUMMARY:?}"
