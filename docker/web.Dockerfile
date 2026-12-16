FROM node:24-alpine AS build
WORKDIR /workspace
COPY . ./
RUN npm ci --no-audit --no-fund
RUN npm run build --workspace web

FROM nginxinc/nginx-unprivileged:1.28-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /workspace/apps/web/dist/ /usr/share/nginx/html/
EXPOSE 8080
