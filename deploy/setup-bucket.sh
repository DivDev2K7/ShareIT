#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "Usage: $0 <bucket> <endpoint> <app_origin>" >&2
  exit 1
fi

BUCKET="$1"
ENDPOINT="$2"
APP_ORIGIN="$3"

CORS_CONFIG=$(cat <<EOF
{
  "CORSRules": [
    {
      "AllowedOrigins": ["${APP_ORIGIN}"],
      "AllowedMethods": ["PUT", "GET"],
      "AllowedHeaders": ["content-type", "if-none-match"],
      "MaxAgeSeconds": 3600
    }
  ]
}
EOF
)

LIFECYCLE_CONFIG=$(cat <<'EOF'
{
  "Rules": [
    {
      "ID": "expire-old-objects",
      "Status": "Enabled",
      "Filter": { "Prefix": "" },
      "Expiration": { "Days": 9 }
    }
  ]
}
EOF
)

docker run --rm \
  -e AWS_ACCESS_KEY_ID \
  -e AWS_SECRET_ACCESS_KEY \
  -e AWS_REGION="${AWS_REGION:-auto}" \
  amazon/aws-cli \
  s3api put-bucket-cors \
  --bucket "${BUCKET}" \
  --endpoint-url "${ENDPOINT}" \
  --cors-configuration "${CORS_CONFIG}"

docker run --rm \
  -e AWS_ACCESS_KEY_ID \
  -e AWS_SECRET_ACCESS_KEY \
  -e AWS_REGION="${AWS_REGION:-auto}" \
  amazon/aws-cli \
  s3api put-bucket-lifecycle-configuration \
  --bucket "${BUCKET}" \
  --endpoint-url "${ENDPOINT}" \
  --lifecycle-configuration "${LIFECYCLE_CONFIG}"
