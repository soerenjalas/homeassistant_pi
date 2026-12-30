FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY server.mjs agent.mjs security.mjs mcp-config.mjs chart-spec.mjs local-tools.mjs memory.mjs image-input.mjs notify.mjs ha-client.mjs ./
COPY public ./public
CMD ["node", "server.mjs"]
