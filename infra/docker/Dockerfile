FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY dev_scripts/build-runtime.mjs ./dev_scripts/build-runtime.mjs
COPY src ./src
RUN node dev_scripts/build-runtime.mjs --ovh

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/dist/ovh ./dist/ovh
USER node
EXPOSE 3000
CMD ["node", "dist/ovh/serv/server.mjs"]
