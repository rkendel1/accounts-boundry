FROM node:26-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY src ./src
COPY public ./public
COPY registry ./registry
COPY legal ./legal
# A bad registry entry or an edited legal text fails the build, not the start.
RUN node src/cli.ts validate && mkdir /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 PORT=8080 ACCOUNTS_DATA_PATH=/data
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s CMD ["node", "-e", "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "src/main.ts"]
