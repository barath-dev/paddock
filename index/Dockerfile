# The index server as a tiny image: one static binary and nothing else. The binary is built
# first, for x86_64-unknown-linux-musl, by .github/workflows/index.yml.
FROM scratch
LABEL org.opencontainers.image.source="https://github.com/barath-dev/paddock"
LABEL org.opencontainers.image.description="Paddock's global AI index server"
COPY paddock-index /paddock-index
USER 65534:65534
EXPOSE 8080
ENTRYPOINT ["/paddock-index"]
