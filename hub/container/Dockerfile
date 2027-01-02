# The KS_Cloud runner's container image. One per job, started with no internet; the runner reaches the job's repo and the
# package registries only through its outbound hooks. Must build for linux/amd64.
FROM node:22-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends git python3 python3-venv python3-pip build-essential ca-certificates curl unzip \
 && rm -rf /var/lib/apt/lists/*
# KS_C's agent for cloud tasks: built in KS_C1 by   npm run build:cloud -- ../KANASAKA_SITE/hub/container/ksc-agent.mjs
COPY ksc-agent.mjs /opt/ksc/agent.mjs
WORKDIR /work
CMD ["sleep", "infinity"]
