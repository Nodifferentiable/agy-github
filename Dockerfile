FROM node:22-alpine

WORKDIR /app
COPY package.json plugin.json mcp_config.json ./
COPY scripts/ ./scripts/

ENV NODE_ENV=production

USER node

ENTRYPOINT ["node", "/app/scripts/mcp-server.mjs"]
