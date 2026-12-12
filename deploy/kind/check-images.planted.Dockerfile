# Never built. The proof that deploy/kind/check-images.sh sees a Docker Hub short name and a digest-only reference,
# which a pattern that needs a registry domain and a tag skipped silently: this must fail and name both images.
#   deploy/kind/check-images.sh deploy/kind/check-images.planted.Dockerfile
FROM nginx:0.0.0-planted AS first
FROM busybox@sha256:0000000000000000000000000000000000000000000000000000000000000000
FROM first
