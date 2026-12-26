FROM node:22-alpine AS build
WORKDIR /app

COPY package.json ./
COPY shared/package.json ./shared/
COPY client/package.json ./client/

RUN npm install --include=dev --no-audit --no-fund

COPY shared ./shared
COPY client ./client
COPY server.js ./

RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=10000

# Only Express is needed at runtime — keeps the container tiny and fast to wake up on Render.
RUN printf '{"name":"openllm-runtime","private":true,"type":"module","dependencies":{"express":"^5.1.0"}}\n' > package.json \
  && npm install --omit=dev --no-audit --no-fund

COPY --from=build /app/server.js ./server.js
COPY --from=build /app/client/dist ./client/dist

EXPOSE 10000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 10000) + '/api/ping').then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1));"

CMD ["node", "server.js"]
