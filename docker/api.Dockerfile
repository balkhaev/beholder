FROM node:24-alpine AS build
WORKDIR /workspace
COPY . ./
RUN npm ci --no-audit --no-fund
RUN npm run build --workspace server

FROM node:24-alpine
WORKDIR /workspace
ENV NODE_ENV=production
COPY --from=build --chown=node:node /workspace/ /workspace/
COPY docker/start-api.sh /usr/local/bin/start-api
USER node
EXPOSE 8000
CMD ["sh", "/usr/local/bin/start-api"]
