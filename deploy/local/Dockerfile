ARG BASE_IMAGE=ghcr.io/yunyminaya/unelora-server:latest
FROM ${BASE_IMAGE}
USER root
# The same engines as .env.example: the open-source ones pinned (npm checks each against the registry checksum).
ARG ENGINES="@anthropic-ai/claude-code @earendil-works/pi-coding-agent@1.9.1 @opencode/cli@2.5.1 @openai/codex@0.177.1 @google/gemini-cli@0.73.0 @moonshot-ai/kimi-code@2.10.0"
RUN if [ -n "$ENGINES" ]; then npm install -g $ENGINES; fi
# Grok Build from xAI's own installer, pinned and installed the same way as
# the Cloud image (the Dockerfile's cloud-home target); it signs in from the
# app with a device code into ~/.grok on the data volume. GROK_VERSION= leaves
# it out.
ARG GROK_VERSION=1.0.41
RUN if [ -n "$GROK_VERSION" ]; then \
      mkdir -p /tmp/grok-install \
      && curl -fsSL https://x.ai/cli/install.sh -o /tmp/grok-install/install.sh \
      && HOME=/tmp/grok-install PATH="/tmp/grok-install/.grok/bin:$PATH" bash /tmp/grok-install/install.sh "$GROK_VERSION" \
      && install -m 0755 "$(readlink -f /tmp/grok-install/.grok/bin/grok)" /usr/local/bin/grok \
      && HOME=/tmp/grok-install grok --version | grep -qF "grok $GROK_VERSION " \
      && rm -rf /tmp/grok-install; \
    fi
USER vela
